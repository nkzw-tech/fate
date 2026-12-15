import { expect, test, vi } from 'vite-plus/test';
import { liveConnectionTopic, liveEntityTopic } from '../../liveTopics.ts';
import type { LiveTopic } from '../../server.ts';
import type { AnyRecord } from '../../types.ts';
import { dataView, list } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';

type User = { id: string; name: string; threads?: Array<Thread> };
type Thread = { id: string; title: string };

type Viewer = { userId: string };

const threadView = dataView<Thread>('Thread')({ id: true, title: true });
const userView = dataView<User>('User')({
  id: true,
  name: true,
  threads: list(threadView),
});

const users: ReadonlyArray<User> = [
  { id: 'alice', name: 'Alice' },
  { id: 'bob', name: 'Bob' },
];

const threads: ReadonlyArray<Thread> = [{ id: 'thread-1', title: 'Alice only' }];

const threadSource: SourceDefinition<Thread> = { id: 'id', view: threadView };
const userSource: SourceDefinition<User> = {
  id: 'id',
  relations: {
    threads: { foreignKey: 'userId', kind: 'many', localKey: 'id', source: threadSource },
  },
  view: userView,
};
const sourcesByType = new Map<string, SourceDefinition<AnyRecord>>([
  ['Thread', threadSource],
  ['User', userSource],
]);

const createServer = (
  authorize: (
    topic: LiveTopic,
    viewer: Viewer,
    canRead: () => Promise<boolean>,
  ) => boolean | Promise<boolean> = (_topic, _viewer, canRead) => canRead(),
) => {
  const bus = createLiveEventBus();
  // Each user can read only their own User row and their own threads.
  const readUsers = vi.fn(async ({ ctx, ids }: { ctx: Viewer; ids: Array<string | number> }) =>
    users.filter((user) => user.id === ctx.userId && ids.includes(user.id)),
  );
  const readThreads = vi.fn(async ({ ctx, ids }: { ctx: Viewer; ids: Array<string | number> }) =>
    ctx.userId === 'alice' ? threads.filter((thread) => ids.includes(thread.id)) : [],
  );
  const server = createFateServer({
    context: ({ request }): Viewer => ({ userId: request.headers.get('x-user') ?? '' }),
    live: { authorize: ({ canRead, ctx, topic }) => authorize(topic, ctx, canRead), bus },
    roots: { users: list(userView) },
    sources: {
      getSource: (view) => sourcesByType.get(view.typeName)!,
      registry: createSourceRegistry<Viewer>([
        [userSource, { byIds: readUsers }],
        [threadSource, { byIds: readThreads }],
      ]),
    },
  });
  return { bus, readThreads, readUsers, server };
};

const requestAs = (userId: string) =>
  new Request('http://local/live', { headers: { 'x-user': userId } });

test('the fixture lets each user read only their own User record', async () => {
  const { server } = createServer();
  const readAs = async (userId: string) => {
    const response = await server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({
          operations: [{ id: 'q', ids: ['alice'], kind: 'byId', select: ['id'], type: 'User' }],
          version: 1,
        }),
        headers: { 'content-type': 'application/json', 'x-user': userId },
        method: 'POST',
      }),
    );
    return ((await response.json()) as { results: Array<{ data: unknown }> }).results[0].data;
  };

  expect(await readAs('alice')).toEqual([{ id: 'alice' }]);
  expect(await readAs('bob')).toEqual([]);
});

test('authorizeTopic refuses an entity topic the subscriber cannot read', async () => {
  const { server } = createServer();

  const topic = liveEntityTopic('User', 'alice');
  await expect(server.authorizeTopic({ request: requestAs('alice'), topic })).resolves.toBe(true);
  await expect(server.authorizeTopic({ request: requestAs('bob'), topic })).resolves.toBe(false);
});

test('authorizeTopic refuses a connection topic whose owner the subscriber cannot read', async () => {
  const { server } = createServer();

  // Alice's `threads` list, nested under her User record.
  const topic = liveConnectionTopic('User.threads', { id: 'alice' });
  await expect(server.authorizeTopic({ request: requestAs('alice'), topic })).resolves.toBe(true);
  await expect(server.authorizeTopic({ request: requestAs('bob'), topic })).resolves.toBe(false);
});

test('authorizeTopic refuses topics that name no type, list or relation the server knows', async () => {
  const { server } = createServer();

  const request = requestAs('alice');
  for (const topic of [
    liveEntityTopic('Secret', 'alice'),
    liveConnectionTopic('User.secrets', { id: 'alice' }),
    liveConnectionTopic('secrets', {}),
    'connection:User.threads:not-arguments',
    'anything-else',
  ]) {
    await expect(server.authorizeTopic({ request, topic })).resolves.toBe(false);
  }
});

test('source access is lazy and shared only within a control request', async () => {
  const { readUsers, server } = createServer();
  const user = liveEntityTopic('User', 'alice');
  const threads = liveConnectionTopic('User.threads', { id: 'alice' });
  const request = requestAs('alice');
  expect(
    await Promise.all([user, threads].map((topic) => server.authorizeTopic({ request, topic }))),
  ).toEqual([true, true]);
  expect(readUsers).toHaveBeenCalledOnce();
  expect(await server.authorizeTopic({ request: requestAs('bob'), topic: user })).toBe(false);
  expect(readUsers).toHaveBeenCalledTimes(2);
});

test('only registered lists with a valid scope reach the policy', async () => {
  const allow = vi.fn(() => true);
  const { readUsers, server } = createServer(allow);
  const request = requestAs('alice');
  for (const topic of [
    liveConnectionTopic('User.name'),
    liveConnectionTopic('User.threads'),
    liveConnectionTopic('User.threads', { id: [] }),
    liveEntityTopic('Missing', '1'),
  ]) {
    expect(await server.authorizeTopic({ request, topic })).toBe(false);
  }
  expect(allow).not.toHaveBeenCalled();
  expect(await server.authorizeTopic({ request, topic: liveConnectionTopic('users') })).toBe(true);
  expect(await server.authorizeTopic({ request, topic: liveEntityTopic('User', 'alice') })).toBe(
    true,
  );
  expect(readUsers).not.toHaveBeenCalled();
});

test.each([true, false])(
  'canRead checks the public ID (storage key exposed: %s)',
  async (exposed) => {
    const view = dataView<{ dbId: number; id: string }>('User')({
      ...(exposed && { dbId: true as const }),
      id: true,
    });
    const source = { id: 'dbId', view } as const;
    const byIds = vi.fn(async () => [{ dbId: 1, id: 'alice' }]);
    const server = createFateServer({
      live: { authorize: ({ canRead }) => canRead(), bus: createLiveEventBus() },
      roots: { users: list(view) },
      sources: { getSource: () => source, registry: createSourceRegistry([[source, { byIds }]]) },
    });
    const request = requestAs('alice');
    for (const id of ['alice', 'bob', '1']) {
      expect(await server.authorizeTopic({ request, topic: liveEntityTopic('User', id) })).toBe(
        id === 'alice',
      );
    }
  },
);

test('an unrelated authorize method on a bare bus never enables connector access', async () => {
  const bus = { ...createLiveEventBus(), authorize: vi.fn(() => true) };
  const server = createFateServer({
    live: bus,
    roots: { users: list(userView) },
    sources: { getSource: (view) => sourcesByType.get(view.typeName)!, registry: new Map() },
  });
  expect(
    await server.authorizeTopic({
      request: requestAs('bob'),
      topic: liveEntityTopic('User', 'alice'),
    }),
  ).toBe(false);
  expect(bus.authorize).not.toHaveBeenCalled();
});

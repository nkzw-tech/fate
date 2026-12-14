import { createHTTPTransport, type FateRecord } from '@nkzw/fate';
import {
  createFateServer,
  dataView,
  list,
  liveConnectionTopic,
  liveEntityTopic,
  type SourceDefinition,
  type SourceRegistry,
} from '@nkzw/fate/server';
import { expect, test } from 'vite-plus/test';

// Proposal: fate authorizes live topics itself, so a Void stream's `onSubscribe`
// can delegate to the fate server instead of parsing topic strings.
//
// With void/live, the browser subscribes to fate's topic strings through the
// HTTP transport's live connector, and `onSubscribe` receives only that string.
// An `entity:<type>:<id>` topic names its record, but a
// `connection:<procedure>:<hash>` topic carries only a hash of the list's
// arguments, so a guard can't tell whose list it is.

type User = { id: string; name: string; threads?: Array<Thread> };
type Thread = { id: string; title: string };
type Viewer = { userId: string };

// The API this proposal sketches. It doesn't exist yet, so the tests reach it
// through this type rather than an import.
type FateTopicAuthorizer = {
  authorizeTopic(options: {
    /** The list's arguments, sent alongside a `connection:` topic. */
    args?: Readonly<{ id?: string }>;
    ctx: Viewer;
    topic: string;
  }): Promise<boolean>;
};

const threadView = dataView<Thread>('Thread')({ id: true, title: true });
const userView = dataView<User>('User')({ id: true, name: true, threads: list(threadView) });
const threadSource: SourceDefinition<Thread> = { id: 'id', view: threadView };
const userSource: SourceDefinition<User> = {
  id: 'id',
  relations: {
    threads: { foreignKey: 'userId', kind: 'many', localKey: 'id', source: threadSource },
  },
  view: userView,
};

const users: ReadonlyArray<User> = [
  { id: 'alice', name: 'Alice' },
  { id: 'bob', name: 'Bob' },
];
const sourcesByType = new Map<string, SourceDefinition<FateRecord>>([
  ['Thread', threadSource],
  ['User', userSource],
]);

const createServer = () => {
  // Each user can read only their own User row, like a row-level access filter.
  const registry: SourceRegistry<Viewer> = new Map();
  registry.set(userSource, {
    byIds: async ({ ctx, ids }: { ctx: Viewer; ids: Array<string | number> }) =>
      users.filter((user) => user.id === ctx.userId && ids.includes(user.id)),
  });
  registry.set(threadSource, { byIds: async () => [] });
  const server = createFateServer({
    context: ({ request }): Viewer => ({ userId: request.headers.get('x-user') ?? '' }),
    roots: { users: list(userView) },
    sources: {
      getSource: <Item extends FateRecord>(target: { typeName: string } | SourceDefinition<Item>) =>
        'view' in target ? target : (sourcesByType.get(target.typeName)! as SourceDefinition<Item>),
      registry,
    },
  });
  return server as typeof server & Partial<FateTopicAuthorizer>;
};

test('the fixture lets each user read only their own User record', async () => {
  const server = createServer();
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

test.fails('the live connector is told which list a connection topic is for', async () => {
  const subscribes: Array<{ id: string; topic: string }> = [];
  const transport = createHTTPTransport({
    fetch: () => Promise.reject(new Error('This test only subscribes.')),
    live: () => ({
      async subscribe(options) {
        subscribes.push(options);
        return () => {};
      },
    }),
    url: 'http://local/fate',
  });

  // How the client subscribes to Alice's `threads` list nested under her User.
  const dispose = transport.subscribeConnection!(
    'User.threads',
    'Thread',
    { id: 'alice' },
    ['id', 'title'],
    undefined,
    { onEvent: () => {} },
  );
  await Promise.resolve();
  dispose();

  const topic = liveConnectionTopic('User.threads', { id: 'alice' });
  const subscribe = subscribes.find((options) => options.topic === topic);

  // Today the connector receives `{ id, onEvent, topic }`. The topic hides
  // Alice's ID behind a hash, so `onSubscribe` can't authorize it without
  // rebuilding every topic the viewer may hear and comparing strings.
  expect(subscribe).toMatchObject({ args: { id: 'alice' }, procedure: 'User.threads' });
});

test.fails('refuses an entity topic when the subscriber cannot read the record', async () => {
  const server = createServer();
  expect(server.authorizeTopic).toBeTypeOf('function');

  const topic = liveEntityTopic('User', 'alice');
  await expect(server.authorizeTopic!({ ctx: { userId: 'alice' }, topic })).resolves.toBe(true);
  await expect(server.authorizeTopic!({ ctx: { userId: 'bob' }, topic })).resolves.toBe(false);
});

test.fails("refuses a connection topic when the subscriber cannot read the list's owner", async () => {
  const server = createServer();
  expect(server.authorizeTopic).toBeTypeOf('function');

  const args = { id: 'alice' };
  const topic = liveConnectionTopic('User.threads', args);
  await expect(server.authorizeTopic!({ args, ctx: { userId: 'alice' }, topic })).resolves.toBe(
    true,
  );
  await expect(server.authorizeTopic!({ args, ctx: { userId: 'bob' }, topic })).resolves.toBe(
    false,
  );

  // Arguments that don't hash to the topic can't be used to borrow access.
  await expect(
    server.authorizeTopic!({ args: { id: 'bob' }, ctx: { userId: 'bob' }, topic }),
  ).resolves.toBe(false);
});

import { expect, test, vi } from 'vite-plus/test';
import { liveConnectionTopic, liveEntityTopic, liveOwnerTopic } from '../../liveTopics.ts';
import { FateRequestError } from '../../protocol.ts';
import type { LiveTopic } from '../../server.ts';
import type { AnyRecord } from '../../types.ts';
import { dataView, list, type DataView } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';
import { openLiveStream } from './fixtures/live.ts';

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
  maxQueueSize?: number,
  view: DataView<User> = userView,
  ownerInvalidations?: ReadonlyArray<string>,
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
    live: {
      authorize: ({ canRead, ctx, topic }) => authorize(topic, ctx, canRead),
      bus,
      maxQueueSize,
      ownerInvalidations,
    },
    roots: { users: list(view) },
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
          version: 4,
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

const openAs = async (server: ReturnType<typeof createServer>['server'], userId: string) => {
  const headers = { 'content-type': 'application/json', 'x-user': userId };
  const { control, reader } = await openLiveStream(server, headers);
  const send = async (...operations: Array<Record<string, unknown>>) => {
    const response = await control(operations);
    const { results } = (await response.json()) as {
      results: Array<{ error?: { code: string }; id: string; ok: boolean }>;
    };

    return results;
  };
  const next = async () => {
    const result = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 100)),
    ]);
    return result && !result.done ? new TextDecoder().decode(result.value) : null;
  };

  return { close: () => reader.cancel(), next, send };
};

const subscribeAs = async (
  server: ReturnType<typeof createServer>['server'],
  userId: string,
  operation: Record<string, unknown>,
) => {
  const { close, next, send } = await openAs(server, userId);
  const [result] = await send({ id: 's', ...operation });
  return { close, next, result };
};

const refused = (result: { error?: { code: string }; ok: boolean }) =>
  !result.ok && ['FORBIDDEN', 'NOT_FOUND'].includes(result.error?.code ?? '');

test('the owner can subscribe to their own record and list', async () => {
  const { bus, server } = createServer();

  const entity = await subscribeAs(server, 'alice', {
    entityId: 'alice',
    kind: 'subscribe',
    select: ['id', 'name'],
    type: 'User',
  });
  expect(entity.result).toMatchObject({ ok: true });
  bus.update('User', 'alice');
  expect(await entity.next()).toContain('"kind":"next"');
  await entity.close();

  const connection = await subscribeAs(server, 'alice', {
    args: { id: 'alice' },
    kind: 'subscribeConnection',
    procedure: 'User.threads',
    select: ['id', 'title'],
    type: 'Thread',
  });
  expect(connection.result).toMatchObject({ ok: true });
  bus.connection('User.threads', { id: 'alice' }).deleteEdge('Thread', 'thread-1');
  expect(await connection.next()).toContain('thread-1');
  await connection.close();
});

test('refuses an entity subscription when the subscriber cannot read the record', async () => {
  const { bus, server } = createServer();

  // Bob can't read Alice's User row.
  const { close, next, result } = await subscribeAs(server, 'bob', {
    entityId: 'alice',
    kind: 'subscribe',
    select: ['id', 'name'],
    type: 'User',
  });

  try {
    expect(refused(result)).toBe(true);

    bus.update('User', 'alice');
    expect(await next()).toBeNull();
  } finally {
    await close();
  }
});

test("refuses a nested list subscription when the subscriber cannot read the list's owner", async () => {
  const { bus, server } = createServer();

  // Bob can't read Alice's User row, so he shouldn't hear about her threads.
  const { close, next, result } = await subscribeAs(server, 'bob', {
    args: { id: 'alice' },
    kind: 'subscribeConnection',
    procedure: 'User.threads',
    select: ['id', 'title'],
    type: 'Thread',
  });

  try {
    expect(refused(result)).toBe(true);

    bus.connection('User.threads', { id: 'alice' }).deleteEdge('Thread', 'thread-1');
    expect(await next()).toBeNull();
  } finally {
    await close();
  }
});

const scoped = {
  args: { id: 'alice' },
  kind: 'subscribeConnection',
  procedure: 'User.threads',
  select: ['id', 'title'],
  type: 'Thread',
};

test.each([true, false])(
  'native live checks global access independently (allowed: %s)',
  async (global) => {
    const authorize = vi.fn((topic: LiveTopic) => topic.kind !== 'global' || global);
    const { bus, readUsers, server } = createServer(authorize);
    const sub = await subscribeAs(server, 'alice', scoped);
    try {
      expect(sub.result.ok).toBe(true);
      bus.connection('User.threads').deleteEdge('Thread', 'shared');
      bus.connection('User.threads', { id: 'bob' }).deleteEdge('Thread', 'other');
      bus.connection('User.threads', { id: 'alice' }).deleteEdge('Thread', 'own');
      if (global) {
        expect(await sub.next()).toContain('shared');
      }
      expect(await sub.next()).toContain('own');
      expect(authorize).toHaveBeenCalledTimes(2);
      expect(readUsers).not.toHaveBeenCalled();
    } finally {
      await sub.close();
    }
  },
);

test('only authorizes at registration, including after a reconnect', async () => {
  const authorize = vi.fn(() => true);
  const { bus, readUsers, server } = createServer(authorize);
  const target = bus.connection('User.threads', { id: 'alice' });
  const sub = await subscribeAs(server, 'alice', scoped);
  try {
    for (let i = 0; i < 1000; i++) {
      target.deleteEdge('Thread', String(i));
      expect(await sub.next()).toContain('"deleteEdge"');
    }
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(readUsers).not.toHaveBeenCalled();
  } finally {
    await sub.close();
  }
  authorize.mockReturnValue(false);
  const retry = await subscribeAs(server, 'alice', scoped);
  expect(refused(retry.result)).toBe(true);
  await retry.close();
});

test('a pending policy cannot register after an unsubscribe or replacement', async () => {
  const pending = Promise.withResolvers<boolean>();
  const started = Promise.withResolvers<void>();
  const authorize = vi.fn((topic: LiveTopic) => {
    if (topic.kind === 'connection') {
      started.resolve();
      return pending.promise;
    }
    return true;
  });
  const { bus, server } = createServer(authorize);
  const listen = vi.spyOn(bus, 'listenConnection');
  const { close, next, send } = await openAs(server, 'alice');
  try {
    const control = send({ ...scoped, id: 'a' }, { ...scoped, id: 'b' });
    await started.promise;
    await send(
      { id: 'a', kind: 'unsubscribe' },
      { entityId: 'alice', id: 'b', kind: 'subscribe', select: ['id'], type: 'User' },
    );
    pending.resolve(true);
    await control;
    expect(listen).not.toHaveBeenCalled();
    expect(authorize).toHaveBeenCalledTimes(3);
    bus.delete('User', 'alice');
    expect(await next()).toContain('"id":"b"');
  } finally {
    await close();
  }
});

test('a policy exception fails just that topic and never reveals its reason', async () => {
  const { server } = createServer((topic) => {
    if (topic.kind === 'entity') {
      throw new FateRequestError('INTERNAL_ERROR', 'private detail', { issues: ['private'] });
    }
    return true;
  });
  const { close, send } = await openAs(server, 'alice');
  try {
    expect(
      await send(
        { ...scoped, id: 'a' },
        { entityId: 'alice', id: 'b', kind: 'subscribe', select: ['id'], type: 'User' },
      ),
    ).toEqual([
      { data: null, id: 'a', ok: true },
      { error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' }, id: 'b', ok: false },
    ]);
  } finally {
    await close();
  }
});

test('explicit access errors stay private and terminal', async () => {
  const { server } = createServer(() => {
    throw new FateRequestError('FORBIDDEN', 'private detail');
  });
  const { close, result } = await subscribeAs(server, 'alice', scoped);
  try {
    expect(result.error).toEqual({ code: 'FORBIDDEN', message: 'Live subscription refused.' });
  } finally {
    await close();
  }
});

test('a custom bus receives the checked ID and late events cannot overflow the replacement', async () => {
  const { bus, server } = createServer(() => true, 1);
  const listen = vi
    .spyOn(bus, 'listen')
    .mockImplementationOnce((_type, id, handler) => () => handler({ id, type: 'delete' }));
  const { close, next, send } = await openAs(server, 'alice');
  try {
    const operation = { entityId: 1, id: 's', kind: 'subscribe', select: ['id'], type: 'User' };
    await send(operation);
    expect(listen.mock.calls[0][1]).toBe('1');
    await send({ ...operation, entityId: 'alice' });
    bus.delete('User', 'alice');
    expect(await next()).toContain('alice');
  } finally {
    await close();
  }
});

test('broadcast inserts refresh filtered lists but exact inserts still resolve the node', async () => {
  const { bus, readThreads, server } = createServer(() => true);
  const filtered = { id: 'alice', kind: 'open' };
  const { close, next, send } = await openAs(server, 'alice');
  try {
    await send(
      { ...scoped, args: filtered, id: 'alice-open' },
      { ...scoped, args: { id: 'bob', kind: 'open' }, id: 'bob-open' },
      { ...scoped, id: 'alice-all' },
    );
    bus.connection(scoped.procedure).appendNode('Thread', 'thread-1');
    const messages = [await next(), await next(), await next()];
    for (const id of ['alice-open', 'bob-open', 'alice-all']) {
      expect(messages.find((message) => message?.includes(`"id":"${id}"`))).toContain(
        '"event":{"type":"invalidate"}',
      );
    }
    expect(readThreads).not.toHaveBeenCalled();

    bus.connection(scoped.procedure, filtered).prependNode('Thread', 'thread-1');
    const exact = await next();
    expect(exact).toContain('"id":"alice-open"');
    expect(exact).toContain('"type":"prependNode"');
    expect(readThreads).toHaveBeenCalledOnce();
    bus.connection(scoped.procedure, scoped.args).invalidate();
    expect(await next()).toContain('"id":"alice-all"');
  } finally {
    await close();
  }
});

test('owner queries authorize the parent and invalidate membership without exposing member reads', async () => {
  const view = dataView<User>('User')({
    id: true,
    threads: list(
      { Thread: threadView },
      { queryByOwner: async () => new Map(), typeName: 'ThreadItem' },
    ),
  });
  const { bus, readThreads, server } = createServer(undefined, undefined, view);
  expect(server.manifest.types).toEqual({ User: true });
  const args = { id: 'alice' };
  const procedure = 'User.threads';
  const topic = liveConnectionTopic(procedure, args);
  expect(await server.authorizeTopic({ request: requestAs('bob'), topic })).toBe(false);
  const connection = await subscribeAs(server, 'alice', {
    args,
    kind: 'subscribeConnection',
    procedure,
    select: ['id'],
    type: 'ThreadItem',
  });
  try {
    expect(connection.result).toMatchObject({ ok: true });
    bus.connection(procedure, args).appendNode('Thread', 'thread-1');
    expect(await connection.next()).toContain('"event":{"type":"invalidate"}');
    expect(readThreads).not.toHaveBeenCalled();
  } finally {
    await connection.close();
  }
});

const procedure = 'User.threads';
const follow = (id: string, owner: string, filter?: string) => ({
  args: { id: owner, ...(filter && { filter }), first: 10 },
  id,
  kind: 'subscribeConnection',
  procedure,
  select: ['id'],
  type: 'Thread',
});

test('an owner invalidation reaches only that owner’s lists, independently of broadcasts', async () => {
  const authorize = vi.fn((topic: LiveTopic) => topic.kind !== 'global');
  const { bus, server } = createServer(authorize, undefined, userView, [procedure]);
  const { close, next, send } = await openAs(server, 'alice');
  try {
    const results = await send(
      follow('open', 'alice', 'open'),
      follow('other', 'bob', 'open'),
      follow('all', 'alice'),
    );
    expect(results.every((result) => result.ok)).toBe(true);
    authorize.mockClear();
    bus.connection(procedure, { id: 'alice' }).invalidate();
    expect(await next()).toContain('"id":"all"');
    bus.invalidateOwner(procedure, 'alice');
    const events = [await next(), await next()];
    expect(events).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"id":"all"'),
        expect.stringContaining('"id":"open"'),
      ]),
    );
    expect(events.every((event) => event?.includes('"type":"invalidate"'))).toBe(true);
    bus.invalidateOwner(procedure, 'bob');
    expect(await next()).toContain('"id":"other"');
    expect(authorize).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

test('denying the owner topic keeps the filtered subscription active', async () => {
  const { bus, server } = createServer(
    (topic) => topic.kind === 'connection' && !!topic.args.filter,
    undefined,
    userView,
    [procedure],
  );
  const { close, next, send } = await openAs(server, 'alice');
  try {
    expect(await send(follow('open', 'alice', 'open'))).toMatchObject([{ ok: true }]);
    bus.invalidateOwner(procedure, 'alice', { eventId: 'forbidden' });
    bus.connection(procedure, { filter: 'open', id: 'alice' }).invalidate({ eventId: 'allowed' });
    expect(await next()).toContain('id: allowed');
  } finally {
    await close();
  }
});

test('owner topics are opt-in, canonical, and use the owner visibility policy', async () => {
  const request = requestAs('alice');
  const topic = liveOwnerTopic(procedure, 'alice');
  expect(await createServer().server.authorizeTopic({ request, topic })).toBe(false);
  const { server } = createServer(undefined, undefined, userView, [procedure]);
  expect(await server.authorizeTopic({ request, topic })).toBe(true);
  expect(await server.authorizeTopic({ request, topic: liveOwnerTopic(procedure, 'bob') })).toBe(
    false,
  );
  expect(await server.authorizeTopic({ request, topic: topic.replace('alice', '%61lice') })).toBe(
    false,
  );
  expect(() => createServer(undefined, undefined, userView, ['users'])).toThrow('users');
});

test('includes publications between the read and listener registration in the first status', async () => {
  using now = vi.spyOn(Date, 'now').mockReturnValue(100);
  const { bus, server } = createServer(() => true);
  now.mockReturnValue(101);
  const { close, send } = await openAs(server, 'alice');
  try {
    const operation = {
      entityId: 'alice',
      id: 's',
      kind: 'subscribe',
      select: ['name'],
      type: 'User',
    };
    const response = await server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({
          operations: [{ id: 'r', ids: ['alice'], kind: 'byId', select: ['name'], type: 'User' }],
          version: 4,
        }),
        headers: { 'content-type': 'application/json', 'x-user': 'alice' },
        method: 'POST',
      }),
    );
    const {
      results: [{ readAt: since }],
    } = (await response.json()) as { results: Array<{ readAt: number }> };
    expect(since).toBe(101);
    bus.update('User', 'bob');
    expect(await send({ ...operation, since })).toMatchObject([{ data: null, ok: true }]);
    const listen = bus.listen!;
    vi.spyOn(bus, 'listen').mockImplementationOnce((...args) => {
      bus.update('User', 'alice');
      return listen(...args);
    });
    expect(await send({ ...operation, since })).toMatchObject([
      { data: { missed: true }, ok: true },
    ]);
    expect(await send(operation)).toMatchObject([{ data: null, ok: true }]);
  } finally {
    await close();
  }
});

test('checks only authorized list topics on first registration', async () => {
  using now = vi.spyOn(Date, 'now').mockReturnValue(100);
  const { bus, server } = createServer(() => true, undefined, userView, ['User.threads']);
  now.mockReturnValue(101);
  const { close, send } = await openAs(server, 'alice');
  try {
    const sub = { ...scoped, args: { id: 'alice', lang: 'en' }, id: 's', since: Date.now() };
    const restricted = { ...sub, kind: 'subscribeScopedConnection' };
    const fresh = [{ data: null, ok: true }];
    const stale = [{ data: { missed: true }, ok: true }];
    bus.connection('User.threads', { id: 'bob' }).invalidate();
    expect(await send(sub)).toMatchObject(fresh);
    bus.invalidateOwner('User.threads', 'alice');
    expect(await send(sub)).toMatchObject(stale);
    expect(await send(restricted)).toMatchObject(fresh);
    bus.connection('User.threads').invalidate();
    expect(await send({ ...sub, ownerScope: false })).toMatchObject(stale);
    expect(await send(restricted)).toMatchObject(fresh);
    bus.connection('User.threads', sub.args).invalidate();
    expect(await send(restricted)).toMatchObject(stale);
  } finally {
    await close();
  }
});

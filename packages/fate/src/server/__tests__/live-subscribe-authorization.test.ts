import { expect, test, vi } from 'vite-plus/test';
import type { DataView } from '../../data-view.ts';
import type { AnyRecord } from '../../types.ts';
import { dataView, list } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';

// Proposal: the fate server decides at subscribe time whether a subscriber may
// hear about a record or a list, using the same source access checks as a read.
//
// Today the native live protocol accepts every subscription. Payloads are loaded
// in the subscriber's context, so no fields leak, but the subscriber still hears
// that a record it can't read changed, and receives the IDs of edges removed
// from a list it can't read.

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

const createServer = () => {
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
    live: bus,
    roots: { users: list(userView) },
    sources: {
      getSource: <Item extends AnyRecord>(target: DataView<Item> | SourceDefinition<Item>) =>
        ('view' in target && 'id' in target
          ? target
          : sourcesByType.get(target.typeName)!) as SourceDefinition<Item>,
      registry: createSourceRegistry<Viewer>([
        [userSource, { byIds: readUsers }],
        [threadSource, { byIds: readThreads }],
      ]),
    },
  });
  return { bus, server };
};

// Opens a native live connection as `userId`, sends one subscribe operation and
// returns the control result plus a reader for later messages.
const subscribeAs = async (
  server: ReturnType<typeof createServer>['server'],
  userId: string,
  operation: Record<string, unknown>,
) => {
  const headers = { 'content-type': 'application/json', 'x-user': userId };
  const connectionId = `connection-${userId}`;
  const stream = await server.handleLiveRequest(
    new Request(`http://local/fate/live?connectionId=${connectionId}`, { headers }),
  );
  const reader = stream.body!.getReader();
  // The first chunk opens the stream.
  await reader.read();

  const control = await server.handleLiveRequest(
    new Request('http://local/fate/live', {
      body: JSON.stringify({
        connectionId,
        operations: [{ id: 's', select: ['id', 'name'], ...operation }],
        version: 1,
      }),
      headers,
      method: 'POST',
    }),
  );
  const { results } = (await control.json()) as {
    results: Array<{ error?: { code: string }; id: string; ok: boolean }>;
  };

  const next = async () => {
    const result = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 100)),
    ]);
    return result && !result.done ? new TextDecoder().decode(result.value) : null;
  };

  return { close: () => reader.cancel(), next, result: results[0] };
};

const refused = (result: { error?: { code: string }; ok: boolean }) =>
  !result.ok && ['FORBIDDEN', 'NOT_FOUND'].includes(result.error?.code ?? '');

test('the owner can subscribe to their own record and list', async () => {
  const { bus, server } = createServer();

  const entity = await subscribeAs(server, 'alice', {
    entityId: 'alice',
    kind: 'subscribe',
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
    type: 'Thread',
  });
  expect(connection.result).toMatchObject({ ok: true });
  bus.connection('User.threads', { id: 'alice' }).deleteEdge('Thread', 'thread-1');
  expect(await connection.next()).toContain('thread-1');
  await connection.close();
});

test.fails('refuses an entity subscription when the subscriber cannot read the record', async () => {
  const { bus, server } = createServer();

  // Bob can't read Alice's User row.
  const { close, next, result } = await subscribeAs(server, 'bob', {
    entityId: 'alice',
    kind: 'subscribe',
    type: 'User',
  });

  try {
    // Today: the subscribe is accepted.
    expect(refused(result)).toBe(true);

    // Today: every change to Alice reaches Bob. The payload is loaded as Bob,
    // finds nothing, and is sent to him as a `delete` event.
    bus.update('User', 'alice');
    expect(await next()).toBeNull();
  } finally {
    await close();
  }
});

test.fails("refuses a nested list subscription when the subscriber cannot read the list's owner", async () => {
  const { bus, server } = createServer();

  // Bob can't read Alice's User row, so he shouldn't hear about her threads.
  const { close, next, result } = await subscribeAs(server, 'bob', {
    args: { id: 'alice' },
    kind: 'subscribeConnection',
    procedure: 'User.threads',
    type: 'Thread',
  });

  try {
    // Today: the subscribe is accepted for any procedure and arguments.
    expect(refused(result)).toBe(true);

    // Today: `deleteEdge` and `invalidate` events are forwarded without an
    // access check, so Bob receives the ID of the thread removed from Alice's
    // list.
    bus.connection('User.threads', { id: 'alice' }).deleteEdge('Thread', 'thread-1');
    expect(await next()).toBeNull();
  } finally {
    await close();
  }
});

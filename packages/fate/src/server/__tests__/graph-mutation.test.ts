import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { createClientSource, createGraphSource } from '../../codegen.ts';
import { createMutationIdempotency, type MutationReceipt } from '../../idempotency.ts';
import { mutation, type SelectedMutationResult } from '../../index.ts';
import type { MutationFunction } from '../../mutation.ts';
import { withOptimisticSnapshot, readOptimisticSnapshot } from '../../optimistic-snapshot.ts';
import {
  createFateServer,
  dataView,
  defineGraph,
  FateRequestError,
  list,
  partial,
  type InferFateAPI,
} from '../../server.ts';

type User = { __typename: 'User'; id: string; name: string };
const user = dataView<User>('User')({ id: true, name: true });
const users = { id: 'id', view: user };
const local = { roots: {}, sources: { getSource: () => users, registry: new Map() } };
const ownerOptions = {
  context: ({ request }: { request: Request }) => request.headers.get('viewer')!,
  roots: { users: list(user) },
  sources: { getSource: () => users, registry: new Map([[users, { byIds: async () => [] }]]) },
};
const resolve = vi.fn(
  ({ ctx, input, mutationId }: { ctx: string; input: { name: string }; mutationId?: string }) => {
    if (ctx !== 'ada') {
      throw new FateRequestError('FORBIDDEN', 'Denied.', { status: 429 });
    }
    const row = { extra: mutationId, id: '1', name: input.name };
    return input.name
      ? row
      : partial({ ...row, name: null }, [{ message: 'Name unavailable', path: ['name'] }]);
  },
);
const rename = { resolve, type: 'User' };
const owner = createFateServer({
  ...ownerOptions,
  mutations: { other: rename, rename, 'user.rename': rename },
});
type API = InferFateAPI<typeof owner>['mutations'];
const graph = defineGraph<{ User: User }, API>(
  'directory',
  1,
  { User: { fields: { id: true, name: true } } },
  { other: 'User', rename: 'User', 'user.rename': 'User' },
);
const binding = {
  byId: ['User'],
  fetch: async (req: Request, ctx: string) => {
    req.headers.set('viewer', ctx);
    return owner.handleRequest(req);
  },
  graph,
  mutations: ['rename'],
} as const;
const host = createFateServer({ ...local, context: () => 'ada', graphs: [binding] });
test('only published fields are selectable and optimistic on graph mutations', () => {
  const definition = mutation<
    User,
    { name: string },
    SelectedMutationResult<API['rename']['output']>
  >('User');
  type Rename = MutationFunction<typeof definition & { key: string }>;
  const invoke = (rename: Rename) => {
    const input = { name: 'Grace' };
    const response = rename({ input, select: { name: true } });
    // @ts-expect-error The owner returns extra, but the graph never publishes it.
    void rename({ input, select: { extra: true, name: true } });
    // @ts-expect-error Optimistic updates must use the same published fields.
    void rename({ input, optimistic: { extra: 'hidden', id: '1' } });
    return response;
  };
  expectTypeOf<NonNullable<Awaited<ReturnType<typeof invoke>>['result']>>().toHaveProperty('name');
});

const op = {
  id: 'a',
  input: { name: 'Grace' },
  kind: 'mutation',
  mutationId: 'id-1',
  name: 'rename',
  select: ['name'],
};
const post = async (
  server: Pick<typeof host, 'handleRequest'>,
  operation: unknown = op,
  hops = 0,
) => {
  const response = await server.handleRequest(
    new Request('https://blog/fate', {
      body: JSON.stringify({ operations: [operation], version: 4 }),
      headers: { 'content-type': 'application/json', 'x-fate-hops': String(hops) },
      method: 'POST',
    }),
  );
  return ((await response.json()) as { results: Array<unknown> }).results[0];
};
const publish = (mutations: Array<string>) =>
  createGraphSource({
    moduleExports: { fate: owner, Graph: { User: user } },
    mutations,
    name: 'directory',
    types: './server.ts',
  });
test('publishes and binds only named mutations with their original input and output types', async () => {
  expectTypeOf<keyof InferFateAPI<typeof host>['mutations']>().toEqualTypeOf<'rename'>();
  expectTypeOf<InferFateAPI<typeof host>['mutations']['rename']['input']>().toEqualTypeOf<{
    name: string;
  }>();
  expect(publish(['rename'])).toContain('"rename": "User"');
  expect(publish(['user.rename'])).toContain('"user.rename": "User"');
  expect(publish([])).not.toContain('rename');
  expect(() => publish(['missing'])).toThrow(/mutation/);
  expect(
    createClientSource({
      moduleExports: { fate: host },
      moduleName: './host.ts',
      transport: 'native',
    }),
  ).toContain("FateAPI['mutations']['rename']['input']");
  expect(await post(host)).toEqual({ data: { id: '1', name: 'Grace' }, id: 'a', ok: true });
  expect(resolve).toHaveBeenCalledWith(
    expect.objectContaining({ ctx: 'ada', mutationId: 'id-1', select: ['name', 'id'] }),
  );
  expect(await post(host, { ...op, name: 'other' })).toMatchObject({
    error: { code: 'NOT_FOUND' },
    ok: false,
  });
  expect(await post(host, { ...op, select: ['missing'] })).toMatchObject({
    error: { code: 'BAD_REQUEST' },
    ok: false,
  });
  expect(await post(host, op, 8)).toMatchObject({ error: { code: 'BAD_REQUEST' }, ok: false });
  expect(resolve).toHaveBeenCalledTimes(1);
});
test('keeps the owner’s admission and distinguishes rejection from a committed partial result', async () => {
  const denied = createFateServer({ ...local, context: () => 'guest', graphs: [binding] });
  expect(await post(denied)).toEqual({
    error: { code: 'FORBIDDEN', message: 'Denied.', status: 429 },
    id: 'a',
    ok: false,
  });
  expect(await post(host, { ...op, input: { name: '' } })).toMatchObject({
    committed: true,
    data: { id: '1', name: null },
    fieldErrors: [{ path: ['name'] }],
    ok: false,
  });
});
test('rejects conflicts, missing publication and missing result lookups at startup', () => {
  expect(() =>
    createFateServer({ ...local, context: () => 'ada', graphs: [binding], mutations: { rename } }),
  ).toThrow(/Duplicate mutation/);
  expect(() =>
    createFateServer({ ...local, context: () => 'ada', graphs: [{ ...binding, byId: [] }] }),
  ).toThrow(/mutation/);
  expect(() =>
    createFateServer({
      ...local,
      context: () => 'ada',
      // @ts-expect-error A binding cannot expose an unpublished mutation.
      graphs: [{ ...binding, mutations: ['missing'] }],
    }),
  ).toThrow(/mutation/);
});

test('only the owner commits and replays durable writes after a lost reply or a host limit change', async () => {
  const receipts = new Map<string, MutationReceipt>();
  const directory = createFateServer({
    ...ownerOptions,
    idempotency: createMutationIdempotency<string>({
      scope: (viewer) => viewer,
      store: {
        transaction(context, scope, id, run) {
          const key = scope + id;
          return run({
            context,
            read: async () => receipts.get(key),
            write: async (receipt) => {
              receipts.set(key, receipt);
            },
          });
        },
      },
    }),
    mutations: { rename },
  });
  let drop = true;
  const reduced = defineGraph<{ User: Omit<User, 'name'> }, API>(
    'directory',
    1,
    { User: { fields: { id: true } } },
    { other: 'User', rename: 'User', 'user.rename': 'User' },
  );
  const expanded = defineGraph<{ User: User & { peers: Array<User> } }, API>(
    'directory',
    1,
    { User: { fields: { id: true, name: true, peers: { listOf: 'User' } } } },
    { other: 'User', rename: 'User', 'user.rename': 'User' },
  );
  const app = (limit: number, contract: typeof graph | typeof reduced | typeof expanded = graph) =>
    createFateServer({
      ...local,
      complexity: { complexity: limit },
      context: () => 'ada',
      graphs: [
        {
          ...binding,
          fetch: async (req, ctx) => {
            req.headers.set('viewer', ctx);
            const response = await directory.handleRequest(req);
            if (drop) {
              drop = false;
              throw new Error('Response lost');
            }
            return response;
          },
          graph: contract,
        },
      ],
      maxPageSize: limit,
    });
  const mutation = { id: 'saved', scope: 'ada' };
  const write = { ...op, mutation, mutationId: undefined };
  const initial = app(10);
  expect(await post(initial, write)).toMatchObject({
    error: { code: 'INTERNAL_ERROR' },
    ok: false,
  });
  expect(resolve).toHaveBeenCalledWith(
    expect.objectContaining({
      mutationId: 'saved',
      selection: expect.objectContaining({ maxPageSize: 10 }),
    }),
  );
  const success = { data: { id: '1', name: 'Grace' }, id: 'a', ok: true };
  expect(await post(initial, write)).toEqual(success);
  expect(await post(app(1), write)).toEqual(success);
  expect(await post(app(1), write, 8)).toMatchObject({ error: { code: 'BAD_REQUEST' }, ok: false });
  expect(await post(initial, { ...write, mutation: { ...mutation, replayOnly: true } })).toEqual(
    success,
  );
  expect(
    await post(initial, { ...write, mutation: { ...mutation, id: 'missing', replayOnly: true } }),
  ).toMatchObject({
    error: { code: 'NOT_FOUND', issues: { fateReceiptMissing: true } },
    ok: false,
  });
  expect(
    await post(initial, { ...write, mutation: { ...mutation, scope: 'other' } }),
  ).toMatchObject({ error: { code: 'UNAUTHORIZED' }, ok: false });
  expect(await post(host, write)).toMatchObject({ error: { code: 'BAD_REQUEST' }, ok: false });
  // A rolling deploy can remove a field between the write and its retry.
  const upgraded = app(10, reduced);
  for (const identity of [mutation, { ...mutation, replayOnly: true }]) {
    const replay = await post(upgraded, { ...write, mutation: identity });
    expect(replay).toMatchObject({ committed: true, ok: false });
    expect(replay).not.toHaveProperty('data');
  }
  expect(
    await post(upgraded, { ...write, mutation: { ...mutation, id: 'new', replayOnly: true } }),
  ).toMatchObject({
    error: { code: 'NOT_FOUND', issues: { fateReceiptMissing: true } },
    ok: false,
  });
  expect(
    await post(upgraded, { ...write, mutation: { ...mutation, scope: 'other' } }),
  ).toMatchObject({ error: { code: 'UNAUTHORIZED' }, ok: false });
  expect(await post(upgraded, { ...write, mutation: { ...mutation, id: 'new' } })).toMatchObject({
    error: { code: 'BAD_REQUEST' },
    ok: false,
  });
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(receipts.size).toBe(1);

  // Owner defaults must not change the receipt identity for cursor-only arguments.
  const paged = {
    ...write,
    mutation: { ...mutation, id: 'paged' },
    select: ['name', 'peers.id'],
    selectionArgs: { peers: { after: 'cursor' } },
  };
  expect(await post(app(100, expanded), paged)).toEqual(success);
  expect(await post(initial, paged)).toMatchObject({ committed: true, ok: false });
  expect(resolve).toHaveBeenCalledTimes(2);
});

test('preserves optimistic metadata and projects each member of a complete list', async () => {
  const directory = defineGraph<{ User: User & { friends: Array<User> } }, Pick<API, 'rename'>>(
    'directory',
    1,
    { User: { fields: { friends: { listOf: 'User' }, id: true, name: true } } },
    { rename: 'User' },
  );
  const row = withOptimisticSnapshot(
    { __typename: 'User', friends: [{ extra: 1, id: '2', name: 'Grace' }], id: '1' },
    { appliedMutationIds: ['id-1'], revision: 5 },
  );
  const server = createFateServer({
    ...local,
    context: () => 'ada',
    graphs: [
      {
        ...binding,
        fetch: async () =>
          Response.json({ results: [{ data: row, id: 'a', ok: true }], version: 4 }),
        graph: directory,
      },
    ],
  });
  const result = (await post(server, { ...op, select: ['friends.name'] })) as {
    data: Record<string, unknown>;
  };
  expect(result.data.__typename).toBe('User');
  expect(result.data.friends).toEqual([{ id: '2', name: 'Grace' }]);
  expect(readOptimisticSnapshot(result.data)).toEqual({
    appliedMutationIds: ['id-1'],
    revision: 5,
  });
});

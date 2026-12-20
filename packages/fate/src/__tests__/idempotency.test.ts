import { createHash, createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import {
  createMutationIdempotency,
  type IdempotencyStore,
  type MutationReceipt,
} from '../idempotency.ts';
import type { MutationIdentity } from '../persistence-types.ts';
import { FateRequestError } from '../protocol.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createFateServer } from '../server/http.ts';
import { createTRPCTransport } from '../transport.ts';

const databases: Array<DatabaseSync> = [];
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close();
  }
});
const setup = (
  enabled = true,
  options: Omit<Parameters<typeof createMutationIdempotency>[0], 'scope' | 'store'> = {},
  complexity?: number | { breadth?: number; complexity: number; depth?: number },
) => {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  db.exec(
    'CREATE TABLE counter (value INTEGER); INSERT INTO counter VALUES (0); CREATE TABLE receipts (scope TEXT, id TEXT, value TEXT, PRIMARY KEY(scope, id))',
  );
  type Context = { db: DatabaseSync; scope: string };
  let tail: Promise<unknown> = Promise.resolve();
  const store: IdempotencyStore<Context> = {
    transaction(context, scope, id, run) {
      // Serialize this connection. BEGIN IMMEDIATE also excludes other SQLite writers.
      const task = tail
        .catch(() => {})
        .then(async () => {
          db.exec('BEGIN IMMEDIATE');
          try {
            const result = await run({
              context,
              async read() {
                const row = db
                  .prepare('SELECT value FROM receipts WHERE scope = ? AND id = ?')
                  .get(scope, id);
                return row ? (JSON.parse(String(row.value)) as MutationReceipt) : undefined;
              },
              async write(receipt) {
                db.prepare('INSERT INTO receipts VALUES (?, ?, ?)').run(
                  scope,
                  id,
                  JSON.stringify(receipt),
                );
              },
            });
            db.exec('COMMIT');
            return result;
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
        });
      tail = task;
      return task;
    },
  };
  const resolve = vi.fn(({ ctx, input }: { ctx: Context; input: { fail?: boolean } }) => {
    ctx.db.exec('UPDATE counter SET value = value + 1');
    if (input.fail) {
      throw new FateRequestError('BAD_REQUEST', 'Rejected');
    }
    return { id: 'counter', value: ctx.db.prepare('SELECT value FROM counter').get()!.value };
  });
  const idempotency = createMutationIdempotency({
    ...options,
    scope: (ctx: Context) => ctx.scope,
    store,
  });
  const server = createFateServer({
    complexity: typeof complexity === 'number' ? { complexity } : complexity,
    context: () => ({ db, scope: 'account:1' }),
    idempotency: enabled ? idempotency : undefined,
    mutations: { increment: { resolve, type: 'Counter' } },
    roots: {},
    sources: {
      getSource: () => {
        throw new Error('Unused');
      },
      registry: createSourceRegistry<Context>([]),
    },
  });
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
    server.handleRequest(new Request(url, init)),
  );
  const transport = createHTTPTransport<{
    mutations: { increment: { input: { fail?: boolean }; output: { id: string; value: number } } };
  }>({ fetch, url: 'http://fate.test/' });
  return { db, fetch, resolve, store, transport };
};
const identity = { id: 'logical-mutation-1', scope: 'account:1' };

test('an over-budget read cannot reject simultaneous immediate and durable writes', async () => {
  const { db, fetch, transport } = setup(true, {}, 4);
  const select = new Set(['value']);
  const [first, read, second] = await Promise.allSettled([
    transport.mutate!('increment', {}, select),
    transport.fetchById('Counter', ['1', '2', '3'], select),
    transport.mutateDurably!('increment', {}, select, identity),
  ]);
  expect(read).toMatchObject({ reason: { code: 'BAD_REQUEST' }, status: 'rejected' });
  expect(first.status).toBe('fulfilled');
  expect(second.status).toBe('fulfilled');
  expect(db.prepare('SELECT value FROM counter').get()!.value).toBe(2);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetch.mock.calls[0][1]?.body as string).operations).toMatchObject([
    { id: '1', kind: 'mutation' },
    { id: '3', kind: 'mutation', mutation: identity },
  ]);
});

test('native protocol and database transaction deduplicate simultaneous and later deliveries', async () => {
  const { db, resolve, transport } = setup();
  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      transport.mutateDurably!('increment', {}, new Set(['value']), identity),
    ),
  );
  expect(results).toEqual(Array.from({ length: 6 }, () => ({ id: 'counter', value: 1 })));
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(db.prepare('SELECT value FROM counter').get()!.value).toBe(1);
  await expect(
    transport.mutateDurably!('increment', {}, new Set(['value']), identity),
  ).resolves.toEqual({
    id: 'counter',
    value: 1,
  });
});

test('effect and receipt roll back together when the resolver rejects', async () => {
  const { db, transport } = setup();
  await expect(
    transport.mutateDurably!('increment', { fail: true }, new Set(['value']), identity),
  ).rejects.toThrow('Rejected');
  expect(db.prepare('SELECT value FROM counter').get()!.value).toBe(0);
  expect(db.prepare('SELECT COUNT(*) AS count FROM receipts').get()!.count).toBe(0);
});

test('identities cannot be reused with changed inputs or another authenticated account', async () => {
  const { resolve, transport } = setup();
  await transport.mutateDurably!('increment', {}, new Set(['value']), identity);
  await expect(
    transport.mutateDurably!('increment', { fail: false }, new Set(['value']), identity),
  ).rejects.toThrow(/different input/);
  await expect(
    transport.mutateDurably!('increment', {}, new Set(['value']), { ...identity, scope: 'other' }),
  ).rejects.toThrow(/authenticated/);
  expect(resolve).toHaveBeenCalledTimes(1);
});

test('server without idempotency rejects durable calls before effects; ordinary calls still work', async () => {
  const { resolve, transport } = setup(false);
  await expect(
    transport.mutateDurably!('increment', {}, new Set(['value']), identity),
  ).rejects.toThrow(/createFateServer.*idempotency/i);
  expect(resolve).not.toHaveBeenCalled();
  await expect(transport.mutate!('increment', {}, new Set(['value']))).resolves.toEqual({
    id: 'counter',
    value: 1,
  });
});

test('durable HTTP calls reject on a legacy server before its resolver can execute', async () => {
  const effect = vi.fn();
  const versions: Array<number> = [];
  const transport = createHTTPTransport<{
    mutations: { increment: { input: object; output: object } };
  }>({
    async fetch(_url, init) {
      const body = JSON.parse(String(init?.body));
      versions.push(body.version);
      if (body.version !== 1) {
        return Response.json({ error: 'Invalid fate protocol request.' }, { status: 400 });
      }
      return Response.json({
        results: body.operations.map(({ id }: { id: string }) => {
          effect();
          return { data: {}, id, ok: true };
        }),
        version: 1,
      });
    },
    url: 'http://legacy.test/',
  });
  await expect(transport.mutateDurably!('increment', {}, new Set(), identity)).rejects.toThrow();
  expect(effect).not.toHaveBeenCalled();
  await expect(transport.mutate!('increment', {}, new Set())).rejects.toThrow();
  expect(effect).not.toHaveBeenCalled();
  expect(versions).toEqual([4, 4]);
});

test('durable identity metadata cannot be sent as an ignorable version 1 extension', async () => {
  const { fetch, resolve } = setup();
  const response = await fetch('http://fate.test/', {
    body: JSON.stringify({
      operations: [
        {
          id: '1',
          input: {},
          kind: 'mutation',
          mutation: identity,
          name: 'increment',
          select: ['value'],
        },
      ],
      version: 1,
    }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  expect(response.status).toBe(400);
  expect(resolve).not.toHaveBeenCalled();
});

test.each(['trpc', 'graphql'])(
  '%s can route durable deliveries to an idempotent endpoint and safely retry lost responses',
  async (kind) => {
    const { resolve, transport: http } = setup();
    let drop = true;
    const mutateDurably = vi.fn(
      async (
        name: 'increment',
        input: { fail?: boolean },
        select: Set<string>,
        mutationIdentity: MutationIdentity,
      ) => {
        const result = await http.mutateDurably!(name, input, select, mutationIdentity);
        if (drop) {
          drop = false;
          throw new TypeError('Lost response after commit');
        }
        return result;
      },
    );
    const ordinary = vi.fn(async (_input: { fail?: boolean }) => ({ id: 'counter', value: 0 }));
    const graphQLFetch = vi.fn();
    const transport =
      kind === 'trpc'
        ? createTRPCTransport({
            byId: {},
            client: {} as any,
            mutateDurably,
            mutations: { increment: () => ordinary },
          })
        : createGraphQLTransport<{
            increment: { input: { fail?: boolean }; output: { id: string; value: number } };
          }>({
            fetch: graphQLFetch,
            mutateDurably,
            mutations: { increment: { entity: 'Counter', field: 'increment' } },
            types: [{ type: 'Counter' }],
            url: 'http://graphql.test/',
          });
    await expect(
      transport.mutateDurably!('increment', {}, new Set(['value']), identity),
    ).rejects.toThrow('Lost response');
    await expect(
      transport.mutateDurably!('increment', {}, new Set(['value']), identity),
    ).resolves.toEqual({ id: 'counter', value: 1 });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(mutateDurably.mock.calls.map((call) => call[3])).toEqual([identity, identity]);
    expect(ordinary).not.toHaveBeenCalled();
    expect(graphQLFetch).not.toHaveBeenCalled();
  },
);

test('receipt-only recovery never executes an absent mutation and replays an existing result', async () => {
  const { fetch, resolve, transport } = setup();
  const lookup = { ...identity, replayOnly: true as const };
  await expect(
    transport.mutateDurably!('increment', {}, new Set(['value']), lookup),
  ).rejects.toMatchObject({ status: 404 });
  expect(resolve).not.toHaveBeenCalled();
  const result = await transport.mutateDurably!('increment', {}, new Set(['value']), identity);
  await expect(
    transport.mutateDurably!('increment', {}, new Set(['value']), lookup),
  ).resolves.toEqual(result);
  await expect(
    transport.mutateDurably!('increment', { fail: true }, new Set(['value']), lookup),
  ).rejects.toMatchObject({ status: 400 });
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).version)).toEqual([
    4, 4, 4, 4,
  ]);
});

test.each([1, 2, 3, 5])(
  'receipt-only metadata rejects unsupported protocol version %s',
  async (version) => {
    const { fetch, resolve } = setup();
    const response = await fetch('http://fate.test/', {
      body: JSON.stringify({
        operations: [
          {
            id: 'request',
            input: {},
            kind: 'mutation',
            mutation: { ...identity, replayOnly: true },
            name: 'increment',
            select: ['value'],
          },
        ],
        version,
      }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    expect(response.status).toBe(400);
    expect(resolve).not.toHaveBeenCalled();
  },
);

test('expired identities cannot execute again after their receipts are pruned', async () => {
  const now = Date.now();
  const current = setup();
  const id = `fate:1:${now}:${now + 1000}:${crypto.randomUUID()}`;
  const identity = { id, scope: 'account:1' };
  await current.transport.mutateDurably!('increment', {}, new Set(['value']), identity);
  const receipt = JSON.parse(String(current.db.prepare('SELECT value FROM receipts').get()!.value));
  expect(receipt.expiresAt).toBe(now + 1000);
  current.db.exec('DELETE FROM receipts');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 1000);
  try {
    await expect(
      current.transport.mutateDurably!('increment', {}, new Set(['value']), identity),
    ).rejects.toMatchObject({ code: 'MUTATION_EXPIRED', status: 410 });
    await expect(
      current.transport.mutateDurably!('increment', {}, new Set(['value']), {
        ...identity,
        replayOnly: true,
      }),
    ).rejects.toMatchObject({ status: 410 });
    expect(current.resolve).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

test('rejects future clocks, excessive lifetimes, malformed identities, and retired legacy identities', async () => {
  const now = Date.now();
  const current = setup(true, { allowLegacyIdentities: false, maxAge: 1000 });
  for (const id of [
    'old-key',
    'fate:1:invalid',
    `fate:1:${now}:${now + 1001}:${crypto.randomUUID()}`,
    `fate:1:${now + 600_000}:${now + 600_001}:${crypto.randomUUID()}`,
  ]) {
    await expect(
      current.transport.mutateDurably!('increment', {}, new Set(['value']), {
        id,
        scope: 'account:1',
      }),
    ).rejects.toThrow();
  }
  expect(current.resolve).not.toHaveBeenCalled();
});

test('bounded identities fail closed against servers that only support unbounded receipts', async () => {
  const effect = vi.fn();
  const transport = createHTTPTransport<{
    mutations: { increment: { input: object; output: object } };
  }>({
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      if (request.version !== 2) {
        return Response.json({ error: 'Unsupported protocol.' }, { status: 400 });
      }
      effect();
      return Response.json({ results: [], version: 2 });
    },
    url: 'http://old.test/',
  });
  const now = Date.now();
  await expect(
    transport.mutateDurably!('increment', {}, new Set(), {
      id: `fate:1:${now}:${now + 1000}:${crypto.randomUUID()}`,
      scope: 'account:1',
    }),
  ).rejects.toThrow();
  expect(effect).not.toHaveBeenCalled();
});

test('rechecks expiry after waiting for the receipt lock', async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const resolve = vi.fn(async () => 'saved');
  const write = vi.fn();
  const idempotency = createMutationIdempotency({
    scope: () => 'account:1',
    store: {
      transaction: async (context, _scope, _id, run) =>
        run({
          context,
          read: async () => {
            clock.mockReturnValue(now + 1000);
            return undefined;
          },
          write,
        }),
    },
  });
  try {
    await expect(
      idempotency.execute({
        ctx: {},
        identity: { id: `fate:1:${now}:${now + 1000}:${crypto.randomUUID()}`, scope: 'account:1' },
        input: {},
        name: 'increment',
        resolve,
        select: [],
      }),
    ).rejects.toMatchObject({ code: 'MUTATION_EXPIRED', status: 410 });
    expect(resolve).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

test('durable mutations bind receipts to the selected field arguments', async () => {
  const { resolve, transport } = setup();
  const selectionArgs = { value: { format: 'decimal' } };
  const send = (fields: typeof selectionArgs) =>
    transport.mutateDurably!('increment', {}, new Set(['value']), identity, fields);
  await send(selectionArgs);
  await send(selectionArgs);
  await expect(send({ value: { format: 'hex' } })).rejects.toMatchObject({ status: 400 });
  expect(resolve).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ input: {}, selectionArgs }),
  );
});

const firstKey = { id: 'first', key: 'a'.repeat(32) };
const nextKey = { id: 'next', key: 'b'.repeat(32) };

const savedReceipt = (db: DatabaseSync, id = identity.id): MutationReceipt =>
  JSON.parse(String(db.prepare('SELECT value FROM receipts WHERE id = ?').get(id)!.value));

const seedReceipt = (db: DatabaseSync, receipt: MutationReceipt) =>
  db
    .prepare('INSERT INTO receipts VALUES (?, ?, ?)')
    .run(identity.scope, identity.id, JSON.stringify(receipt));

test.each([false, true])(
  'receipt fingerprints omit the request and bind the mutation ID (keyed: %s)',
  async (keyed) => {
    const { db, resolve, transport } = setup(true, { receiptKeys: keyed ? [firstKey] : undefined });
    const send = (id: string, input: { fail?: boolean; note?: string }) =>
      transport.mutateDurably!('increment', input, new Set(['value']), { ...identity, id });
    const input = { fail: false, note: 'input-only'.repeat(1000) };
    await send('one', input);
    const receipt = savedReceipt(db, 'one');
    expect(receipt.fingerprint).toMatch(keyed ? /^h1:first:/ : /^s1:/);
    expect(receipt.fingerprint.length).toBeLessThan(100);
    expect(JSON.stringify(receipt)).not.toContain('input-only');
    await send('one', Object.fromEntries(Object.entries(input).reverse()));
    await expect(send('one', {})).rejects.toMatchObject({ status: 400 });
    await send('two', input);
    expect(savedReceipt(db, 'two').fingerprint).not.toBe(receipt.fingerprint);
    expect(resolve).toHaveBeenCalledTimes(2);
  },
);

// Captured from the pre-digest server for increment({}, ['value']).
const originalFingerprint =
  '["object",[["input",["object",[]]],["name",["string","increment"]],["select",["array",[["string","value"]]]]]]';

test('adopting and rotating receipt keys preserves replay without repeating a write', async () => {
  const send = ({ transport }: ReturnType<typeof setup>, replayOnly = false) =>
    transport.mutateDurably!('increment', {}, new Set(['value']), {
      ...identity,
      ...(replayOnly && { replayOnly: true }),
    });
  const unkeyed = setup();
  const original = await send(unkeyed);
  const payload = JSON.stringify([identity.scope, identity.id, JSON.parse(originalFingerprint)]);
  expect(savedReceipt(unkeyed.db).fingerprint).toBe(
    `s1:${createHash('sha256').update(payload).digest('base64')}`,
  );
  const keyed = setup(true, { receiptKeys: [firstKey] });
  seedReceipt(keyed.db, savedReceipt(unkeyed.db));
  await expect(send(keyed, true)).resolves.toEqual(original);
  expect(keyed.resolve).not.toHaveBeenCalled();

  const previous = setup(true, { receiptKeys: [firstKey] });
  await send(previous);
  expect(savedReceipt(previous.db).fingerprint).toBe(
    `h1:first:${createHmac('sha256', firstKey.key).update(payload).digest('base64')}`,
  );
  const current = setup(true, { receiptKeys: [nextKey, firstKey] });
  seedReceipt(current.db, savedReceipt(previous.db));
  await expect(send(current)).resolves.toEqual(original);
  await expect(
    current.transport.mutateDurably!('increment', { fail: false }, new Set(['value']), identity),
  ).rejects.toMatchObject({ status: 400 });
  expect(current.resolve).not.toHaveBeenCalled();
  await current.transport.mutateDurably!('increment', {}, new Set(), { ...identity, id: 'new' });
  expect(savedReceipt(current.db, 'new').fingerprint).toMatch(/^h1:next:/);

  for (const receiptKeys of [undefined, [nextKey]]) {
    const missing = setup(true, { receiptKeys });
    seedReceipt(missing.db, savedReceipt(previous.db));
    await expect(send(missing)).rejects.toMatchObject({ status: 500 });
    expect(missing.resolve).not.toHaveBeenCalled();
  }
});

test('a pre-upgrade receipt can be replayed but still rejects a changed request', async () => {
  const { db, resolve, transport } = setup(true, { receiptKeys: [firstKey] });
  seedReceipt(db, {
    fingerprint: originalFingerprint,
    result: [
      'object',
      [
        ['id', ['string', 'counter']],
        ['value', ['number', 42]],
      ],
    ],
  });
  const send = (field: string) =>
    transport.mutateDurably!('increment', {}, new Set([field]), identity);
  await expect(send('value')).resolves.toEqual({ id: 'counter', value: 42 });
  await expect(send('id')).rejects.toMatchObject({ status: 400 });
  expect(resolve).not.toHaveBeenCalled();
});

test('invalid receipt keys fail at setup instead of falling back to unkeyed receipts', () => {
  for (const receiptKeys of [
    [],
    [firstKey, firstKey],
    [{ ...firstKey, id: '' }],
    [{ ...firstKey, id: 'old:key' }],
    [{ ...firstKey, key: '' }],
    [{ ...firstKey, key: 'short' }],
  ]) {
    expect(() => setup(true, { receiptKeys })).toThrow(/receiptKeys/);
  }
});

test('durable retries recover a saved result above the execution budget, without admitting a miss', async () => {
  const original = setup();
  const select = new Set(['value', 'id']);
  const result = await original.transport.mutateDurably!('increment', {}, select, identity);
  const { db, resolve, store, transport } = setup(true, {}, 2);
  seedReceipt(db, savedReceipt(original.db));
  const lookup = vi.spyOn(store, 'transaction');
  const send = (mutation: MutationIdentity) =>
    transport.mutateDurably!('increment', {}, select, mutation);
  await expect(send(identity)).resolves.toEqual(result);
  await expect(send({ ...identity, replayOnly: true })).resolves.toEqual(result);
  await expect(send({ ...identity, id: 'new' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await expect(send({ ...identity, id: 'new', replayOnly: true })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
  expect(lookup).toHaveBeenCalledTimes(4);
  expect(resolve).not.toHaveBeenCalled();
  expect(db.prepare('SELECT COUNT(*) AS count FROM receipts').get()!.count).toBe(1);
});

test.each([{ breadth: 1 }, { depth: 1 }])(
  'retains structural limits before receipt lookup with %o',
  async (limits) => {
    const { store, transport } = setup(true, {}, { ...limits, complexity: 1 });
    const lookup = vi.spyOn(store, 'transaction');
    await expect(
      transport.mutateDurably!('increment', {}, new Set(['value']), identity),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(lookup).not.toHaveBeenCalled();
  },
);

test('batch complexity includes every outstanding write and returns completed receipts in order', async () => {
  const { db, resolve, transport } = setup(true, {}, 2);
  const select = new Set(['value']);
  const send = (id: string) =>
    transport.mutateDurably!('increment', {}, select, { ...identity, id });
  const saved = await send('saved');
  const batch = await Promise.allSettled([
    send('new'),
    send('saved'),
    transport.mutate!('increment', {}, select),
  ]);
  const rejected = { reason: { code: 'BAD_REQUEST' }, status: 'rejected' };
  expect(batch).toMatchObject([rejected, { status: 'fulfilled', value: saved }, rejected]);
  expect(resolve).toHaveBeenCalledOnce();
  expect(db.prepare('SELECT COUNT(*) AS count FROM receipts').get()!.count).toBe(1);
  await expect(Promise.all([send('new'), send('saved')])).resolves.toEqual([
    { id: 'counter', value: 2 },
    saved,
  ]);
  expect(resolve).toHaveBeenCalledTimes(2);
});

import { PGlite } from '@electric-sql/pglite';
import {
  createClient,
  createHTTPTransport,
  mutation,
  type InferFateAPI,
  type MutationIdentity,
} from '@nkzw/fate';
import { createPersistence, type PersistenceStorage } from '@nkzw/fate/persistence';
import { createFateServer } from '@nkzw/fate/server';
import { eq, sql } from 'drizzle-orm';
import { drizzle as drizzleD1 } from 'drizzle-orm/d1';
import { drizzle as drizzlePGlite } from 'drizzle-orm/pglite';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { fateMutationReceipts as d1Receipts } from '../schema-d1.ts';
import { fateMutationReceipts as pgReceipts } from '../schema-pg.ts';
import {
  createVoidFateLive,
  createVoidMutationIdempotency,
  defineVoidFateRoute,
  deleteExpiredFateMutationReceipts,
  getVoidFatePersistenceKey,
  type VoidFateDatabase,
  type VoidFateReceiptTable,
} from '../server.ts';

type Context = { db: VoidFateDatabase; user: { id: string } | null };
type Database = any;
type Result = Readonly<{ run?: number | string; value?: number }>;
type Harness = Readonly<{
  db: Database;
  table: VoidFateReceiptTable;
}>;

const day = 24 * 60 * 60 * 1000;
const scope = getVoidFatePersistenceKey('u1');
const context: Context = { db: undefined as never, user: { id: 'u1' } };
const expiringId = (maxAge = day) => {
  const createdAt = Date.now();
  return `fate:1:${createdAt}:${createdAt + maxAge}:${crypto.randomUUID()}`;
};

const writeItem =
  (value: number, fail = false) =>
  async (ctx: Context) => {
    await (ctx.db as Database).execute(
      sql`INSERT INTO items (id, value) VALUES ('item', ${value}) ON CONFLICT (id) DO UPDATE SET value = ${value}`,
    );
    if (fail) {
      throw new Error('Failed');
    }
    return { value };
  };

let miniflare: Miniflare;
let pglite: PGlite | undefined;
const harnesses: Record<'D1' | 'PostgreSQL', () => Promise<Harness>> = {
  D1: async () => {
    const d1 = await miniflare.getD1Database('DB');
    await d1.exec('DROP TABLE IF EXISTS fate_mutation_receipts');
    await d1.exec('DROP TABLE IF EXISTS items');
    await d1.exec(
      'CREATE TABLE fate_mutation_receipts (scope text NOT NULL, id text NOT NULL, status text NOT NULL, claimed_at integer NOT NULL, fingerprint text, result text, expires_at integer, PRIMARY KEY (scope, id))',
    );
    await d1.exec('CREATE TABLE items (id text PRIMARY KEY, value integer NOT NULL)');
    return {
      db: drizzleD1(d1 as never),
      table: d1Receipts,
    };
  },
  PostgreSQL: async () => {
    pglite ??= new PGlite();
    await pglite.exec(`
      DROP TABLE IF EXISTS fate_mutation_receipts;
      DROP TABLE IF EXISTS items;
      CREATE TABLE fate_mutation_receipts (scope text NOT NULL, id text NOT NULL, status text NOT NULL, claimed_at bigint NOT NULL, fingerprint text, result json, expires_at bigint, PRIMARY KEY (scope, id));
      CREATE TABLE items (id text PRIMARY KEY, value integer NOT NULL);
    `);
    return { db: drizzlePGlite(pglite), table: pgReceipts };
  },
};

beforeAll(async () => {
  miniflare = new Miniflare(
    convertV4MiniflareOptions({
      d1Databases: { DB: 'void-fate-test' },
      modules: true,
      script: 'export default { fetch() { return new Response(null); } }',
    }),
  );
  await miniflare.ready;
}, 30_000);

afterAll(async () => {
  await miniflare?.dispose();
  await pglite?.close();
});

describe.each(['D1', 'PostgreSQL'] as const)('%s', (dialect) => {
  let harness: Harness;
  let runs: number;
  const idempotency = () =>
    createVoidMutationIdempotency<Context>({
      db: harness.db,
      pruneProbability: 0,
      scope: (ctx) => (ctx.user ? getVoidFatePersistenceKey(ctx.user.id) : ''),
      table: harness.table,
    });
  const execute = (
    identity: Partial<MutationIdentity> & { id: string },
    input: unknown = { value: 1 },
    resolve: (ctx: Context) => Promise<Result> = async () => ({ run: ++runs }),
    ctx: Context = { ...context, db: harness.db },
  ) =>
    idempotency().execute({
      ctx,
      identity: { scope, ...identity },
      input,
      name: 'item.set',
      resolve,
      select: ['value'],
    });
  const rows = () => harness.db.select().from(harness.table);

  beforeEach(async () => {
    harness = await harnesses[dialect]();
    runs = 0;
  });

  test('runs a mutation once and replays its saved result', async () => {
    const id = expiringId();
    await expect(execute({ id })).resolves.toEqual({ run: 1 });
    await expect(execute({ id })).resolves.toEqual({ run: 1 });
    await expect(execute({ id, replayOnly: true })).resolves.toEqual({ run: 1 });
    expect(runs).toBe(1);
    const [row] = await rows();
    expect(row).toMatchObject({ id, scope, status: 'done' });
    expect(row.expiresAt).toBe(Number(id.split(':')[3]));
  });

  test('rejects reused identities and other scopes', async () => {
    const id = expiringId();
    await execute({ id });
    await expect(execute({ id }, { value: 2 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(execute({ id, scope: getVoidFatePersistenceKey('u2') })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      execute({ id }, undefined, undefined, { db: harness.db, user: null }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(runs).toBe(1);
  });

  test('lets a failed mutation run again', async () => {
    const id = expiringId();
    await expect(
      execute({ id }, undefined, async () => {
        throw new Error('Failed');
      }),
    ).rejects.toThrow('Failed');
    expect(await rows()).toEqual([]);
    await expect(execute({ id })).resolves.toEqual({ run: 1 });
  });

  test('does not run a replay-only mutation without a receipt', async () => {
    await expect(execute({ id: expiringId(), replayOnly: true })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(runs).toBe(0);
    expect(await rows()).toEqual([]);
  });

  test('keeps legacy receipts without an expiry', async () => {
    await execute({ id: 'legacy' });
    const [row] = await rows();
    expect(row).toMatchObject({ expiresAt: null, id: 'legacy', status: 'done' });
  });

  test('deletes receipts and abandoned claims a day after they expire', async () => {
    const now = Date.now();
    await harness.db.insert(harness.table).values([
      { claimedAt: now, expiresAt: now - 2 * day, id: 'old', scope, status: 'done' },
      { claimedAt: now, expiresAt: now - day / 2, id: 'recent', scope, status: 'done' },
      { claimedAt: now, expiresAt: null, id: 'legacy', scope, status: 'done' },
      { claimedAt: now - 2 * day, id: 'abandoned', scope, status: 'pending' },
      { claimedAt: now, id: 'pending', scope, status: 'pending' },
    ]);
    await deleteExpiredFateMutationReceipts({ db: harness.db, table: harness.table });
    expect((await rows()).map((row: { id: string }) => row.id).sort()).toEqual([
      'legacy',
      'pending',
      'recent',
    ]);
  });

  if (dialect === 'PostgreSQL') {
    test('commits the resolver’s writes with the receipt and rolls both back on failure', async () => {
      await expect(execute({ id: expiringId() }, undefined, writeItem(1, true))).rejects.toThrow(
        'Failed',
      );
      expect((await harness.db.execute(sql`SELECT * FROM items`)).rows).toEqual([]);
      expect(await rows()).toEqual([]);
      const id = expiringId();
      await execute({ id }, undefined, writeItem(2));
      expect((await harness.db.execute(sql`SELECT value FROM items`)).rows).toEqual([{ value: 2 }]);
      expect(await rows()).toMatchObject([{ id, status: 'done' }]);
    });

    test('a concurrent retry waits for the first attempt and replays its result', async () => {
      const id = expiringId();
      const { promise, resolve } = Promise.withResolvers<void>();
      const first = execute({ id }, undefined, async () => {
        await promise;
        return { run: ++runs };
      });
      const second = execute({ id });
      resolve();
      await expect(Promise.all([first, second])).resolves.toEqual([{ run: 1 }, { run: 1 }]);
      expect(runs).toBe(1);
    });
  }

  if (dialect === 'D1') {
    test('asks a concurrent retry to try again while the first attempt runs', async () => {
      const id = expiringId();
      const { promise, resolve } = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const first = execute({ id }, undefined, async () => {
        started.resolve();
        await promise;
        return { run: ++runs };
      });
      await started.promise;
      await expect(execute({ id })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
      resolve();
      await expect(first).resolves.toEqual({ run: 1 });
      await expect(execute({ id })).resolves.toEqual({ run: 1 });
      expect(runs).toBe(1);
    });

    test('takes over a claim from a request that stopped', async () => {
      const id = expiringId();
      await harness.db
        .insert(harness.table)
        .values({ claimedAt: Date.now() - 60_000, id, scope, status: 'pending' });
      await expect(execute({ id })).resolves.toEqual({ run: 1 });
      expect(await rows()).toMatchObject([{ id, status: 'done' }]);
    });

    test('a stopped request that finishes late keeps the receipt of the retry that took over', async () => {
      const id = expiringId();
      const { promise, resolve } = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const first = execute({ id }, undefined, async () => {
        started.resolve();
        await promise;
        return { run: 'late' };
      });
      await started.promise;
      await harness.db
        .update(harness.table)
        .set({ claimedAt: Date.now() - 60_000 })
        .where(eq(d1Receipts.id, id));
      await expect(execute({ id })).resolves.toEqual({ run: 1 });
      resolve();
      await expect(first).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
      await expect(execute({ id })).resolves.toEqual({ run: 1 });
    });
  }
});

test('durable mutations from a persisted client run once through the Void route', async () => {
  const harness = await harnesses.D1();
  type Item = { __typename: 'Item'; id: string; value: number };
  const resolve = vi.fn(({ input }: { input: { id: string; value: number } }) => ({
    id: input.id,
    value: input.value,
  }));
  const server = createFateServer({
    context: (): Context => ({ db: harness.db, user: { id: 'u1' } }),
    idempotency: createVoidMutationIdempotency<Context>({
      db: harness.db,
      scope: (ctx) => (ctx.user ? getVoidFatePersistenceKey(ctx.user.id) : ''),
      table: harness.table,
    }),
    mutations: { set: { resolve, type: 'Item' } },
    roots: {},
    sources: {
      getSource: () => {
        throw new Error('This test only executes mutations.');
      },
      registry: new Map(),
    },
  });
  type API = InferFateAPI<typeof server>;
  const route = defineVoidFateRoute(server, createVoidFateLive(), {
    stream: {
      connect: async () => new Response(null),
      control: async () => new Response(null),
      withEnv: () => ({ publish: async () => {} }),
    },
  });
  const transport = createHTTPTransport<API>({
    fetch: async (input, init) =>
      (await route.POST({
        env: {},
        req: { raw: new Request(input, init) },
      } as Parameters<typeof route.POST>[0])) as Response,
    live: false,
    url: 'http://test.local/fate',
  });
  const mutations = {
    set: mutation<Item, { id: string; value: number }, API['mutations']['set']['output']>('Item'),
  };
  const roots = {};
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence: createPersistence({
      key: getVoidFatePersistenceKey('u1'),
      online: () => true,
      storage: memoryStorage(),
    }),
    roots,
    transport,
    types: [{ fields: { value: 'scalar' }, type: 'Item' }],
  });
  try {
    const pending = client.mutations.set({ input: { id: '1', value: 2 } });
    await pending.locallyPersisted;
    await expect(pending).resolves.toMatchObject({
      error: undefined,
      result: { id: '1', value: 2 },
    });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(await harness.db.select().from(harness.table)).toMatchObject([
      { scope: getVoidFatePersistenceKey('u1'), status: 'done' },
    ]);
  } finally {
    client.persistence?.dispose();
  }
});

function memoryStorage(): PersistenceStorage {
  const values = new Map<string, unknown>();
  const locks = new Map<string, Promise<unknown>>();
  return {
    exclusive(key, run) {
      const promise = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(run);
      locks.set(key, promise);
      return promise;
    },
    async read(key) {
      return structuredClone(values.get(key));
    },
    async scan(prefix, after, limit = 64) {
      return [...values.keys()]
        .filter((key) => key.startsWith(prefix) && (!after || key > after))
        .sort()
        .slice(0, limit)
        .map((key) => ({ key, value: structuredClone(values.get(key)) }));
    },
    async writeBatch(entries) {
      for (const [key, value] of structuredClone(entries)) {
        if (value === undefined) {
          values.delete(key);
        } else {
          values.set(key, value);
        }
      }
    },
  };
}

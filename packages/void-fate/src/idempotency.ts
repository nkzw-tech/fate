import {
  createMutationIdempotency,
  type IdempotencyStore,
  type MutationIdempotency,
  type MutationReceipt,
  type MutationReceiptKey,
} from '@nkzw/fate/persistence/server';
import { FateRequestError } from '@nkzw/fate/server';
// Void serves its Drizzle operators from void/db, so apps need not install drizzle-orm.
import { and, eq, lt, or, sql } from 'void/db';
import type { fateMutationReceipts as D1ReceiptTable } from './schema-d1.ts';
import type { fateMutationReceipts as MySQLReceiptTable } from './schema-mysql.ts';
import type { fateMutationReceipts as PgReceiptTable } from './schema-pg.ts';

/** The `fateMutationReceipts` table from `void-fate/schema-d1`, `schema-pg` or `schema-mysql`. */
export type VoidFateReceiptTable =
  | typeof D1ReceiptTable
  | typeof MySQLReceiptTable
  | typeof PgReceiptTable;

/** A Drizzle database such as `db` from `void/db`. */
export type VoidFateDatabase = Readonly<{
  delete: unknown;
  insert: unknown;
  select: unknown;
  update: unknown;
}>;

/** Configures how Void stores and retrieves receipts for retried mutations. */
export type VoidIdempotencyStoreOptions<
  Context,
  TransactionContext extends Context = Context,
> = Readonly<{
  /**
   * D1 only: how long a claimed mutation stays reserved, in milliseconds,
   * before a retry may run it again. Defaults to 30 seconds.
   */
  claimTimeout?: number | undefined;
  db: VoidFateDatabase;
  /** The share of new mutations that also delete expired receipts. Defaults to 0.01. */
  pruneProbability?: number | undefined;
  table: VoidFateReceiptTable;
  /**
   * PostgreSQL and MySQL only: the context passed to the resolver inside the
   * receipt's transaction. Defaults to `{ ...context, db: transaction }`.
   */
  transactionContext?:
    | ((context: Context, transaction: VoidFateDatabase) => TransactionContext)
    | undefined;
}>;

/** Configures how a Void mutation identifies retries and reuses a saved response. */
export type VoidMutationIdempotencyOptions<
  Context,
  TransactionContext extends Context = Context,
> = VoidIdempotencyStoreOptions<Context, TransactionContext> &
  Readonly<{
    allowLegacyIdentities?: boolean | undefined;
    maxAge?: number | undefined;
    /** The first key signs new receipts. Retain previous keys until their receipts expire. */
    receiptKeys?: ReadonlyArray<MutationReceiptKey> | undefined;
    /**
     * The authenticated persistence scope. Must equal the client's persistence
     * key, for example `getVoidFatePersistenceKey(ctx.user.id)`. Return an empty
     * string when nobody is signed in.
     */
    scope(context: Context): string | Promise<string>;
  }>;

type Dialect = 'mysql' | 'pg' | 'sqlite';

type ReceiptRow = Readonly<{
  claimedAt: number;
  expiresAt: number | null;
  fingerprint: string | null;
  result: MutationReceipt['result'] | null;
  status: 'pending' | 'done';
}>;

// Drizzle's query builders differ per dialect; the store only uses the
// parts they share, plus the dialect-specific calls guarded below.
type Database = any;

const day = 24 * 60 * 60 * 1000;
const entityKind = Symbol.for('drizzle:entityKind');

const getDialect = (table: VoidFateReceiptTable): Dialect => {
  for (
    let type: unknown = table.constructor;
    typeof type === 'function';
    type = Object.getPrototypeOf(type)
  ) {
    switch ((type as { [entityKind]?: string })[entityKind]) {
      case 'SQLiteTable':
        return 'sqlite';
      case 'PgTable':
        return 'pg';
      case 'MySqlTable':
        return 'mysql';
    }
  }
  throw new Error(
    `void-fate: Use 'fateMutationReceipts' from 'void-fate/schema-d1', 'void-fate/schema-pg' or 'void-fate/schema-mysql' as the receipt table.`,
  );
};

const toReceipt = (row: ReceiptRow): MutationReceipt => ({
  ...(row.expiresAt != null && { expiresAt: Number(row.expiresAt) }),
  fingerprint: row.fingerprint!,
  result: row.result!,
});

const toCompleted = (receipt: MutationReceipt) =>
  ({
    expiresAt: receipt.expiresAt ?? null,
    fingerprint: receipt.fingerprint,
    result: receipt.result,
    status: 'done',
  }) as const;

/**
 * Deletes receipts more than `margin` past their expiry, and claims on D1 that
 * were never completed. Run it from a cron, for example once a day.
 */
export async function deleteExpiredFateMutationReceipts({
  db,
  margin = day,
  table,
}: Readonly<{ db: VoidFateDatabase; margin?: number; table: VoidFateReceiptTable }>) {
  const before = Date.now() - margin;
  await (db as Database)
    .delete(table)
    .where(
      or(
        lt(table.expiresAt, before),
        and(eq(table.status, 'pending'), lt(table.claimedAt, before)),
      ),
    );
}

/**
 * Saves durable mutation receipts in a Void app's database.
 *
 * On PostgreSQL and MySQL, the receipt and the resolver's writes share one
 * transaction, and a row lock serializes retries of the same mutation. The
 * resolver must write through the transaction context's `db`.
 *
 * D1 has no interactive transactions, so the store claims the mutation, runs
 * the resolver, and then saves its receipt. A request that stops after its
 * resolver ran but before the receipt was saved leaves a claim that a retry may
 * take over after `claimTimeout`, running the resolver again. On D1, durable
 * mutations must therefore be safe to repeat; others should use `persist: false`.
 */
export function createVoidIdempotencyStore<Context, TransactionContext extends Context = Context>({
  claimTimeout = 30_000,
  db: database,
  pruneProbability = 0.01,
  table,
  transactionContext = (context, transaction) =>
    // oxlint-disable-next-line quality/no-chained-type-assertions -- By default the transaction replaces the context's `db`; apps with another shape pass `transactionContext`.
    ({ ...context, db: transaction }) as unknown as TransactionContext,
}: VoidIdempotencyStoreOptions<Context, TransactionContext>): IdempotencyStore<
  Context,
  TransactionContext
> {
  const db = database as Database;
  const dialect = getDialect(table);
  const receipt = (scope: string, id: string) => and(eq(table.scope, scope), eq(table.id, id));
  // Cleanup runs alongside the mutation instead of delaying it.
  const prune = () => {
    if (Math.random() < pruneProbability) {
      void deleteExpiredFateMutationReceipts({ db, table }).catch(() => {});
    }
  };

  if (dialect !== 'sqlite') {
    return {
      async transaction(context, scope, id, run) {
        prune();
        return db.transaction(async (transaction: Database) => {
          const pending = { claimedAt: Date.now(), id, scope, status: 'pending' } as const;
          // Inserting first makes a concurrent request for the same mutation wait
          // until this transaction commits or rolls back.
          await (dialect === 'pg'
            ? transaction.insert(table).values(pending).onConflictDoNothing()
            : transaction
                .insert(table)
                .values(pending)
                .onDuplicateKeyUpdate({ set: { id: sql`${table.id}` } }));
          const [row]: Array<ReceiptRow> = await transaction
            .select()
            .from(table)
            .where(receipt(scope, id))
            .for('update');
          return run({
            context: transactionContext(context, transaction),
            read: async () => (row?.status === 'done' ? toReceipt(row) : undefined),
            write: async (value) => {
              await transaction.update(table).set(toCompleted(value)).where(receipt(scope, id));
            },
          });
        });
      },
    };
  }

  const read = async (scope: string, id: string): Promise<ReceiptRow | undefined> =>
    (await db.select().from(table).where(receipt(scope, id)).limit(1))[0];

  const claim = async (scope: string, id: string) => {
    const claimedAt = Date.now();
    const inserted = await db
      .insert(table)
      .values({ claimedAt, id, scope, status: 'pending' })
      .onConflictDoNothing()
      .returning({ id: table.id });
    if (inserted.length) {
      return claimedAt;
    }
    // A claim older than the timeout belongs to a request that stopped.
    const taken = await db
      .update(table)
      .set({ claimedAt })
      .where(
        and(
          receipt(scope, id),
          eq(table.status, 'pending'),
          lt(table.claimedAt, claimedAt - claimTimeout),
        ),
      )
      .returning({ id: table.id });
    return taken.length ? claimedAt : undefined;
  };

  const claimed = (scope: string, id: string, claimedAt: number) =>
    and(receipt(scope, id), eq(table.status, 'pending'), eq(table.claimedAt, claimedAt));

  return {
    async transaction(context, scope, id, run) {
      const replay = (row: ReceiptRow) =>
        run({
          context: context as TransactionContext,
          read: async () => toReceipt(row),
          write: async () => {
            throw new Error('void-fate: A completed mutation receipt was written again.');
          },
        });

      const existing = await read(scope, id);
      if (existing?.status === 'done') {
        return replay(existing);
      }
      const claimedAt = await claim(scope, id);
      if (claimedAt === undefined) {
        const row = await read(scope, id);
        if (row?.status === 'done') {
          return replay(row);
        }
        // The client retries this error after a delay.
        throw new FateRequestError('INTERNAL_ERROR', 'This mutation is still being applied.');
      }
      prune();
      try {
        return await run({
          context: context as TransactionContext,
          read: async () => undefined,
          write: async (value) => {
            const completed = await db
              .update(table)
              .set(toCompleted(value))
              .where(claimed(scope, id, claimedAt))
              .returning({ id: table.id });
            if (!completed.length) {
              throw new FateRequestError(
                'INTERNAL_ERROR',
                'Another request took over this mutation.',
              );
            }
          },
        });
      } catch (error) {
        // Release the claim so a retry can run the mutation.
        await db
          .delete(table)
          .where(claimed(scope, id, claimedAt))
          .catch(() => {});
        throw error;
      }
    },
  };
}

/** Enforces durable mutation deduplication with receipts in a Void app's database. */
export function createVoidMutationIdempotency<
  Context,
  TransactionContext extends Context = Context,
>({
  allowLegacyIdentities,
  maxAge,
  receiptKeys,
  scope,
  ...options
}: VoidMutationIdempotencyOptions<Context, TransactionContext>): MutationIdempotency<Context> {
  return createMutationIdempotency<Context, TransactionContext>({
    allowLegacyIdentities,
    maxAge,
    receiptKeys,
    scope,
    store: createVoidIdempotencyStore(options),
  });
}

import type { MutationReceipt } from '@nkzw/fate/persistence/server';
import { bigint, index, json, mysqlTable, primaryKey, text, varchar } from 'void/schema-mysql';

/**
 * Durable mutation receipts for MySQL. Re-export it from `db/schema.ts` so
 * `void db generate` creates the table.
 */
export const fateMutationReceipts = mysqlTable(
  'fate_mutation_receipts',
  {
    claimedAt: bigint('claimed_at', { mode: 'number' }).notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }),
    fingerprint: text('fingerprint'),
    // fate limits mutation IDs to 256 characters. Together the key stays within
    // InnoDB's 3072-byte index limit with utf8mb4.
    id: varchar('id', { length: 256 }).notNull(),
    result: json('result').$type<MutationReceipt['result']>(),
    scope: varchar('scope', { length: 512 }).notNull(),
    status: varchar('status', { enum: ['pending', 'done'], length: 16 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.id] }),
    index('fate_mutation_receipts_expiry').on(table.expiresAt),
  ],
);

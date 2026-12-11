import type { MutationReceipt } from '@nkzw/fate/persistence/server';
import {
  bigint,
  index,
  json,
  mysqlTable,
  primaryKey,
  longtext,
  varbinary,
  varchar,
} from 'void/schema-mysql';

/**
 * Durable mutation receipts for MySQL. Re-export it from `db/schema.ts` so
 * `void db generate` creates the table.
 */
export const fateMutationReceipts = mysqlTable(
  'fate_mutation_receipts',
  {
    claimedAt: bigint('claimed_at', { mode: 'number' }).notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }),
    fingerprint: longtext('fingerprint'),
    // Binary keys preserve exact identity under any database collation. Allow
    // four UTF-8 bytes per character within InnoDB's 3072-byte key limit.
    id: varbinary('id', { length: 1024 }).notNull(),
    result: json('result').$type<MutationReceipt['result']>(),
    scope: varbinary('scope', { length: 2048 }).notNull(),
    status: varchar('status', { enum: ['pending', 'done'], length: 16 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.id] }),
    index('fate_mutation_receipts_expiry').on(table.expiresAt),
  ],
);

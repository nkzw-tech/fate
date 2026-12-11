import type { MutationReceipt } from '@nkzw/fate/persistence/server';
import { index, integer, primaryKey, sqliteTable, text } from 'void/schema-d1';

/**
 * Durable mutation receipts for D1. Re-export it from `db/schema.ts` so
 * `void db generate` creates the table.
 */
export const fateMutationReceipts = sqliteTable(
  'fate_mutation_receipts',
  {
    claimedAt: integer('claimed_at').notNull(),
    expiresAt: integer('expires_at'),
    fingerprint: text('fingerprint'),
    id: text('id').notNull(),
    result: text('result', { mode: 'json' }).$type<MutationReceipt['result']>(),
    scope: text('scope').notNull(),
    status: text('status', { enum: ['pending', 'done'] }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.id] }),
    index('fate_mutation_receipts_expiry').on(table.expiresAt),
  ],
);

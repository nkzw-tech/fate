import type { MutationReceipt } from '@nkzw/fate/persistence/server';
import { bigint, index, json, pgTable, primaryKey, text } from 'void/schema-pg';

/**
 * Durable mutation receipts for PostgreSQL. Re-export it from `db/schema.ts` so
 * `void db generate` creates the table.
 */
export const fateMutationReceipts = pgTable(
  'fate_mutation_receipts',
  {
    claimedAt: bigint('claimed_at', { mode: 'number' }).notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }),
    fingerprint: text('fingerprint'),
    id: text('id').notNull(),
    result: json('result').$type<MutationReceipt['result']>(),
    scope: text('scope').notNull(),
    status: text('status', { enum: ['pending', 'done'] }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.id] }),
    index('fate_mutation_receipts_expiry').on(table.expiresAt),
  ],
);

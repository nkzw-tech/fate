import { expect, test } from 'vite-plus/test';
import { fateMutationReceipts } from '../schema-mysql.ts';

test('MySQL receipt identity columns compare opaque keys byte-for-byte under any database collation', () => {
  expect(fateMutationReceipts.scope.getSQLType()).toBe('varbinary(2048)');
  expect(fateMutationReceipts.id.getSQLType()).toBe('varbinary(1024)');
});

test('MySQL can store serialized mutation fingerprints larger than 64 KiB', () => {
  expect(fateMutationReceipts.fingerprint.getSQLType()).toBe('longtext');
});

import { graphql } from 'graphql';
import { expect, test, vi } from 'vite-plus/test';
import schema from '../server-graphql/src/graphql/schema.tsx';

vi.mock('graphql', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('graphql');
});
vi.mock('../server-graphql/src/lib/auth.tsx', () => ({ auth: {} }));
vi.mock('../server-graphql/src/prisma/prisma.tsx', () => ({ default: {} }));

const user = { email: 'ada@example.org', id: '1' };
const prisma = { user: { findMany: async () => [user], findUnique: async () => user } };

test.each([
  ['fateLiveNode', 'id: "User-1"', 'data', 'update'],
  ['fateLiveConnection', 'procedure: "users"', 'node', 'appendNode'],
])('%s projects published rows for each subscriber', async (field, args, key, type) => {
  const read = (id: string) =>
    graphql({
      contextValue: { prisma, sessionUser: { id } },
      rootValue: { id: user.id, [key]: { ...user, email: 'publisher' }, type },
      schema,
      source: `subscription { ${field}(${args}, type: "User", select: ["id", "email"]) { ${key} } }`,
    });
  const owner = await read('1');
  expect(owner.errors).toBeUndefined();
  expect(owner.data?.[field]).toMatchObject({ [key]: user });
  const guest = await read('2');
  expect(guest.errors).toBeUndefined();
  expect(guest.data?.[field]).toEqual({ [key]: { email: null, id: '1' } });
});

test('a connection notification without an ID asks the subscriber to reload', async () => {
  const result = await graphql({
    contextValue: { prisma, sessionUser: null },
    rootValue: { node: user, type: 'appendNode' },
    schema,
    source:
      'subscription { fateLiveConnection(procedure: "users", type: "User", select: ["id"]) { type node } }',
  });
  expect(result.errors).toBeUndefined();
  expect(result.data?.fateLiveConnection).toEqual({ node: null, type: 'invalidate' });
});

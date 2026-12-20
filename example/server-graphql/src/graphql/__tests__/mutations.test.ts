import { graphql } from 'graphql';
import { expect, test, vi } from 'vite-plus/test';
import schema from '../schema.tsx';

vi.mock('graphql', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('graphql');
});
vi.mock('../../lib/auth.tsx', () => ({ auth: {} }));
vi.mock('../../prisma/prisma.tsx', () => ({ default: {} }));

test.each([
  ['PostAdd', { content: 'Text', title: 'x'.repeat(201) }],
  ['PostAdd', { content: 'x'.repeat(50_001), title: 'Title' }],
  ['CommentAdd', { content: 'x'.repeat(5001), postId: 'p' }],
  ['CommentAdd', { content: '', postId: 'p' }],
  ['UserUpdate', { name: 'x'.repeat(51) }],
])('rejects invalid %s input before accessing storage', async (type, input) => {
  const field = type[0].toLowerCase() + type.slice(1);
  const { errors } = await graphql({
    contextValue: { sessionUser: { id: 'user' } },
    schema,
    source: `mutation($input: ${type}Input!) { ${field}(input: $input) { id } }`,
    variableValues: { input },
  });
  expect(errors?.[0]?.extensions.code).toBe('BAD_USER_INPUT');
});

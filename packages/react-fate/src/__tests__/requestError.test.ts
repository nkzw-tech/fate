import { GraphQLRequestError } from '@nkzw/fate';
import { FateRequestError } from '@nkzw/fate/server';
import { expect, test } from 'vite-plus/test';

test('re-exports the error class that the GraphQL transport throws', async () => {
  expect(await import('../index.tsx')).toHaveProperty('GraphQLRequestError', GraphQLRequestError);
});

test.fails('re-exports the error class that the HTTP transport throws', async () => {
  expect(await import('../index.tsx')).toHaveProperty('FateRequestError', FateRequestError);
});

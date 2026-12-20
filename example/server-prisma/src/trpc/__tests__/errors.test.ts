import { TRPCError } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { expect, test } from 'vite-plus/test';
import { procedure, router } from '../init.ts';

test('only returns public procedure errors to the client', async () => {
  const routes = router({
    failed: procedure.query(() => {
      throw new Error('Database unavailable.');
    }),
    missing: procedure.query(() => {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Post not found.' });
    }),
  });

  const request = async (path: string) => {
    const response = await fetchRequestHandler({
      createContext: () => ({ headers: {}, prisma: {} as never, sessionUser: null }),
      endpoint: '/trpc',
      req: new Request(`http://localhost/trpc/${path}`),
      router: routes,
    });
    const result = await response.json();
    expect(result).not.toHaveProperty('error.data.stack');
    return result;
  };
  expect(await request('failed')).toHaveProperty('error.message', 'Internal server error.');
  expect(await request('missing')).toHaveProperty('error.message', 'Post not found.');
});

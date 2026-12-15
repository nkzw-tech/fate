import { expectTypeOf, test } from 'vite-plus/test';
import { dataView } from '../../server.ts';
import { createFateServer, type InferFateAPI } from '../http.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';

type Context = { viewer: { id: string } };

test('server resolvers infer the context without losing their result types', () => {
  const sources = createPrismaSourceAdapter({ views: [] });
  const server = createFateServer({
    context: async ({ request }) => ({ viewer: { id: request.url } }),
    lists: {
      viewers: {
        resolve: ({ ctx }) => {
          expectTypeOf(ctx).toEqualTypeOf<Context>();
          return {
            items: [{ cursor: '1', node: ctx.viewer }],
            pagination: { hasNext: false, hasPrevious: false },
          };
        },
      },
    },
    mutations: {
      update: {
        resolve: ({ ctx }) => {
          expectTypeOf(ctx).toEqualTypeOf<Context>();
          return ctx.viewer;
        },
        type: 'User',
      },
    },
    queries: {
      viewer: {
        resolve: ({ ctx }) => {
          expectTypeOf(ctx).toEqualTypeOf<Context>();
          return ctx.viewer;
        },
        type: 'User',
      },
    },
    roots: {},
    sources,
  });
  type API = InferFateAPI<typeof server>;
  expectTypeOf<API['lists']['viewers']['output']['items'][number]['node']>().toEqualTypeOf<
    Context['viewer']
  >();
  expectTypeOf<API['queries']['viewer']['output']>().toEqualTypeOf<Context['viewer']>();
  expectTypeOf<API['mutations']['update']['output']>().toEqualTypeOf<Context['viewer']>();
});

test('the adapter alone cannot supply the server context', () => {
  createFateServer({
    queries: {
      viewer: {
        resolve: ({ ctx }) => {
          expectTypeOf(ctx).toBeUnknown();
          return null;
        },
      },
    },
    roots: {},
    sources: createPrismaSourceAdapter<Context>({ views: [] }),
  });
});

test('the request context and custom operation metadata preserve the API', () => {
  const view = dataView<Context['viewer']>('User')({ id: true });
  const server = createFateServer({
    context: async ({ request }) => ({ viewer: { id: request.url } }),
    mutations: {
      rename: {
        resolve: ({ input }: { input: { name: string } }) => input.name,
        type: 'User',
        view,
      },
    },
    queries: {
      byName: { resolve: ({ input }: { input: { args?: { name: string } } }) => input.args?.name },
      viewer: {
        resolve: ({ ctx }) => {
          expectTypeOf(ctx).toEqualTypeOf<Context>();
          return ctx.viewer;
        },
        view,
      },
    },
    roots: {},
    sources: createPrismaSourceAdapter<Context>({ views: [view] }),
  });
  type API = InferFateAPI<typeof server>;
  expectTypeOf<API['queries']['viewer']['output']>().toEqualTypeOf<Context['viewer']>();
  expectTypeOf<API['queries']['byName']['input']['args']>().toEqualTypeOf<
    { name: string } | undefined
  >();
  expectTypeOf<API['mutations']['rename']['input']>().toEqualTypeOf<{ name: string }>();
});

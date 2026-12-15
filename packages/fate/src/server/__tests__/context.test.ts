import { expect, expectTypeOf, test } from 'vite-plus/test';
import { createFateServerTypes, createResolver, dataView, list } from '../../server.ts';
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

test('a bound server requires the same context used by its data views', async () => {
  type Row = { id: string };
  const { createFateServer, dataView, memo, resolver } = createFateServerTypes<Context>();
  const user = dataView<Row>('User')({
    id: true,
    label: resolver<Row, string>({
      authorize: (row, ctx) => row.id === ctx.viewer.id,
      resolve: (_row, ctx) => ctx.viewer.id,
      select: ({ context }) => ({ id: Boolean(context.viewer) }),
    }),
    mine: memo({
      resolve: (_row: Row, { id }, ctx) => id === ctx.viewer.id,
      select: { id: true },
    }),
  });
  const sources = createPrismaSourceAdapter({ views: [user] });
  const config = { roots: { users: list(user) }, sources };
  type Options = Parameters<typeof createFateServer>[0];
  expectTypeOf<Options>().toExtend<{
    context: (...args: Array<never>) => Context | Promise<Context>;
  }>();
  const other = createFateServerTypes<{ account: string }>();
  type OtherOptions = Parameters<typeof other.createFateServer>[0];
  expectTypeOf(config.roots).not.toExtend<OtherOptions['roots']>();
  const ctx = { viewer: { id: '1' } };
  const server = createFateServer({ ...config, context: () => ctx });
  expect(server.manifest.types).toEqual({ User: true });
  const select = ['label', 'mine'];
  const plan = createResolver({ ctx, select, view: user });
  expect(await plan.resolve({ id: '1' })).toEqual({ id: '1', label: '1', mine: true });
  expect(await plan.resolve({ id: '2' })).toEqual({ id: '2', label: null, mine: false });
  expect(() => createResolver({ select, view: user })).toThrow(/context/);
  await expect(
    createResolver({ select: ['mine'], view: user }).resolve({ id: '1' }),
  ).rejects.toThrow(/context/);
});

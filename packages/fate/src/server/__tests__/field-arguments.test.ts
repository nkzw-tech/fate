import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { z } from 'zod';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { createFateServerTypes } from '../context.ts';
import { createResolver, dataView, field, list, memo, resolver } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer, type FateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { openLiveStream } from './fixtures/live.ts';

type Product = { id: string; price: number };
const rows = [
  { id: 'a', price: 5 },
  { id: 'b', price: 8 },
];
const byId = { ids: ['a', 'b'], kind: 'byId', select: ['total'], type: 'Product' };
async function read(server: FateServer<unknown>, ...operations: Array<object>) {
  const response = await server.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({
        operations: operations.map((op, i) => ({ id: String(i), ...op })),
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  return ((await response.json()) as { results: Array<unknown> }).results;
}

function setup() {
  const parse = vi.fn(async (value: unknown) => {
    const { units } = z.object({ units: z.string() }).parse(value);
    return { units: Number(units) };
  });
  const seen: Array<unknown> = [];
  const view = dataView<Product>('Product')({
    id: true,
    summary: memo({
      args: z.strictObject({ unit: z.string().default('USD') }),
      resolve: (_row: Product, { total }, _ctx, args) => total + ' ' + args.unit,
      select: { total: true },
    }),
    total: resolver({
      args: { parse },
      authorize: {
        check: (_row, _ctx, args) => {
          expectTypeOf(args).toEqualTypeOf<{ units: number }>();
          seen.push(args);
          return args.units > 0;
        },
      },
      resolve: (row: Product, _ctx, args) => {
        expectTypeOf(args).toEqualTypeOf<{ units: number }>();
        seen.push(args);
        return row.price * args.units;
      },
      select: ({ args }) => {
        expectTypeOf(args).toEqualTypeOf<{ units: number }>();
        seen.push(args);
        return { price: true };
      },
    }),
  });
  const source = { id: 'id', view };
  const byIds = vi.fn(async () => rows);
  const sources = {
    getSource: singleSource(source),
    registry: createSourceRegistry([[source, { byIds }]]),
  };
  const live = createLiveEventBus();
  const write = vi.fn();
  const server = createFateServer({
    live,
    mutations: {
      buy: {
        resolve: ({ select, selectionArgs }) => {
          write();
          return createResolver({ select, selectionArgs, view }).resolve(rows[0]);
        },
        type: 'Product',
      },
    },
    roots: { products: list(view) },
    sources,
  });
  return { byIds, live, parse, seen, server, sources, view, write };
}

test('async dependencies validate once per selection and share output across planning and rows', async () => {
  const { parse, seen, server } = setup();
  expect(
    await read(server, {
      ...byId,
      select: ['summary', 'total', 'total'],
      selectionArgs: { total: { units: '2' } },
    }),
  ).toMatchObject([
    {
      data: [
        { summary: '10 USD', total: 10 },
        { summary: '16 USD', total: 16 },
      ],
      ok: true,
    },
  ]);
  expect(parse).toHaveBeenCalledOnce();
  expect(seen).toHaveLength(5);
  for (const args of seen) {
    expect(args).toBe(seen[0]);
  }
});

test('missing implicit arguments and invalid mutation results fail before any source read or write', async () => {
  const { byIds, seen, server, write } = setup();
  const buy = { input: {}, kind: 'mutation', name: 'buy', select: ['summary'] };
  expect(await read(server, { ...byId, select: ['summary'] }, buy)).toMatchObject([
    { error: { code: 'VALIDATION_ERROR' } },
    { error: { code: 'VALIDATION_ERROR' } },
  ]);
  expect(byIds).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(seen).toEqual([]);
  expect(await read(server, { ...buy, selectionArgs: { total: { units: '3' } } })).toMatchObject([
    { data: { summary: '15 USD' }, ok: true },
  ]);
  expect(write).toHaveBeenCalledOnce();
});

test('a live selection validates at subscribe and reuses its parsed arguments for each refresh', async () => {
  const { live, parse, server } = setup();
  const { control, reader } = await openLiveStream(server);
  try {
    const subscribe = {
      entityId: 'a',
      id: 's',
      kind: 'subscribe',
      select: ['total'],
      type: 'Product',
    };
    expect(await (await control([subscribe])).json()).toMatchObject({
      results: [{ error: { code: 'VALIDATION_ERROR' } }],
    });
    parse.mockClear();
    expect(
      await (await control([{ ...subscribe, selectionArgs: { total: { units: '2' } } }])).json(),
    ).toMatchObject({ results: [{ ok: true }] });
    for (const _ of [1, 2]) {
      live.update('Product', 'a');
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('"total":10');
    }
    expect(parse).toHaveBeenCalledOnce();
  } finally {
    await reader.cancel();
  }
});

test('bound helpers validate nested selections in standalone plans and isolate root arguments', async () => {
  const server = createFateServerTypes<{ viewer: string }>();
  const product = server.dataView<Product>('Product')({
    id: true,
    price: true,
    value: server.memo({
      args: z.strictObject({ units: z.string().transform(Number) }),
      authorize: { check: (_, ctx, args) => ctx.viewer === 'ada' && args.units > 0 },
      resolve: (_: Product, { price }, _ctx, args) => {
        expectTypeOf(args).toEqualTypeOf<{ units: number }>();
        return price * args.units;
      },
      select: { price: true },
    }),
  });
  const view = dataView<{ id: string; product: Product }>('Cart')({ id: true, product });
  const config = { args: { units: '7' }, ctx: { viewer: 'ada' }, select: ['product.value'], view };
  expect(() => createResolver(config)).toThrow('Validation failed.');
  const { resolve } = createResolver({
    ...config,
    selectionArgs: { 'product.value': { units: '2' } },
  });
  expect(await resolve({ id: '1', product: rows[0] })).toMatchObject({ product: { value: 10 } });
});

test('mixed-list aliases use distinct parsed arguments even when they share a field', async () => {
  const { parse, sources, view } = setup();
  const feed = list(
    { Product: view },
    { query: async () => [{ __typename: 'Product', cursor: '1', id: 'a' }], typeName: 'Feed' },
  );
  const server = createFateServer({ roots: { feed }, sources });
  const left = 'one:total:Product';
  const right = 'two:total:Product';
  expect(
    await read(server, {
      kind: 'list',
      name: 'feed',
      select: [left, right],
      selectionArgs: { [left]: { units: '1' }, [right]: { units: '2' } },
    }),
  ).toMatchObject([{ data: { items: [{ node: { [left]: 5, [right]: 10 } }] }, ok: true }]);
  expect(parse).toHaveBeenCalledTimes(2);
  for (const select of [
    ['summary', left, 'total'],
    [left, 'summary'],
    ['total', left, 'summary'],
  ]) {
    expect(
      await read(server, {
        kind: 'list',
        name: 'feed',
        select,
        selectionArgs: { [left]: { units: '2' }, total: { units: '3' } },
      }),
    ).toMatchObject([{ data: { items: [{ node: { [left]: 10, summary: '15 USD' } }] }, ok: true }]);
  }
});

test('typed custom reads prepare registered result views without exposing a byId endpoint', async () => {
  const { parse, sources, view } = setup();
  const server = createFateServer({
    queries: {
      lookup: {
        args: z.object({ units: z.string().transform(Number) }),
        resolve: ({ input }) => {
          expect(input.args.units).toBe(8);
          return createResolver({ ...input, view }).resolve(rows[0]);
        },
        type: 'Product',
      },
    },
    roots: {},
    sources,
  });
  const query = { args: { units: '8' }, kind: 'query', name: 'lookup', select: ['total'] };
  expect(
    await read(server, byId, query, { ...query, selectionArgs: { total: { units: '2' } } }),
  ).toMatchObject([
    { error: { code: 'NOT_FOUND' } },
    { error: { code: 'VALIDATION_ERROR' } },
    { data: { total: 10 }, ok: true },
  ]);
  expect(parse).toHaveBeenCalledTimes(2);
});

test('a byId view does not shadow a different custom result view of the same type', async () => {
  const { parse, sources, view } = setup();
  const summary = dataView<Product>('Product')({ id: true });
  const server = createFateServer({
    queries: {
      lookup: {
        resolve: ({ input }) => createResolver({ ...input, view }).resolve(rows[0]),
        type: 'Product',
      },
    },
    roots: { products: list(summary) },
    sources: { getSource: singleSource({ id: 'id', view: summary }), registry: sources.registry },
  });
  expect(
    await read(server, {
      kind: 'query',
      name: 'lookup',
      select: ['total'],
      selectionArgs: { total: { units: '2' } },
    }),
  ).toMatchObject([{ data: { total: 10 }, ok: true }]);
  expect(parse).toHaveBeenCalledOnce();
});

test('named roots prepare async fields from getters even without a source executor', async () => {
  const helpers = createFateServerTypes<{ currency: string }>();
  const schema = z.object({ units: z.string().transform(async (units) => Number(units)) });
  const validate = vi.spyOn(schema['~standard'], 'validate');
  const view = helpers.dataView<Product>('Product')({
    get amount() {
      return helpers.resolver({
        args: { '~standard': schema['~standard'] },
        resolve: (row: Product, ctx, args) => {
          expectTypeOf(args).toEqualTypeOf<{ units: number }>();
          return row.price * args.units + ' ' + ctx.currency;
        },
        select: ({ args }) => ({ price: args.units > 0 }),
      });
    },
    id: true,
  });
  const write = vi.fn();
  const server = createFateServer({
    context: () => ({ currency: 'USD' }),
    mutations: {
      buy: {
        resolve: ({ ctx, select, selectionArgs }) => {
          write();
          return createResolver({ ctx, select, selectionArgs, view }).resolve(rows[0]);
        },
        type: 'Product',
      },
    },
    queries: { lookup: { resolve: () => rows[0] } },
    roots: { lookup: view },
    sources: { getSource: singleSource({ id: 'id', view }), registry: new Map() },
  });
  const op = { input: {}, kind: 'mutation', name: 'buy', select: ['amount'] };
  expect(
    await read(server, op, { ...op, selectionArgs: { amount: { units: '2' } } }),
  ).toMatchObject([
    { error: { code: 'VALIDATION_ERROR' } },
    { data: { amount: '10 USD' }, ok: true },
  ]);
  expect(write).toHaveBeenCalledOnce();
  expect(validate).toHaveBeenCalledTimes(2);
});

test('mixed lists keep schema defaults and missing arguments local to each member', async () => {
  const { view } = setup();
  const detail = dataView<{ label: string }>('Detail')({ label: true });
  const other = dataView<{ id: string; total: { label: string } }>('Other')({
    id: true,
    summary: resolver({
      resolve: (_row, _ctx, args) => (args === undefined ? 'absent' : 'provided'),
    }),
    total: detail,
  });
  const product = { id: 'id', view };
  const item = { id: 'id', view: other };
  const sources = {
    getSource: (member: { typeName: string }) => (member.typeName === 'Other' ? item : product),
    registry: createSourceRegistry([
      [product, { byIds: async () => [rows[0]] }],
      [item, { byIds: async () => [{ id: 'b', total: { label: 'ok' } }] }],
    ]),
  };
  const feed = list(
    { Other: other, Product: view },
    {
      query: async () => [
        { __typename: 'Product', cursor: '1', id: 'a' },
        { __typename: 'Other', cursor: '2', id: 'b' },
      ],
      typeName: 'Feed',
    },
  );
  const server = createFateServer({ roots: { feed }, sources });
  const op = { kind: 'list', name: 'feed' };
  expect(
    await read(
      server,
      { ...op, select: ['summary'], selectionArgs: { total: { units: '2' } } },
      { ...op, select: ['total.label'] },
      { ...op, select: ['total.label', 'total'] },
    ),
  ).toMatchObject([
    {
      data: { items: [{ node: { summary: '10 USD' } }, { node: { summary: 'absent' } }] },
      ok: true,
    },
    { data: { items: [{ node: {} }, { node: { total: { label: 'ok' } } }] }, ok: true },
    { error: { code: 'VALIDATION_ERROR' } },
  ]);
});

test('aliases with the same raw arguments respect different dynamic column selections', async () => {
  const locales: Array<'en' | 'ja'> = ['en', 'ja', 'en'];
  const view = dataView<{ en: string; id: string; ja: string }>('Label')({
    id: true,
    text: resolver({
      args: { parse: () => ({ locale: locales.shift()! }) },
      resolve: (row, _ctx, args) => row[args.locale],
      select: ({ args }) => ({ [args.locale]: true }),
    }),
  });
  const source = { id: 'id', view };
  const calls = vi.fn();
  const server = createFateServer({
    roots: {
      feed: list(
        { Label: view },
        {
          query: async () => [{ __typename: 'Label' as const, cursor: '1', id: 'a' }],
          typeName: 'Feed',
        },
      ),
    },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([
        [
          source,
          {
            batchByIds: true,
            byIds: async ({ plan }) => {
              calls();
              return [
                {
                  id: 'a',
                  ...(plan.root.selectedFields.has('en') && { en: 'Hello' }),
                  ...(plan.root.selectedFields.has('ja') && { ja: 'こんにちは' }),
                },
              ];
            },
          },
        ],
      ]),
    },
  });
  expect(
    await read(server, { kind: 'list', name: 'feed', select: ['a:text', 'b:text', 'c:text'] }),
  ).toMatchObject([
    {
      data: { items: [{ node: { 'a:text': 'Hello', 'b:text': 'こんにちは', 'c:text': 'Hello' } }] },
      ok: true,
    },
  ]);
  expect(calls).toHaveBeenCalledTimes(2);
});
test.each([false, true])(
  'validates a memo input at its computed prefix before writing (async: %s)',
  async (asyncSchema) => {
    const parse = vi.fn((value: unknown) => {
      const parsed = z.object({ name: z.string() }).parse(value);
      return asyncSchema ? Promise.resolve(parsed) : parsed;
    });
    const view = dataView<{ id: string; profile: { name: string } }>('User')({
      id: true,
      label: memo({ resolve: (_, { name }) => name, select: { name: field('profile.name') } }),
      profile: resolver({ args: { parse }, resolve: (_, _ctx, args) => args }),
    });
    const write = vi.fn();
    const server = createFateServer({
      mutations: {
        save: {
          resolve: ({ select, selectionArgs }) => {
            write();
            return createResolver({ select, selectionArgs, view }).resolve({
              id: 'u',
              profile: { name: 'stored' },
            });
          },
          type: 'User',
        },
      },
      roots: { users: list(view) },
      sources: { getSource: singleSource({ id: 'id', view }), registry: new Map() },
    });
    const op = { kind: 'mutation', name: 'save', select: ['label'] };
    expect(await read(server, op)).toMatchObject([{ error: { code: 'VALIDATION_ERROR' } }]);
    expect(write).not.toHaveBeenCalled();
    expect(
      await read(server, { ...op, selectionArgs: { profile: { name: 'Ada' } } }),
    ).toMatchObject([{ data: { label: 'Ada' } }]);
    expect(write).toHaveBeenCalledOnce();
    expect(parse).toHaveBeenCalledTimes(2);
  },
);

import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { z } from 'zod';
import { liveConnectionTopic } from '../../liveTopics.ts';
import { createFateServerTypes } from '../context.ts';
import { createFateServer, type FateServer, type InferFateAPI } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';
import { openLiveStream } from './fixtures/live.ts';

const sources = createPrismaSourceAdapter({ views: [] });
const empty = { items: [], pagination: { hasNext: false, hasPrevious: false } };
const request = async (server: FateServer<unknown>, ...operations: Array<object>) => {
  const response = await server.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({
        operations: operations.map((operation, i) => ({
          id: String(i),
          select: ['id'],
          ...operation,
        })),
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  return ((await response.json()) as { results: Array<unknown> }).results;
};

test('read schemas parse once per operation, preserving field arguments and unconfigured reads', async () => {
  const resolve = vi.fn(() => 'ok');
  const transform = vi.fn((name: string) => name.trim());
  const server = createFateServer({
    queries: {
      lookup: { args: z.strictObject({ name: z.string().transform(transform) }), resolve },
      plain: { resolve: ({ input }) => input.args ?? null },
    },
    roots: {},
    sources,
  });
  const query = { kind: 'query', name: 'lookup' };
  const selectionArgs = { label: { name: ' untouched ' } };
  expect(
    await request(
      server,
      query,
      { ...query, args: { name: 3 } },
      { ...query, args: { name: ' Ada ' }, selectionArgs },
      { kind: 'query', name: 'plain' },
    ),
  ).toMatchObject([
    { error: { code: 'VALIDATION_ERROR' }, ok: false },
    { error: { code: 'VALIDATION_ERROR' }, ok: false },
    { data: 'ok', ok: true },
    { data: null, ok: true },
  ]);
  expect(transform).toHaveBeenCalledOnce();
  expect(resolve).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      input: expect.objectContaining({ args: { name: 'Ada' }, selectionArgs }),
    }),
  );
});

test('list schemas receive only filters and preserve bounded pages, cursors and defaults', async () => {
  const resolve = vi.fn(() => empty);
  const server = createFateServer({
    lists: {
      search: {
        args: z.strictObject({ term: z.string().trim().nullable().default('all') }),
        defaultSize: 2,
        resolve,
      },
    },
    maxPageSize: 5,
    roots: {},
    sources,
  });
  const list = { kind: 'list', name: 'search' };
  expect(
    await request(
      server,
      list,
      { ...list, args: { after: 'a', first: 20, term: ' one ' } },
      { ...list, args: { before: 'b', last: 10, term: null } },
      { ...list, args: { extra: true } },
      { ...list, args: { first: -1 } },
      { ...list, args: { cursor: 1 } },
    ),
  ).toMatchObject([
    { ok: true },
    { ok: true },
    { ok: true },
    { error: { code: 'VALIDATION_ERROR' } },
    { error: { code: 'BAD_REQUEST' } },
    { error: { code: 'BAD_REQUEST' } },
  ]);
  expect(resolve).toHaveBeenCalledTimes(3);
  for (const args of [
    { first: 2, term: 'all' },
    { after: 'a', first: 5, term: 'one' },
    { before: 'b', last: 5, term: null },
  ]) {
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ args }) }),
    );
  }
});

test('supports async Standard Schema and parse-only validators without a library dependency', async () => {
  const resolve = vi.fn(({ input }: { input: { args?: unknown } }) => input.args);
  const server = createFateServer({
    queries: {
      invalid: {
        args: { '~standard': { validate: async () => ({ issues: [{ message: 'invalid' }] }) } },
        resolve,
      },
      parsed: { args: { parse: async () => ({ term: 'parsed' }) }, resolve },
      standard: {
        args: { '~standard': { validate: async () => ({ value: { term: 'standard' } }) } },
        resolve,
      },
    },
    roots: {},
    sources,
  });
  expect(
    await request(
      server,
      ...['invalid', 'parsed', 'standard'].map((name) => ({ kind: 'query', name })),
    ),
  ).toMatchObject([
    { error: { code: 'VALIDATION_ERROR' } },
    { data: { term: 'parsed' } },
    { data: { term: 'standard' } },
  ]);
  expect(resolve).toHaveBeenCalledTimes(2);
});

test('invalid schema results never reach the resolver or override pagination', async () => {
  const resolve = vi.fn(() => empty);
  const server = createFateServer({
    lists: {
      bad: { args: { parse: () => new Date() }, resolve },
      override: { args: { parse: () => ({ first: 100 }) }, resolve },
    },
    maxPageSize: 2,
    roots: {},
    sources,
  });
  expect(
    await request(server, { kind: 'list', name: 'bad' }, { kind: 'list', name: 'override' }),
  ).toMatchObject([{ error: { code: 'INTERNAL_ERROR' } }, { error: { code: 'INTERNAL_ERROR' } }]);
  expect(resolve).not.toHaveBeenCalled();
});

test('native and connector list subscriptions validate filters before authorization', async () => {
  const authorize = vi.fn(() => true);
  const server = createFateServer({
    lists: {
      search: {
        args: z.strictObject({ term: z.string().trim() }),
        resolve: () => empty,
        type: 'Post',
      },
    },
    live: { authorize, bus: createLiveEventBus() },
    roots: {},
    sources,
  });
  const topic = (term: unknown) =>
    server.authorizeTopic({
      request: new Request('http://local/live'),
      topic: liveConnectionTopic('search', { term }),
    });
  expect(await topic(42)).toBe(false);
  expect(await topic(' ok ')).toBe(false);
  const { control, reader } = await openLiveStream(server);
  try {
    const subscribe = (term: unknown) =>
      control([
        {
          args: { first: 1, term },
          id: '1',
          kind: 'subscribeConnection',
          procedure: 'search',
          select: ['id'],
          type: 'Post',
        },
      ]);
    expect(await (await subscribe(42)).json()).toMatchObject({ results: [{ ok: false }] });
    expect(authorize).not.toHaveBeenCalled();
    expect(await topic('ok')).toBe(true);
    authorize.mockClear();
    expect(await (await subscribe(' ok ')).json()).toMatchObject({ results: [{ ok: true }] });
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: { args: { term: 'ok' }, kind: 'connection', procedure: 'search' },
      }),
    );
  } finally {
    await reader.cancel();
  }
});

test('schema declarations distinguish client inputs from parsed arguments', () => {
  const args = z.object({ id: z.string().transform(Number) });
  const server = createFateServer({
    context: () => ({ viewer: 'ada' }),
    queries: {
      lookup: {
        args,
        resolve: ({ ctx, input }) => {
          expectTypeOf(ctx.viewer).toEqualTypeOf<string>();
          expectTypeOf(input.args).toEqualTypeOf<{ id: number }>();
          return input.args.id;
        },
      },
    },
    roots: {},
    sources,
  });
  type Query = InferFateAPI<typeof server>['queries']['lookup'];
  expectTypeOf<Query['input']['args']>().toEqualTypeOf<{ id: string } | undefined>();
  expectTypeOf<Query['output']>().toEqualTypeOf<number>();
  const bound = createFateServerTypes<{ viewer: string }>().createFateServer({
    context: () => ({ viewer: 'ada' }),
    lists: {
      search: {
        args,
        resolve: ({ input }) => {
          expectTypeOf(input.args.id).toEqualTypeOf<number>();
          expectTypeOf(input.args.first).toEqualTypeOf<number | undefined>();
          return empty;
        },
      },
    },
    roots: {},
    sources: createPrismaSourceAdapter<{ viewer: string }>({ views: [] }),
  });
  type Filters = NonNullable<InferFateAPI<typeof bound>['lists']['search']['input']['args']>;
  expectTypeOf<Filters['id']>().toEqualTypeOf<string>();
  expectTypeOf<Filters['last']>().toEqualTypeOf<number | undefined>();
});

import { expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import type { FateOperation, FateProtocolResponse } from '../../protocol.ts';
import { dataView, list, resolver } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';
import type { SourceDefinition } from '../source.ts';

type Person = { email: string; id: string; name: string };

const people = new Map<string, Person>(
  [
    { email: 'a@example.com', id: 'a', name: 'Ada' },
    { email: 'b@example.com', id: 'b', name: 'Grace' },
    { email: 'c@example.com', id: 'c', name: 'Linus' },
  ].map((record) => [record.id, record]),
);

const person = dataView<Person>('Person')({ email: true, id: true, name: true });
const source: SourceDefinition<Person> = { id: 'id', view: person };

// Stands in for a database or API that can load many records in one round trip.
const setup = (
  byIds = vi.fn(async ({ ids }: { ids: Array<string> }) =>
    ids.flatMap((id) => people.get(id) ?? []),
  ),
  batchByIds = true,
) => {
  const server = createFateServer({
    mutations: { edit: { resolve: () => people.get('a')!, type: 'Person' } },
    roots: { people: list(person) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([[source, { batchByIds, byIds }]]),
    },
  });

  return { byIds, request: requestFor(server) };
};

const requestFor =
  (server: Pick<ReturnType<typeof createFateServer>, 'handleRequest'>) =>
  async (operations: Array<FateOperation>) => {
    const response = await server.handleRequest(
      new Request('http://localhost/fate', {
        body: JSON.stringify({ operations, version: 4 }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    return ((await response.json()) as FateProtocolResponse).results;
  };

const byId = (id: string, ids: Array<string>, select = ['name']): FateOperation => ({
  id,
  ids,
  kind: 'byId',
  select,
  type: 'Person',
});

// Many components that each read one record (e.g. a list of avatars) reach the
// server as one request with one byId operation per record.
test('merges byId operations for the same type and selection into one byIds call', async () => {
  const { byIds, request } = setup();

  const results = await request([byId('1', ['a']), byId('2', ['b']), byId('3', ['c'])]);

  expect(results).toEqual([
    { data: [{ id: 'a', name: 'Ada' }], id: '1', ok: true },
    { data: [{ id: 'b', name: 'Grace' }], id: '2', ok: true },
    { data: [{ id: 'c', name: 'Linus' }], id: '3', ok: true },
  ]);
  expect(byIds).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ids: ['a', 'b', 'c'] }));
});

test('loads overlapping ids once and returns each operation its own records in its own order', async () => {
  const { byIds, request } = setup();

  const results = await request([byId('1', ['b', 'a']), byId('2', ['b', 'c'])]);

  expect(results).toEqual([
    {
      data: [
        { id: 'b', name: 'Grace' },
        { id: 'a', name: 'Ada' },
      ],
      id: '1',
      ok: true,
    },
    {
      data: [
        { id: 'b', name: 'Grace' },
        { id: 'c', name: 'Linus' },
      ],
      id: '2',
      ok: true,
    },
  ]);
  expect(byIds).toHaveBeenCalledOnce();
  expect(byIds.mock.calls[0][0].ids.toSorted()).toEqual(['a', 'b', 'c']);
});

test('an id the source does not return only empties its own operation', async () => {
  const { byIds, request } = setup();

  const results = await request([byId('1', ['a']), byId('2', ['missing']), byId('3', ['c'])]);

  expect(results).toEqual([
    { data: [{ id: 'a', name: 'Ada' }], id: '1', ok: true },
    { data: [], id: '2', ok: true },
    { data: [{ id: 'c', name: 'Linus' }], id: '3', ok: true },
  ]);
  expect(byIds).toHaveBeenCalledOnce();
});

test('a failed merged call fails every operation it served', async () => {
  const { byIds, request } = setup(
    vi.fn(async () => {
      throw new Error('Database unavailable.');
    }),
  );

  const results = await request([byId('1', ['a']), byId('2', ['b'])]);

  expect(results).toEqual([
    expect.objectContaining({ id: '1', ok: false }),
    expect.objectContaining({ id: '2', ok: false }),
  ]);
  expect(byIds).toHaveBeenCalledOnce();
});

test('does not merge byId operations with different selections', async () => {
  const { byIds, request } = setup();

  const results = await request([byId('1', ['a'], ['name']), byId('2', ['b'], ['email'])]);

  expect(results).toEqual([
    { data: [{ id: 'a', name: 'Ada' }], id: '1', ok: true },
    { data: [{ email: 'b@example.com', id: 'b' }], id: '2', ok: true },
  ]);
  expect(byIds).toHaveBeenCalledTimes(2);
  expect(byIds).toHaveBeenCalledWith(expect.objectContaining({ ids: ['a'] }));
  expect(byIds).toHaveBeenCalledWith(expect.objectContaining({ ids: ['b'] }));
});

test('only combines equal arguments in read-only requests', async () => {
  const { byIds, request } = setup();
  const a = { ...byId('1', ['a']), selectionArgs: { name: { locale: 'en' } } };
  const b = { ...byId('2', ['b']), selectionArgs: { name: { locale: 'fr' } } };
  await request([a, b, { ...byId('3', ['c']), selectionArgs: { name: { locale: 'en' } } }]);
  expect(byIds.mock.calls.map(([{ ids }]) => ids)).toEqual([['a', 'c'], ['b']]);
  byIds.mockClear();
  await request([
    a,
    { id: 'edit', kind: 'mutation', name: 'edit', select: ['id'] },
    { ...a, id: '3' },
  ]);
  expect(byIds).toHaveBeenCalledTimes(2);
});

test('custom sources keep independent failures by default', async () => {
  const { request } = setup(
    vi.fn(async ({ ids }: { ids: Array<string> }) => {
      if (ids.includes('b')) {
        throw new Error('Refused');
      }
      return [people.get('a')!];
    }),
    false,
  );
  expect(await request([byId('1', ['a']), byId('2', ['b'])])).toMatchObject([
    { data: [{ id: 'a' }], ok: true },
    { ok: false },
  ]);
});

test('Prisma batches by default and splits unordered rows per operation', async () => {
  const findMany = vi.fn(async () => [people.get('a')!, people.get('b')!]);
  const sources = createPrismaSourceAdapter({
    views: [{ delegate: () => ({ findMany }), view: person }],
  });
  const request = requestFor(createFateServer({ roots: { people: list(person) }, sources }));
  expect(await request([byId('1', ['b', 'a', 'b']), byId('2', ['a'])])).toMatchObject([
    { data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }], ok: true },
    { data: [{ id: 'a' }], ok: true },
  ]);
  expect(findMany).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ where: { id: { in: ['b', 'a'] } } }),
  );
});

test('each operation runs its own field resolvers and reports its own error paths', async () => {
  const resolve = vi.fn(({ id }: Person) => {
    if (id === 'b') {
      throw new Error('Failed');
    }
    return id;
  });
  const view = dataView<Person>('Person')({ id: true, name: resolver({ resolve }) });
  const peopleSource = { id: 'id', view };
  const byIds = vi.fn(async () => [...people.values()]);
  const request = requestFor(
    createFateServer({
      fieldErrors: true,
      roots: { people: list(view) },
      sources: {
        getSource: singleSource(peopleSource),
        registry: createSourceRegistry([[peopleSource, { batchByIds: true, byIds }]]),
      },
    }),
  );
  expect(await request([byId('a', ['a', 'b']), byId('b', ['b']), byId('c', ['c'])])).toMatchObject([
    { fieldErrors: [{ path: [1, 'name'] }], ok: false },
    { fieldErrors: [{ path: [0, 'name'] }], ok: false },
    { data: [{ id: 'c', name: 'c' }], ok: true },
  ]);
  expect(byIds).toHaveBeenCalledOnce();
  expect(resolve).toHaveBeenCalledTimes(4);
});

test('dynamic Prisma relation filters remain local to each source plan', async () => {
  const languages = ['en', 'ja'];
  const localized = dataView<{ id: string; translations: Array<{ title: string }> }>('Article')({
    id: true,
    title: resolver({
      args: { parse: () => ({ locale: languages.shift()! }) },
      resolve: (row) => row.translations[0].title,
      select: ({ args }) => ({
        translations: { select: { title: true }, where: { locale: args.locale } },
      }),
    }),
  });
  const findMany = vi.fn(
    async ({ select }: { select: { translations: { where: { locale: string } } } }) => [
      { id: 'a', translations: [{ title: select.translations.where.locale }] },
    ],
  );
  const sources = createPrismaSourceAdapter({
    views: [{ delegate: () => ({ findMany }), view: localized }],
  });
  const request = requestFor(createFateServer({ roots: { articles: list(localized) }, sources }));
  const op = { ...byId('a', ['a'], ['title']), type: 'Article' };
  expect(await request([op, { ...op, id: 'b' }])).toMatchObject([
    { data: [{ title: 'en' }] },
    { data: [{ title: 'ja' }] },
  ]);
  expect(findMany).toHaveBeenCalledTimes(2);
});

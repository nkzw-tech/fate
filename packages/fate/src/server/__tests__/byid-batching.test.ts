import { expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import type { FateOperation, FateProtocolResponse } from '../../protocol.ts';
import { dataView, list } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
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
) => {
  const server = createFateServer({
    roots: { people: list(person) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([[source, { byIds }]]),
    },
  });

  const request = async (operations: Array<FateOperation>) => {
    const response = await server.handleRequest(
      new Request('http://localhost/fate', {
        body: JSON.stringify({ operations, version: 1 }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    return ((await response.json()) as FateProtocolResponse).results;
  };

  return { byIds, request };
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
test.fails('merges byId operations for the same type and selection into one byIds call', async () => {
  const { byIds, request } = setup();

  const results = await request([byId('1', ['a']), byId('2', ['b']), byId('3', ['c'])]);

  expect(results).toEqual([
    { data: [{ id: 'a', name: 'Ada' }], id: '1', ok: true },
    { data: [{ id: 'b', name: 'Grace' }], id: '2', ok: true },
    { data: [{ id: 'c', name: 'Linus' }], id: '3', ok: true },
  ]);
  expect(byIds).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ids: ['a', 'b', 'c'] }));
});

test.fails('loads overlapping ids once and returns each operation its own records in its own order', async () => {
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

test.fails('an id the source does not return only empties its own operation', async () => {
  const { byIds, request } = setup();

  const results = await request([byId('1', ['a']), byId('2', ['missing']), byId('3', ['c'])]);

  expect(results).toEqual([
    { data: [{ id: 'a', name: 'Ada' }], id: '1', ok: true },
    { data: [], id: '2', ok: true },
    { data: [{ id: 'c', name: 'Linus' }], id: '3', ok: true },
  ]);
  expect(byIds).toHaveBeenCalledOnce();
});

test.fails('a failed merged call fails every operation it served', async () => {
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

// Passes today. Records loaded for one selection can't serve another, so these stay separate.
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

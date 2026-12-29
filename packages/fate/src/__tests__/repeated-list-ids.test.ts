import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import { createPersistence, type PersistenceStorage } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import type { Transport } from '../transport.ts';
import { ConnectionTag, type ConnectionMetadata } from '../types.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Card = { __typename: 'Card'; id: string; name: string };
type Deck = { __typename: 'Deck'; cards: Array<Card>; id: string };
const CardView = view<Card>()({ id: true, name: true });
const connection = {
  items: { cursor: true, node: CardView },
  pagination: { hasNext: true, hasPrevious: true, nextCursor: true, previousCursor: true },
} as const;
const DeckView = view<Deck>()({ cards: connection });
const nested = { deck: { id: 'x', view: DeckView } };
const root = { cards: { list: connection } };
const roots = { cards: clientRoot<Card, 'Card'>('Card'), deck: clientRoot<Deck, 'Deck'>('Deck') };
const mutations = { discard: mutation<Card, { id: string }, { id: string }>('Card') };

const page = (ids: Array<string>, offset = 0, more = false) => ({
  items: ids.map((id, i) => ({ cursor: 'c' + (offset + i), node: { id, name: id + i } })),
  pagination: {
    hasNext: more,
    hasPrevious: false,
    nextCursor: 'c' + (offset + ids.length - 1),
    previousCursor: 'c' + offset,
  },
});

function setup(storage?: PersistenceStorage, online = true) {
  const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(() => () => {});
  const cards = page(['a', 'b', 'a']);
  const fetchList = vi.fn(async (_type: string, _name: string, _args?: unknown) => cards);
  const fetchById = vi.fn(async () => [{ cards, id: 'x' }]);
  const mutate = vi.fn().mockResolvedValue({ id: 'b' });
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence: storage && createPersistence({ key: 'work', online: () => online, storage }),
    roots,
    transport: { fetchById, fetchList, mutate, mutateDurably: mutate, subscribeConnection },
    types: [
      { fields: { cards: { listOf: 'Card' } }, type: 'Deck' },
      { fields: { name: 'scalar' }, type: 'Card' },
    ],
  });
  onTestFinished(() => client.persistence?.dispose());
  const load = async () => {
    const { deck } = await client.request(nested);
    return (await client.readView(DeckView, deck)).data.cards.items.map(({ cursor, node }) => [
      node.id,
      cursor,
    ]);
  };
  return { client, fetchById, fetchList, load, mutate, subscribeConnection };
}

test('a repeated member keeps its first edge and merges later fields through hydration', async () => {
  const first = setup();
  await first.load();
  await first.client.request(root);
  const next = setup();
  next.client.hydrate(first.client.dehydrate());
  const expected = [
    ['a', 'c0'],
    ['b', 'c1'],
  ];
  expect(await next.load()).toEqual(expected);
  const { cards } = await next.client.request(root);
  expect(cards.items.map(({ cursor, node }) => [node.id, cursor])).toEqual(expected);
  expect(next.client.store.read('Card:a')?.name).toBe('a2');
  expect(next.fetchList).not.toHaveBeenCalled();
  expect(next.fetchById).not.toHaveBeenCalled();
});

test('pagination continues at the wire boundary even when the last row repeats', async () => {
  const { client, fetchList } = setup();
  fetchList
    .mockResolvedValueOnce(page(['a', 'b', 'a'], 0, true))
    .mockResolvedValueOnce(page(['c', 'd', 'c'], 3));
  const { cards } = await client.request(root);
  expect(cards.pagination?.nextCursor).toBe('c2');
  await client.loadConnection(
    connection,
    (cards as typeof cards & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag],
    {
      after: cards.pagination?.nextCursor,
      first: 3,
    },
  );
  expect(
    client.getRequestResult(root).cards.items.map(({ cursor, node }) => [node.id, cursor]),
  ).toEqual([
    ['a', 'c0'],
    ['b', 'c1'],
    ['c', 'c3'],
    ['d', 'c4'],
  ]);
});

test('a saved deletion reaches the server and survives restart', async () => {
  const storage = memoryStorage();
  const { client, load, mutate } = setup(storage);
  await load();
  await client.persistence!.flush();
  await client.mutations.discard({ delete: true, input: { id: 'b' } });
  expect(mutate).toHaveBeenCalledOnce();
  await client.persistence!.flush();
  client.persistence!.dispose();
  const next = setup(storage);
  await next.client.persistence!.ready;
  expect(await next.load()).toEqual([['a', 'c0']]);
  expect(next.fetchById).not.toHaveBeenCalled();
});

async function saveLegacyList() {
  const storage = memoryStorage();
  const { client, load } = setup(storage, false);
  await load();
  // Recreate both parts of the list that older clients saved with each edit.
  const [key, list] = client.store.dehydrate().lists[0];
  const refs = client.store.read('Deck:x')!.cards as Array<unknown>;
  client.store.merge('Deck:x', { cards: [...refs, refs[0]] }, ['cards']);
  client.store.setList(key, {
    ...list,
    cursors: ['c0', 'c1', 'c2'],
    ids: [...list.ids, list.ids[0]],
    repeats: undefined,
  });
  await client.persistence!.flush();
  return { client, storage };
}

test('reordering a previously saved list cannot restore repeated or missing members', async () => {
  const { client, storage } = await saveLegacyList();
  client.persistence!.dispose();
  const next = setup(storage);
  await next.load();
  next.client.write(
    'Deck',
    {
      cards: [
        { id: 'b', name: 'b' },
        { id: 'a', name: 'a' },
      ],
      id: 'x',
    },
    new Set(['id', 'cards', 'cards.id', 'cards.name']),
  );
  await next.client.persistence!.flush();
  next.client.persistence!.dispose();
  const reopened = setup(storage);
  expect((await reopened.load()).map(([id]) => id)).toEqual(['b', 'a']);
  expect(reopened.fetchById).not.toHaveBeenCalled();
});

test('a queued deletion with a repeated member from an older client replays once', async () => {
  const { client, storage } = await saveLegacyList();
  const pending = client.mutations.discard({ delete: true, input: { id: 'b' } });
  void pending.catch(() => {});
  await pending.locallyPersisted;
  const id = client.persistence!.getSnapshot().mutations[0].id;
  client.persistence!.dispose();

  const offline = setup(storage, false);
  await offline.client.persistence!.ready;
  expect(await offline.load()).toEqual([['a', 'c0']]);
  expect(offline.client.store.read('Deck:x')?.cards).toHaveLength(1);
  expect(offline.fetchById).not.toHaveBeenCalled();
  offline.client.persistence!.dispose();

  const next = setup(storage);
  await next.client.persistence!.ready;
  await vi.waitFor(() => expect(next.client.persistence!.getSnapshot().mutations).toHaveLength(0));
  expect(next.mutate).toHaveBeenCalledOnce();
  expect(next.mutate.mock.calls[0][3]).toMatchObject({ id });
  expect(await next.load()).toEqual([['a', 'c0']]);
  expect(next.fetchById).not.toHaveBeenCalled();
});

test.each([{ first: 5 }, { after: 'origin', first: 3 }])(
  'a repeated member still covers a cached page for %o',
  async (args) => {
    const first = setup();
    const request = { cards: { args, list: connection } };
    first.fetchList.mockResolvedValue(page(['a', 'b', 'a'], 0, true));
    await first.client.request(request);
    await first.client.request(request);
    expect(first.fetchList).toHaveBeenCalledOnce();
    const next = setup();
    next.client.hydrate(first.client.dehydrate());
    await next.client.request(request);
    expect(next.fetchList).not.toHaveBeenCalled();
  },
);

test('a repeated item in a continuation does not expand a shorter reader into the next page', async () => {
  const { client, fetchList } = setup();
  fetchList
    .mockResolvedValueOnce(page(['a', 'b', 'c', 'd', 'c', 'e']))
    .mockResolvedValueOnce(page(['c', 'd', 'c'], 2, true));
  await client.request({ cards: { args: { first: 6 }, list: connection } });
  const preview = { cards: { args: { first: 2 }, list: connection } };
  const { cards } = await client.request(preview);
  const metadata = (cards as typeof cards & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag];
  await client.loadConnection(connection, metadata, { after: 'c1', first: 3 });
  const expanded = client.getRequestResult(preview).cards;
  expect(expanded.items.map(({ node }) => node.id)).toEqual(['a', 'b', 'c', 'd']);
  expect(expanded.pagination?.hasNext).toBe(true);
  expect(expanded.pagination?.nextCursor).toBe('c4');
});

test('refreshing a shorter page with repeats preserves the other reader', async () => {
  const { client, fetchList } = setup();
  const large = { cards: { args: { first: 4 }, list: connection } };
  const small = { cards: { args: { first: 3 }, list: connection } };
  fetchList
    .mockResolvedValueOnce(page(['a', 'b', 'a', 'c']))
    .mockResolvedValueOnce(page(['a', 'b', 'a'], 0, true));
  await client.request(large);
  const { cards } = await client.request(small, { mode: 'network-only' });
  expect(cards.items.map(({ node }) => node.id)).toEqual(['a', 'b']);
  expect(client.getRequestResult(large).cards.items.map(({ node }) => node.id)).toEqual([
    'a',
    'b',
    'c',
  ]);
  expect(cards.pagination?.nextCursor).toBe('c2');
  fetchList.mockResolvedValueOnce(page(['a', 'b', 'c', 'd']));
  await client.request(large, { mode: 'network-only' });
  expect(client.getRequestResult(small).cards.items.map(({ node }) => node.id)).toEqual([
    'a',
    'b',
    'c',
  ]);
});

test('an ID used as a repeated continuation cursor cannot drop intervening members', async () => {
  const { client, fetchList } = setup();
  const initial = page(['a', 'b', 'a'], 0, true);
  for (const item of initial.items) {
    item.cursor = item.node.id;
  }
  initial.pagination.nextCursor = 'a';
  initial.pagination.previousCursor = 'a';
  fetchList.mockResolvedValueOnce(initial).mockResolvedValueOnce(page(['c', 'd'], 3));
  const { cards } = await client.request(root);
  const metadata = (cards as typeof cards & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag];
  await client.loadConnection(connection, metadata, { after: 'a', first: 3 });
  expect(client.getRequestResult(root).cards.items.map(({ node }) => node.id)).toEqual([
    'a',
    'b',
    'c',
    'd',
  ]);
});

test.each(['first', 'last'] as const)(
  'shared %s readers slice server edges before removing repeats',
  async (direction) => {
    const { client, fetchList } = setup();
    const request = (limit: number) => ({
      cards: { args: { [direction]: limit }, list: connection },
    });
    const backward = direction === 'last';
    const preview = backward ? page(['b', 'a', 'c'], 1) : page(['a', 'b', 'a'], 0, true);
    preview.pagination.hasPrevious = backward;
    fetchList.mockResolvedValueOnce(preview).mockResolvedValueOnce(page(['a', 'b', 'a', 'c']));
    const small = request(3);
    const large = request(4);
    const read = (source: typeof client, query: typeof small) => {
      const { cards } = source.getRequestResult(query);
      return {
        edges: cards.items.map(({ cursor, node }) => [node.id, cursor]),
        pagination: cards.pagination,
      };
    };
    await client.request(small);
    const expected = read(client, small);
    await client.request(large);
    const full = read(client, large);
    expect(read(client, small)).toEqual(expected);
    const restored = setup();
    restored.client.hydrate(client.dehydrate());
    expect(read(restored.client, small)).toEqual(expected);
    expect(read(restored.client, large)).toEqual(full);
    fetchList.mockResolvedValueOnce(preview);
    await client.request(small, { mode: 'network-only' });
    expect(read(client, large)).toEqual(full);
    expect(read(client, small)).toEqual(expected);
  },
);

test('a duplicate at the end of a list still counts towards the server page size', async () => {
  const { client, fetchList } = setup();
  fetchList.mockResolvedValueOnce(page(['a', 'b', 'a', 'b']));
  const small = { cards: { args: { first: 3 }, list: connection } };
  await client.request({ cards: { args: { first: 4 }, list: connection } });
  const { cards } = await client.request(small);
  expect(cards.pagination).toMatchObject({ hasNext: true, nextCursor: 'c2' });
  expect(fetchList).toHaveBeenCalledOnce();
});

test.each([{ ids: ['a', 'b', 'a', 'c'] }, { ids: ['c', 'a', 'b', 'a'] }])(
  'a refresh with only page cursors keeps the correct edges of $ids',
  async ({ ids }) => {
    const { client, fetchList } = setup();
    const large = { cards: { args: { first: 4 }, list: connection } };
    const small = { cards: { args: { first: 3 }, list: connection } };
    for (const result of [page(ids), page(ids.slice(0, 3), 0, true)]) {
      for (const item of result.items) {
        Reflect.deleteProperty(item, 'cursor');
      }
      fetchList.mockResolvedValueOnce(result);
    }
    await client.request(large);
    const { cards } = await client.request(small, { mode: 'network-only' });
    expect(cards.pagination?.nextCursor).toBe('c2');
    const result = client.getRequestResult(large).cards;
    expect(result.items.map(({ node }) => node.id)).toEqual([...new Set(ids)]);
    expect(result.items[1].cursor).toBeUndefined();
    expect(result.pagination).toMatchObject({ hasNext: false, nextCursor: 'c3' });
  },
);

test.each(
  [
    ['a', 'b', 'a', 'c', 'd', 'e'],
    ['a', 'b', 'c', 'd', 'e', 'd'],
    ['a', 'b', 'c', 'a', 'd', 'e'],
  ].map((ids) => ({ ids })),
)('live recovery preserves the full page span for $ids', async ({ ids }) => {
  const { client, fetchList, subscribeConnection } = setup();
  fetchList
    .mockResolvedValueOnce(page(ids.slice(0, 3), 0, true))
    .mockResolvedValueOnce(page(ids.slice(3), 3))
    .mockResolvedValueOnce(page(ids));
  const query = { cards: { args: { first: 3 }, list: connection } };
  const { cards } = await client.request(query);
  const metadata = (cards as typeof cards & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag];
  await client.loadConnection(connection, metadata, { after: 'c2', first: 3 });
  const assertWindow = () => {
    const result = client.getRequestResult(query).cards;
    expect(result.items.map(({ node }) => node.id)).toEqual([...new Set(ids)]);
    expect(result.pagination).toMatchObject({ hasNext: false, nextCursor: 'c5' });
  };
  assertWindow();
  const stop = client.subscribeLiveListView(CardView, metadata);
  onTestFinished(stop);
  await subscribeConnection.mock.calls[0][5].onRecover!(new AbortController().signal);
  expect(fetchList.mock.calls.at(-1)?.[2]).toEqual({ first: 6 });
  assertWindow();
});

test.each([
  { id: 'a', nextCursor: 'c1', remaining: 'b' },
  { id: 'b', nextCursor: 'c2', remaining: 'a' },
])(
  'deleting $id keeps the cursor of the last remaining edge',
  async ({ id, nextCursor, remaining }) => {
    const { client, fetchList } = setup();
    fetchList.mockResolvedValueOnce(page(['a', 'b', 'a'], 0, true));
    await client.request(root);
    client.deleteRecord('Card', id);
    const { cards } = client.getRequestResult(root);
    expect(cards.items.map(({ node }) => node.id)).toEqual([remaining]);
    expect(cards.pagination?.nextCursor).toBe(nextCursor);
  },
);

test.each([
  { args: { last: 3 }, expected: { hasNext: true, nextCursor: 'c2' }, type: 'appendNode' },
  {
    args: { first: 3 },
    expected: { hasPrevious: true, previousCursor: 'c0' },
    type: 'prependNode',
  },
] as const)(
  '$type respects a full page ending in a repeated edge',
  async ({ args, expected, type }) => {
    const { client, fetchList, subscribeConnection } = setup();
    fetchList.mockResolvedValueOnce(page(['a', 'b', 'b']));
    const query = { cards: { args, list: connection } };
    const { cards } = await client.request(query);
    const metadata = (cards as typeof cards & { [ConnectionTag]: ConnectionMetadata })[
      ConnectionTag
    ];
    onTestFinished(client.subscribeLiveListView(CardView, metadata));
    subscribeConnection.mock.calls[0][5].onEvent({
      edge: { node: { __typename: 'Card', id: 'x', name: 'x' } },
      nodeType: 'Card',
      type,
    });
    const result = client.getRequestResult(query).cards;
    expect(result.items.map(({ node }) => node.id)).toEqual(['a', 'b']);
    expect(result.pagination).toMatchObject(expected);
  },
);

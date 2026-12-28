import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { alias } from '../alias.ts';
import { createClient } from '../client.ts';
import { defer, isDeferred } from '../defer.ts';
import { errorBoundary } from '../error-boundary.ts';
import { FieldFailure, partialError } from '../field-errors.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { createConnectionReader, getListPageSize, getListWindow, getNodeView } from '../list.ts';
import { mutation } from '../mutation.ts';
import { FateRequestError } from '../protocol.ts';
import { clientRoot } from '../root.ts';
import type { Transport } from '../transport.ts';
import {
  ConnectionTag,
  type ConnectionMetadata,
  type Pagination,
  type ViewSelection,
} from '../types.ts';
import { view } from '../view.ts';

type Item = { __typename: 'Item'; id: string; name: string };
const ItemView = view<Item>()({ id: true, name: true });
const Selection = {
  items: { cursor: true, node: ItemView },
  pagination: { hasNext: true, nextCursor: true },
} as const;
const page = (ids: Array<string>, hasNext = true) => ({
  items: ids.map((id) => ({ cursor: id, node: { __typename: 'Item', id, name: id } })),
  pagination: { hasNext, hasPrevious: false, nextCursor: ids.at(-1), previousCursor: ids[0] },
});
const request = (first: number) => ({ items: { args: { first }, list: Selection } });
const setup = () => {
  const roots = { items: clientRoot<Item, 'Item'>('Item') };
  const mutations = { add: mutation<Item, { name: string }, Item>('Item') };
  const fetchList = vi.fn();
  const mutate = vi.fn();
  const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(() => () => {});
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: { fetchById: async () => [], fetchList, mutate, subscribeConnection },
    types: [{ fields: { name: 'scalar' }, type: 'Item' }],
  });
  const read = (first: number) => client.getRequestResult(request(first)).items;
  const ids = (first: number) => read(first)?.items.map(({ node }) => node.id);
  return { client, fetchList, ids, mutate, read, request, subscribeConnection };
};

test('list page size works as a map callback and excludes inserted rows', () => {
  const lists = [{ ids: ['1'] }, { ids: ['1', '2', '3'], insertedBeforeIds: ['1'] }];
  expect(lists.map(getListPageSize)).toEqual([1, 2]);
});

test.each(['first', 'last'])('a %s page before a cursor stays anchored to that cursor', (key) => {
  const ids = ['6', '7', '8', '9'];
  const list = { beforeCursor: '10', cursors: ids, ids };
  expect(getListWindow(list, { before: '10', [key]: 2 })?.ids).toEqual(['8', '9']);
  expect(getListWindow(list, { before: '9', [key]: 2 })?.ids).toEqual(['7', '8']);
});

test.each(['first', 'last'])(
  'a %s preview before a cursor keeps its start after loading forward',
  async (key) => {
    const { client, fetchList } = setup();
    fetchList
      .mockResolvedValueOnce(middlePage(['6', '7', '8', '9']))
      .mockResolvedValueOnce(middlePage(['10', '11']));
    const read = (n: number) =>
      client.request({ items: { args: { before: '10', [key]: n }, list: Selection } });
    await read(4);
    const { items } = await read(2);
    const reader = createConnectionReader(client, windowMetadata(items));
    await reader.load(ItemView, 'forward');
    client.deleteRecord('Item', '9');
    expect(reader.getSnapshot()?.ids).toEqual(['Item:8', 'Item:10', 'Item:11']);
  },
);

test('window projections distinguish missing, empty and delimited cursors', () => {
  const list = {
    cursors: ['a:b', 'c', 'a', 'b:c', ''],
    ids: ['1', '2', '3', '4', '5'],
    windows: {
      empty: { size: 1, start: '' },
      first: { end: 'c', size: 2, start: 'a:b' },
      second: { end: 'b:c', size: 2, start: 'a' },
      unbounded: { size: 1 },
    },
  };
  expect(getListWindow(list, undefined, 'first')?.ids).toEqual(['1', '2']);
  expect(getListWindow(list, undefined, 'second')?.ids).toEqual(['3', '4']);
  expect(getListWindow(list, undefined, 'empty')?.ids).toEqual(['5']);
  expect(getListWindow(list, undefined, 'unbounded')?.ids).toEqual(['1']);
});

test.each(['before', 'after'] as const)(
  'a confirmed %s insertion survives a first-page refresh',
  async (position) => {
    const { client, fetchList, ids, mutate, read, request } = setup();
    fetchList.mockResolvedValue(page(['1', '2'], false));
    await client.request(request(2));
    mutate.mockResolvedValue({ __typename: 'Item', id: 'new', name: 'New' });
    await client.mutations.add({
      input: { name: 'New' },
      insert: { into: read(2)!, position },
      view: ItemView,
    });
    const expected = position === 'before' ? ['new', '1', '2'] : ['1', '2', 'new'];
    expect(ids(2)).toEqual(expected);
    await client.request(request(2), { mode: 'network-only' });
    expect(ids(2)).toEqual(expected);
    const restored = setup();
    const snapshot = JSON.stringify(client.dehydrate());
    restored.client.hydrate(JSON.parse(snapshot));
    restored.fetchList.mockResolvedValue(page(['1', '2'], false));
    await restored.client.request(request(2), { mode: 'network-only' });
    expect(restored.ids(2)).toEqual(expected);
    restored.client.deleteRecord('Item', 'new');
    expect(restored.ids(2)).toEqual(['1', '2']);
  },
);

test.each([true, false])(
  'an insertion racing a refresh settles without losing or leaking membership (success: %s)',
  async (success) => {
    const { client, fetchList, ids, mutate, read } = setup();
    fetchList.mockResolvedValue(page(['1', '2'], false));
    await client.request(request(2));
    const response = Promise.withResolvers<Item>();
    mutate.mockReturnValue(response.promise);
    const pending = client.mutations.add({
      input: { name: 'New' },
      insert: { into: read(2)!, position: 'before' },
      optimistic: { id: 'temporary', name: 'New' },
      view: ItemView,
    });
    const settled = pending.catch((error: unknown) => error);
    expect(ids(2)).toEqual(['temporary', '1', '2']);
    await client.request(request(2), { mode: 'network-only' });
    expect(ids(2)).toEqual(['temporary', '1', '2']);
    if (success) {
      response.resolve({ __typename: 'Item', id: 'new', name: 'New' });
    } else {
      response.reject(new Error('Rejected'));
    }
    await settled;
    expect(ids(2)).toEqual(success ? ['new', '1', '2'] : ['1', '2']);
    await client.request(request(2), { mode: 'network-only' });
    expect(ids(2)).toEqual(success ? ['new', '1', '2'] : ['1', '2']);
  },
);

test('a bounded request reuses a larger cached page without exposing its extra items', async () => {
  const { client, fetchList, ids, read, request } = setup();
  fetchList.mockResolvedValue(page(['1', '2', '3', '4'], false));
  await client.request(request(4));
  await client.request(request(2));
  expect(ids(2)).toEqual(['1', '2']);
  expect(read(2)?.pagination).toMatchObject({ hasNext: true, nextCursor: '2' });
  expect(ids(4)).toEqual(['1', '2', '3', '4']);
  expect(fetchList).toHaveBeenCalledTimes(1);
});

test('backward requests expose their own trailing window and previous cursor', async () => {
  const { client, fetchList } = setup();
  fetchList.mockResolvedValue(page(['1', '2', '3', '4'], false));
  await client.request({ items: { args: { last: 4 }, list: Selection } });
  const result = await client.request({ items: { args: { last: 2 }, list: Selection } });
  expect(result.items.items.map(({ node }) => node.id)).toEqual(['3', '4']);
  expect(result.items.pagination).toMatchObject({ hasPrevious: true, previousCursor: '3' });
  expect(fetchList).toHaveBeenCalledTimes(1);
});

test('cursor requests reuse their own cached window and fetch missing continuations', async () => {
  const { client, fetchList, request } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2', '3', '4']));
  await client.request(request(4));
  fetchList.mockResolvedValueOnce(page(['3', '4']));
  const next = { items: { args: { after: '2', first: 2 }, list: Selection } };
  expect((await client.request(next)).items.items.map(({ node }) => node.id)).toEqual(['3', '4']);
  expect((await client.request(next)).items.items.map(({ node }) => node.id)).toEqual(['3', '4']);
  expect(fetchList).toHaveBeenCalledTimes(2);
  fetchList.mockResolvedValueOnce(page(['5', '6']));
  const missing = { items: { args: { after: '4', first: 2 }, list: Selection } };
  expect((await client.request(missing)).items.items.map(({ node }) => node.id)).toEqual([
    '5',
    '6',
  ]);
  expect(fetchList).toHaveBeenCalledTimes(3);
});

const middlePage = (ids: Array<string>) => {
  const result = page(ids);
  result.pagination.hasPrevious = true;
  return result;
};

test.each(['forward', 'backward'] as const)(
  'a capped %s page covers only the size requested at its starting cursor',
  async (direction) => {
    const { client, fetchList } = setup();
    const forward = direction === 'forward';
    const args = (size: number, cursor: string) =>
      forward ? { after: cursor, first: size } : { before: cursor, last: size };
    const origin = (size: number) => ({ items: { args: args(size, 'origin'), list: Selection } });
    const first = middlePage(['3', '4']);
    const next = middlePage(forward ? ['5', '6'] : ['1', '2']);
    fetchList.mockResolvedValueOnce(first).mockResolvedValueOnce(next).mockResolvedValue(first);
    const { items } = await client.request(origin(5));
    await client.request(origin(5));
    expect(fetchList).toHaveBeenCalledOnce();
    await client.loadConnection(ItemView, windowMetadata(items), args(10, forward ? '4' : '3'), {
      direction,
    });
    const loaded = await client.request(origin(5));
    expect(loaded.items.items.map(({ node }) => node.id)).toEqual(
      forward ? ['3', '4', '5', '6'] : ['1', '2', '3', '4'],
    );
    expect(fetchList).toHaveBeenCalledTimes(2);
    await client.request(origin(10));
    await client.request(origin(10));
    expect(fetchList).toHaveBeenCalledTimes(3);
  },
);

const cursorRequest = (backward: boolean, size?: number) => ({
  items: {
    args: backward ? { before: 'origin', last: size } : { after: 'origin', first: size },
    list: Selection,
  },
});

test.each([
  [false, 2],
  [true, 2],
  [false, undefined],
  [true, undefined],
] as const)(
  'a smaller refresh that loses rows invalidates the old page size (backward: %s, size: %s)',
  async (backward, size) => {
    const { client, fetchList } = setup();
    fetchList
      .mockResolvedValueOnce(middlePage(['3', '4', '5', '6', '7', '8']))
      .mockResolvedValueOnce(middlePage(['5', '6']))
      .mockResolvedValueOnce(
        middlePage(backward ? ['1', '2', '3', '4', '5', '6'] : ['5', '6', '7', '8', '9', '10']),
      );
    await client.request(cursorRequest(backward, 6));
    await client.request(cursorRequest(backward, size), { mode: 'network-only' });
    const refreshed = await client.request(cursorRequest(backward, 6));
    expect(refreshed.items.items).toHaveLength(6);
    expect(refreshed.items.pagination).toMatchObject(
      backward ? { nextCursor: '6' } : { previousCursor: '5' },
    );
    expect(fetchList).toHaveBeenCalledTimes(3);
  },
);

const withoutCursors = (ids: Array<string>) => {
  const { items, pagination } = middlePage(ids);
  return { items: items.map(({ node }) => ({ node })), pagination };
};

test.each([false, true])(
  'a capped cursor preview needs a usable page boundary (backward: %s)',
  async (backward) => {
    const { client, fetchList } = setup();
    fetchList
      .mockResolvedValueOnce(withoutCursors(['1', '2', '3', '4']))
      .mockResolvedValueOnce(withoutCursors(backward ? ['3', '4'] : ['1', '2']));
    await client.request(cursorRequest(backward, 8));
    const { items } = await client.request(cursorRequest(backward, 2));
    expect(items.pagination).toMatchObject(
      backward ? { previousCursor: '3' } : { nextCursor: '2' },
    );
    expect(fetchList).toHaveBeenCalledTimes(2);
  },
);

test('a capped mutation result can paginate and recover without refetching its first page', async () => {
  type Owner = { __typename: 'Owner'; id: string; items: Array<Item> };
  const OwnerView = view<Owner>()({
    id: true,
    items: { ...Selection, args: { after: '1', first: 5 } },
  });
  const mutations = { save: mutation<Owner, { id: string }, Owner>('Owner') };
  const roots = {};
  const initial = { id: 'owner', items: page(['2']) };
  const next = { id: 'owner', items: page(['3']) };
  const fetchById = vi
    .fn()
    .mockResolvedValueOnce([next])
    .mockResolvedValueOnce([initial])
    .mockResolvedValue([next]);
  const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(() => () => {});
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: { fetchById, mutate: vi.fn().mockResolvedValue(initial), subscribeConnection },
    types: [{ fields: { items: { listOf: 'Item' } }, type: 'Owner' }, { type: 'Item' }],
  });
  await client.mutations.save({ input: { id: 'owner' }, view: OwnerView });
  const ref = client.ref<Owner>('Owner', 'owner', OwnerView);
  const read = async () => (await client.readView(OwnerView, ref)).data.items;
  const metadata = windowMetadata(await read());
  expect(fetchById).not.toHaveBeenCalled();
  const reader = createConnectionReader(client, metadata);
  await reader.load(ItemView, 'forward');
  const stop = client.subscribeLiveListView(ItemView, metadata);
  try {
    await subscribeConnection.mock.calls[0][5].onRecover!(new AbortController().signal);
    expect((await read()).items.map(({ node }) => node.id)).toEqual(['2', '3']);
    expect(fetchById.mock.calls.map((call) => call[3].items.after)).toEqual(['2', '1', '2']);
  } finally {
    stop();
  }
});

test('loading rows before a capped cursor page keeps its original request covered', async () => {
  const { client, fetchList } = setup();
  const initial = middlePage(['3', '4']);
  fetchList
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(page(['1', '2']))
    .mockResolvedValue(initial);
  const selection = { items: { args: { after: '2', first: 5 }, list: Selection } };
  const { items } = await client.request(selection);
  await createConnectionReader(client, windowMetadata(items)).load(ItemView, 'backward');
  expect((await client.request(selection)).items.items.map(({ node }) => node.id)).toEqual([
    '1',
    '2',
    '3',
    '4',
  ]);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test('nested views keep bounded windows while sharing entity updates', async () => {
  type Owner = { __typename: 'Owner'; id: string; items: Array<Item> };
  const OwnerView = view<Owner>()(({ first }: { first: number }) => ({
    id: true,
    items: { ...Selection, args: { first } },
  }));
  const fetchById = vi
    .fn()
    .mockResolvedValue([{ id: 'owner', items: page(['1', '2', '3', '4'], false) }]);
  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [{ fields: { items: { listOf: 'Item' } }, type: 'Owner' }, { type: 'Item' }],
  });
  const large = OwnerView({ first: 4 });
  const small = OwnerView({ first: 2 });
  await client.readView(large, client.ref('Owner', 'owner', large));
  const ref = client.ref<Owner>('Owner', 'owner', small);
  expect(
    (
      await client.readView<Owner, ViewSelection<typeof small>, typeof small>(small, ref)
    ).data.items.items.map(({ node }) => node.id),
  ).toEqual(['1', '2']);
  client.write('Item', { id: '1', name: 'Updated' }, new Set(['id', 'name']));
  const selected = (
    await client.readView<Owner, ViewSelection<typeof small>, typeof small>(small, ref)
  ).data.items.items[0].node;
  expect(
    (
      await client.readView<Item, ViewSelection<typeof ItemView>, typeof ItemView>(
        ItemView,
        selected,
      )
    ).data.name,
  ).toBe('Updated');
  expect(fetchById).toHaveBeenCalledTimes(1);
});

test.each(['cached preview', 'separate owners', 'shared owner'] as const)(
  'nested requests fetch the larger window with a %s',
  async (scenario) => {
    type Owner = { __typename: 'Owner'; children: Array<Item>; id: string };
    const OwnerView = view<Owner>()(({ first }: { first: number }) => ({
      children: {
        args: { first },
        items: { node: { id: true, name: true } },
        pagination: { hasNext: true, nextCursor: true },
      },
    }));
    const fetchById = vi.fn<Transport['fetchById']>(async (_type, ids, _select, args) => {
      const first = (args?.children as { first: number } | undefined)?.first ?? 0;
      // Exercise a larger response that arrives after the smaller one.
      if (first === 3) {
        await Promise.resolve();
      }
      return ids.map((id) => ({
        children: page(['1', '2', '3'].slice(0, first)),
        id,
      }));
    });
    const client = createClient({
      roots: { owner: clientRoot<Owner, 'Owner'>('Owner') },
      transport: { fetchById },
      types: [{ fields: { children: { listOf: 'Item' } }, type: 'Owner' }, { type: 'Item' }],
    });
    const small = { id: 'owner', view: OwnerView({ first: 1 }) };
    const large = {
      id: scenario === 'separate owners' ? 'other' : 'owner',
      view: OwnerView({ first: 3 }),
    };
    const largerRequest = { owner: large };
    if (scenario === 'cached preview') {
      await client.request({ owner: small });
      await client.request(largerRequest);
    } else {
      const preview = alias('owner', small);
      const expanded = alias('owner', large);
      await client.request(
        scenario === 'shared owner' ? { expanded, preview } : { expanded, preview },
      );
    }

    const ref = client.getRequestResult(largerRequest).owner;
    const snapshot = client.readView<Owner, ViewSelection<typeof OwnerView>, typeof OwnerView>(
      OwnerView,
      ref,
    );
    expect(snapshot.status).toBe('fulfilled');
    expect((await snapshot).data.children.items.map(({ node }) => node.id)).toEqual([
      '1',
      '2',
      '3',
    ]);
    if (scenario !== 'shared owner') {
      expect(fetchById).toHaveBeenCalledTimes(2);
    }
  },
);

test.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])(
  'nested previews fetch a missing page boundary cursor (backwards: %s, inline: %s)',
  async (backwards, inline) => {
    type Owner = { __typename: 'Owner'; id: string; items: Array<Item> };
    const OwnerView = view<Owner>()(({ count }: { count: number }) => ({
      id: true,
      items: {
        ...Selection,
        args: backwards ? { last: count } : { first: count },
        items: { node: inline ? { id: true, name: true } : ItemView },
        pagination: {
          hasNext: true,
          hasPrevious: true,
          nextCursor: true,
          previousCursor: true,
        },
      },
    }));
    const withoutEdgeCursors = (ids: Array<string>, more = false) => ({
      items: ids.map((id) => ({ node: { __typename: 'Item', id, name: id } })),
      pagination: {
        hasNext: backwards ? false : more,
        hasPrevious: backwards ? more : false,
        nextCursor: `opaque-${ids.at(-1)}`,
        previousCursor: `opaque-${ids[0]}`,
      },
    });
    const fetchById = vi
      .fn()
      .mockResolvedValueOnce([{ id: 'owner', items: withoutEdgeCursors(['1', '2', '3', '4']) }])
      .mockResolvedValueOnce([
        { id: 'owner', items: withoutEdgeCursors(backwards ? ['3', '4'] : ['1', '2'], true) },
      ])
      .mockResolvedValueOnce([
        { id: 'owner', items: withoutEdgeCursors(backwards ? ['1', '2'] : ['3', '4']) },
      ]);
    const client = createClient({
      roots: {},
      transport: { fetchById },
      types: [{ fields: { items: { listOf: 'Item' } }, type: 'Owner' }, { type: 'Item' }],
    });
    const large = OwnerView({ count: 4 });
    await client.readView(large, client.ref('Owner', 'owner', large));
    const small = OwnerView({ count: 2 });
    const ref = client.ref<Owner>('Owner', 'owner', small);
    const read = async () =>
      (await client.readView<Owner, ViewSelection<typeof small>, typeof small>(small, ref)).data
        .items;
    const connection = await read();
    expect(fetchById).toHaveBeenCalledTimes(2);
    expect(connection.items.map(({ node }) => node.id)).toEqual(
      backwards ? ['3', '4'] : ['1', '2'],
    );
    expect(connection.pagination).toMatchObject(
      backwards
        ? { hasPrevious: true, previousCursor: 'opaque-3' }
        : { hasNext: true, nextCursor: 'opaque-2' },
    );
    await createConnectionReader(client, windowMetadata(connection)).load(
      ItemView,
      backwards ? 'backward' : 'forward',
    );
    const loaded = await read();
    expect(loaded.items.map(({ node }) => node.id)).toEqual(['1', '2', '3', '4']);
    expect(loaded.pagination).toMatchObject({ hasNext: false, hasPrevious: false });
    expect(fetchById).toHaveBeenCalledTimes(3);
  },
);

test('refreshing a smaller preview does not truncate a larger cached window', async () => {
  const { client, fetchList, ids, request } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2', '3', '4']));
  await client.request(request(4));
  fetchList.mockResolvedValueOnce(page(['1', '2']));
  await client.request(request(2), { mode: 'network-only' });
  expect(ids(2)).toEqual(['1', '2']);
  expect(ids(4)).toEqual(['1', '2', '3', '4']);
});

test('refreshing the first page preserves explicitly loaded continuation pages', async () => {
  const { client, fetchList, ids, read, request } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2']));
  await client.request(request(2));
  const connection = read(2)!;
  fetchList.mockResolvedValueOnce(page(['3', '4']));
  await client.loadConnection(
    ItemView,
    (connection as typeof connection & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag],
    { after: '2', first: 2 },
  );
  expect(ids(2)).toEqual(['1', '2', '3', '4']);
  fetchList.mockResolvedValueOnce(page(['1', '2']));
  await client.request(request(2), { mode: 'network-only' });
  expect(ids(2)).toEqual(['1', '2', '3', '4']);
  fetchList.mockResolvedValueOnce(page(['new', '1']));
  await client.request(request(2), { mode: 'network-only' });
  expect(ids(2)).toEqual(['new', '1', '2', '3', '4']);
  fetchList.mockResolvedValueOnce(page(['remaining'], false));
  await client.request(request(2), { mode: 'network-only' });
  expect(ids(2)).toEqual(['remaining']);
});

test.each([false, true])(
  'cursor-only pages retain their origin without satisfying unrelated cursors (backwards: %s)',
  async (backwards) => {
    const { client, fetchList } = setup();
    fetchList.mockResolvedValue(page(['1', '2'], false));
    const args = backwards ? { before: 'origin', last: 2 } : { after: 'origin', first: 2 };
    const initial = await client.request({ items: { args, list: Selection } });
    expect(initial.items.items.map(({ node }) => node.id)).toEqual(['1', '2']);
    const missing = backwards ? { before: 'unknown', last: 2 } : { after: 'unknown', first: 2 };
    expect(
      client.getRequestResult({ items: { args: missing, list: Selection } }).items.items,
    ).toEqual([]);
  },
);

test.each(['before', 'after'] as const)(
  'an acknowledged %s insertion can later be removed by an authoritative server result',
  async (position) => {
    const { client, fetchList, ids, mutate, read } = setup();
    fetchList.mockResolvedValueOnce(page(['1', '2'], false));
    await client.request(request(2));
    mutate.mockResolvedValue({ __typename: 'Item', id: 'new', name: 'New' });
    await client.mutations.add({
      input: { name: 'New' },
      insert: { into: read(2)!, position },
      view: ItemView,
    });
    const expected = position === 'before' ? ['new', '1', '2'] : ['1', '2', 'new'];
    fetchList.mockResolvedValueOnce(page(expected, false));
    await client.request(request(3), { mode: 'network-only' });
    expect(ids(2)).toEqual(expected);
    const restored = setup();
    const snapshot = JSON.stringify(client.dehydrate());
    restored.client.hydrate(JSON.parse(snapshot));
    if (position === 'after') {
      restored.fetchList.mockResolvedValueOnce(page(['1']));
      await restored.client.request(request(1), { mode: 'network-only' });
      expect(restored.ids(2)).toEqual(expected);
    }
    restored.fetchList.mockResolvedValueOnce(page(['1', '2'], false));
    await restored.client.request(request(2), { mode: 'network-only' });
    expect(restored.ids(2)).toEqual(['1', '2']);
  },
);

test('a separately requested cursor page does not corrupt a cached head window', async () => {
  const { client, fetchList, ids } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2']));
  await client.request(request(2));
  fetchList.mockResolvedValueOnce(page(['5', '6']));
  const cursorRequest = { items: { args: { after: '4', first: 2 }, list: Selection } };
  const result = await client.request(cursorRequest, { mode: 'network-only' });
  expect(result.items.items.map(({ node }) => node.id)).toEqual(['5', '6']);
  expect(ids(2)).toEqual(['1', '2']);
  expect((await client.request(cursorRequest)).items.items.map(({ node }) => node.id)).toEqual([
    '5',
    '6',
  ]);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test('nested views keep separately requested cursor pages separate from the head', async () => {
  type Owner = { __typename: 'Owner'; id: string; items: Array<Item> };
  const OwnerView = view<Owner>()(({ after }: { after?: string }) => ({
    id: true,
    items: {
      ...Selection,
      args: after ? { after, first: 2 } : { first: 2 },
      items: { node: { id: true, name: true } },
    },
  }));
  const head = OwnerView({});
  const later = OwnerView({ after: '4' });
  const fetchById = vi
    .fn()
    .mockResolvedValueOnce([{ id: 'owner', items: page(['1', '2']) }])
    .mockResolvedValueOnce([{ id: 'owner', items: page(['5', '6']) }]);
  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [{ fields: { items: { listOf: 'Item' } }, type: 'Owner' }, { type: 'Item' }],
  });
  const headRef = client.ref<Owner>('Owner', 'owner', head);
  await client.readView(head, headRef);
  const laterRef = client.ref<Owner>('Owner', 'owner', later);
  const selected = await client.readView<Owner, ViewSelection<typeof later>, typeof later>(
    later,
    laterRef,
  );
  expect(selected.data.items.items.map(({ node }) => node.id)).toEqual(['5', '6']);
  expect(
    (
      await client.readView<Owner, ViewSelection<typeof head>, typeof head>(head, headRef)
    ).data.items.items.map(({ node }) => node.id),
  ).toEqual(['1', '2']);
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test.each([null, undefined])(
  'an absent cursor shares the head window and refreshes it authoritatively (%s)',
  async (after) => {
    const { client, fetchList, ids } = setup();
    fetchList.mockResolvedValueOnce(page(['1', '2']));
    await client.request(request(2));
    const head = { items: { args: { after, first: 2 }, list: Selection } };
    expect((await client.request(head)).items.items.map(({ node }) => node.id)).toEqual(['1', '2']);
    expect(fetchList).toHaveBeenCalledTimes(1);
    fetchList.mockResolvedValueOnce(page(['3', '4']));
    await client.request(head, { mode: 'network-only' });
    expect(ids(2)).toEqual(['3', '4']);
  },
);

test.each([false, true])(
  'page metadata supplies the boundary for independently bounded readers (backwards: %s)',
  async (backwards) => {
    const { client, fetchList } = setup();
    const withoutEdgeCursors = (ids: Array<string>, more: boolean) => ({
      items: ids.map((id) => ({ node: { __typename: 'Item', id, name: id } })),
      pagination: {
        hasNext: backwards ? false : more,
        hasPrevious: backwards ? more : false,
        nextCursor: `opaque-${ids.at(-1)}`,
        previousCursor: `opaque-${ids[0]}`,
      },
    });
    const selection = (count: number) => ({
      items: { args: backwards ? { last: count } : { first: count }, list: Selection },
    });
    fetchList.mockResolvedValueOnce(withoutEdgeCursors(['1', '2', '3', '4'], false));
    await client.request(selection(4));
    fetchList.mockResolvedValueOnce(withoutEdgeCursors(backwards ? ['3', '4'] : ['1', '2'], true));
    const result = (await client.request(selection(2))).items;
    expect(result.items.map(({ node }) => node.id)).toEqual(backwards ? ['3', '4'] : ['1', '2']);
    expect(result.pagination).toMatchObject(
      backwards
        ? { hasPrevious: true, previousCursor: 'opaque-3' }
        : { hasNext: true, nextCursor: 'opaque-2' },
    );
    expect(fetchList).toHaveBeenCalledTimes(2);
    fetchList.mockResolvedValueOnce(withoutEdgeCursors(backwards ? ['1', '2'] : ['3', '4'], false));
    await client.loadConnection(
      ItemView,
      (result as typeof result & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag],
      backwards ? { before: 'opaque-3', last: 2 } : { after: 'opaque-2', first: 2 },
      { direction: backwards ? 'backward' : 'forward' },
    );
    const loaded = client.getRequestResult(selection(2)).items;
    expect(loaded.items.map(({ node }) => node.id)).toEqual(['1', '2', '3', '4']);
    expect(loaded.pagination).toMatchObject({ hasNext: false, hasPrevious: false });
  },
);

const openLiveList = async (
  args: { first: number } | { last: number },
  initial: Array<string>,
  pagination: Pagination = { hasNext: false, hasPrevious: false },
) => {
  const { client, fetchList, mutate, subscribeConnection } = setup();
  fetchList.mockResolvedValueOnce({ items: page(initial).items, pagination });
  const selection = { items: { args, list: Selection } };
  const { items } = await client.request(selection);
  const metadata = windowMetadata(items);
  const reader = createConnectionReader(client, metadata);
  onTestFinished(client.subscribeLiveListView(ItemView, metadata));
  const { onEvent } = subscribeConnection.mock.calls[0][5];
  return {
    client,
    fetchList,
    ids: () => client.getRequestResult(selection).items.items.map(({ node }) => node.id),
    items,
    mutate,
    publish: (id: string, prepend: boolean) =>
      onEvent({
        edge: { node: { __typename: 'Item', id, name: id } },
        nodeType: 'Item',
        type: prepend ? 'prependNode' : 'appendNode',
      }),
    reader,
  };
};

test.each([true, false])(
  'a full live list resumes at the nearest cursor across cursorless nodes (prepend: %s)',
  async (prepend) => {
    const args = prepend ? { first: 3 } : { last: 3 };
    const { fetchList, ids, publish, reader } = await openLiveList(args, ['3', '4']);
    fetchList.mockResolvedValueOnce(page(prepend ? ['1', '2'] : ['5', '6'], false));
    publish(prepend ? '2' : '5', prepend);
    publish(prepend ? '1' : '6', prepend);
    expect(fetchList).toHaveBeenCalledOnce();
    expect(ids()).toEqual(prepend ? ['2', '3', '4'] : ['3', '4', '5']);
    await reader.load(ItemView, prepend ? 'backward' : 'forward');
    expect(fetchList.mock.calls[1][2]).toMatchObject(prepend ? { before: '3' } : { after: '4' });
    expect(ids()).toEqual(prepend ? ['1', '2', '3', '4'] : ['3', '4', '5', '6']);
  },
);

test('a live append preserves the server cursor for an unloaded page', async () => {
  const { publish, reader } = await openLiveList({ first: 2 }, ['1', '2'], {
    hasNext: true,
    hasPrevious: false,
    nextCursor: 'opaque',
  });
  publish('4', false);
  expect(reader.getSnapshot()?.pagination?.nextCursor).toBe('opaque');
});

test.each([true, false])(
  'an empty live list can restart pagination in its original direction (backward: %s)',
  async (backward) => {
    const args = backward ? { last: 2 } : { first: 2 };
    const { fetchList, ids, publish, reader } = await openLiveList(args, []);
    const initial = page(backward ? ['2', '3'] : ['1', '2'], !backward);
    initial.pagination.hasPrevious = backward;
    fetchList
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(page([backward ? '1' : '3'], false));
    for (const id of backward ? ['3', '2', '1'] : ['1', '2', '3']) {
      publish(id, backward);
    }
    expect(fetchList).toHaveBeenCalledOnce();
    expect(ids()).toEqual(backward ? ['2', '3'] : ['1', '2']);
    const direction = backward ? 'backward' : 'forward';
    await reader.load(ItemView, direction);
    expect(fetchList.mock.calls[1][2]).toEqual(args);
    await reader.load(ItemView, direction);
    expect(ids()).toEqual(['1', '2', '3']);
  },
);

test.each([true, false])(
  'cursorless events opposite the load direction stay visible through a local insertion (prepend: %s)',
  async (prepend) => {
    const args = prepend ? { first: 2 } : { last: 2 };
    const { client, fetchList, ids, items, mutate, publish } = await openLiveList(args, []);
    for (const id of ['1', '2', '3']) {
      publish(id, prepend);
    }
    mutate.mockResolvedValue({ __typename: 'Item', id: '4', name: 'Four' });
    await client.mutations.add({
      input: { name: 'Four' },
      insert: { into: items, position: prepend ? 'before' : 'after' },
      view: ItemView,
    });
    publish('4', prepend);
    expect(fetchList).toHaveBeenCalledOnce();
    expect(ids()).toEqual(prepend ? ['4', '3', '2', '1'] : ['1', '2', '3', '4']);
  },
);

test.each([true, false])(
  'a zero-sized live page stays empty with cursorless items (prepend: %s)',
  async (prepend) => {
    const { fetchList, ids, publish } = await openLiveList(
      prepend ? { first: 0 } : { last: 0 },
      [],
    );
    publish('1', prepend);
    expect(ids()).toEqual([]);
    expect(fetchList).toHaveBeenCalledOnce();
  },
);

test.each(['before', 'after'] as const)(
  'live echoes preserve a %s insertion and the order of existing rows',
  async (position) => {
    const { client, ids, items, mutate, publish } = await openLiveList({ first: 2 }, ['1', '2']);
    mutate.mockResolvedValue({ __typename: 'Item', id: 'new', name: 'New' });
    await client.mutations.add({
      input: { name: 'New' },
      insert: { into: items, position },
      view: ItemView,
    });
    const prepend = position === 'before';
    const expected = prepend ? ['new', '1', '2'] : ['1', '2', 'new'];
    expect(ids()).toEqual(expected);
    publish('new', prepend);
    publish(prepend ? '2' : '1', prepend);
    expect(ids()).toEqual(expected);
  },
);

test.each(['before', 'after'] as const)(
  'a visible live %s insertion can be removed by a complete server result',
  async (position) => {
    const { client, fetchList, ids, read, subscribeConnection } = setup();
    fetchList.mockResolvedValue(page(['1', '2'], false));
    await client.request(request(2));
    const metadata = windowMetadata(read(2));
    const unsubscribe = client.subscribeLiveListView(ItemView, {
      ...metadata,
      live: { append: 'visible', prepend: 'visible' },
    });
    subscribeConnection.mock.calls[0][5].onEvent({
      edge: { cursor: 'new', node: { __typename: 'Item', id: 'new', name: 'New' } },
      nodeType: 'Item',
      type: position === 'before' ? 'prependEdge' : 'appendEdge',
    });
    expect(ids(2)).toEqual(position === 'before' ? ['new', '1', '2'] : ['1', '2', 'new']);
    await client.request(request(2), { mode: 'network-only' });
    expect(ids(2)).toEqual(['1', '2']);
    unsubscribe();
  },
);

test.each([
  ['delete missing', '1x234'],
  ['delete', 'x234'],
  ['delete outside', '1x23'],
  ['hidden append', '1x234'],
  ['echo', '1x234'],
  ['before', '51x234'],
  ['after', '1x2534'],
  ['missing anchor', '15x34'],
  ['existing', '1x234'],
  ['pending to hidden', '1x234'],
  ['existing to hidden', '1x234'],
  ['pending to visible', '51'],
  ['insertEdgeBefore', '1x5234'],
  ['insertEdgeAfter', '15x234'],
] as const)('a nested preview preserves the rest of a plain list on %s', async (edit, expected) => {
  type Owner = { __typename: 'Owner'; id: string; items: Array<Item> };
  const preview = view<Owner>()({ items: { ...Selection, args: { first: 2 } } });
  const full = view<Owner>()({ items: { id: true, name: true } });
  const roots = { owner: clientRoot<Owner, 'Owner'>('Owner') };
  const mutations = { add: mutation<Item, { name: string }, Item>('Item') };
  const short = edit === 'pending to visible';
  const original = short
    ? ['1']
    : edit === 'missing anchor'
      ? ['1', 'x', '3', '4']
      : ['1', 'x', '2', '3', '4'];
  const fetchById = vi
    .fn<Transport['fetchById']>()
    .mockResolvedValueOnce([{ id: 'owner', items: page(short ? ['1'] : ['1', '2']) }])
    .mockResolvedValueOnce([{ id: 'owner', items: page(original, false) }]);
  const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(() => () => {});
  const edge = page([edit.startsWith('existing') ? '4' : '5']).items[0];
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: { fetchById, mutate: vi.fn().mockResolvedValue(edge.node), subscribeConnection },
    types: [{ fields: { items: { listOf: 'Item' } }, type: 'Owner' }, { type: 'Item' }],
  });
  const { owner } = await client.request({ owner: { id: 'owner', view: preview } });
  const list = (await client.readView(preview, owner!)).data.items;
  onTestFinished(client.subscribeLiveListView(ItemView, windowMetadata(list)));
  const { onEvent } = subscribeConnection.mock.calls[0][5];
  const result = await client.request(
    { owner: { id: 'owner', view: full } },
    { mode: 'network-only' },
  );
  const ids = async () =>
    (await client.readView(full, result.owner!)).data.items.map((item) => item.id);
  expect(await ids()).toEqual(original);
  if (edit === 'insertEdgeBefore' || edit === 'insertEdgeAfter') {
    onEvent({
      edge,
      nodeType: 'Item',
      targetCursor: edit === 'insertEdgeBefore' ? '2' : '1',
      type: edit,
    });
  } else if (edit === 'hidden append' || edit === 'echo') {
    onEvent({
      edge: edit === 'echo' ? page(['2']).items[0] : edge,
      nodeType: 'Item',
      type: 'appendNode',
    });
  } else if (edit === 'delete' || edit === 'delete missing' || edit === 'delete outside') {
    onEvent({
      id: edit === 'delete' ? '1' : edit === 'delete outside' ? '4' : '9',
      nodeType: 'Item',
      type: 'deleteEdge',
    });
  } else {
    await client.mutations.add({
      input: { name: edge.node.name },
      insert: { into: list, position: edit === 'before' ? 'before' : 'after' },
      view: ItemView,
    });
    if (edit.endsWith(' to hidden') || short) {
      onEvent({ edge, nodeType: 'Item', type: 'prependNode' });
    }
  }
  expect((await ids()).join('')).toBe(expected);
});

test('live edits cannot restore a failed field or a deleted owner from a cached page', async () => {
  type Owner = { __typename: 'Owner'; id: string; items: Array<Item> };
  const OwnerView = view<Owner>()({ items: errorBoundary({ ...Selection, args: { first: 3 } }) });
  const fetchById = vi
    .fn<Transport['fetchById']>()
    .mockResolvedValueOnce([{ id: 'owner', items: page(['1', '2'], false) }])
    .mockRejectedValueOnce(
      partialError(new Error('offline'), {
        data: [{ id: 'owner', items: null }],
        errors: [{ message: 'offline', path: [0, 'items'] }],
      }),
    );
  const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(() => () => {});
  const client = createClient({
    roots: { owner: clientRoot('Owner') },
    transport: { fetchById, subscribeConnection, supportsFieldErrors: true },
    types: [{ fields: { items: { listOf: 'Item' } }, type: 'Owner' }, { type: 'Item' }],
  });
  const request = { owner: { id: 'owner', view: OwnerView } };
  const { owner } = await client.request(request);
  const read = async () => (await client.readView(OwnerView, owner!)).data.items;
  const first = await read();
  expect.assert(first.ok);
  const metadata = windowMetadata(first.value);
  onTestFinished(client.subscribeLiveListView(ItemView, metadata));
  const { onEvent } = subscribeConnection.mock.calls[0][5];

  await client.request(request, { mode: 'network-only' });
  expect((await read()).ok).toBe(false);
  onEvent({ id: '1', nodeType: 'Item', type: 'deleteEdge' });
  expect((await read()).ok).toBe(false);

  client.deleteRecord('Owner', 'owner');
  onEvent({ id: '2', nodeType: 'Item', type: 'deleteEdge' });
  expect(client.store.read(metadata.owner)).toBeUndefined();
});

test.each([false, true])(
  'pagination keeps the connection boundary when errors bubble to the list %s',
  async (bubbled) => {
    type Owner = { __typename: 'Owner'; id: string; items: Array<Item> };
    const OwnerView = view<Owner>()({ items: errorBoundary({ ...Selection, args: { first: 1 } }) });
    const second = {
      ...page(['2'], false),
      items: [{ cursor: '2', node: { id: '2', name: null } }],
    };
    const fetchById = vi.fn<Transport['fetchById']>().mockRejectedValueOnce(
      partialError(new Error('offline'), {
        data: [{ id: 'owner', items: bubbled ? null : second }],
        errors: [{ message: 'offline', path: [0, 'items', 'items', 0, 'node', 'name'] }],
      }),
    );
    const client = createClient({
      roots: { owner: clientRoot('Owner') },
      transport: {
        fetchById,
        fetchQuery: async () => ({ id: 'owner', items: page(['1']) }),
        supportsFieldErrors: true,
      },
      types: [{ fields: { items: { listOf: 'Item' } }, type: 'Owner' }, { type: 'Item' }],
    });
    const { owner } = await client.request({ owner: { view: OwnerView } });
    const read = async () => (await client.readView(OwnerView, owner!)).data.items;
    const first = await read();
    expect.assert(first.ok);
    const metadata = windowMetadata(first.value);
    const notify = vi.fn(() => client.peekView(OwnerView, owner!)?.data.items);
    const stop = client.store.subscribe(metadata.owner, notify);
    try {
      await createConnectionReader(client, metadata).load(ItemView, 'forward');
      expect(notify).toHaveLastReturnedWith(expect.objectContaining({ ok: false }));
    } finally {
      stop();
    }
    expect(await read()).toMatchObject({ errors: [{ message: 'offline' }], ok: false });
    expect(fetchById).toHaveBeenCalledOnce();
  },
);

test('backward pagination keeps unique membership when items move across its cursor', async () => {
  const { client, fetchList } = setup();
  const largeRequest = { items: { args: { last: 8 }, list: Selection } };
  const smallRequest = { items: { args: { last: 2 }, list: Selection } };
  fetchList.mockResolvedValueOnce(page(['1', '2', '3', '4', '5', '6'], false));
  await client.request(largeRequest);
  const connection = (await client.request(smallRequest)).items;
  const reader = createConnectionReader(client, windowMetadata(connection));
  expect(reader.getSnapshot()?.ids).toEqual(['Item:5', 'Item:6']);
  fetchList.mockResolvedValueOnce({
    ...page(['6', '7']),
    pagination: { hasNext: true, hasPrevious: true, nextCursor: '7', previousCursor: '6' },
  });
  await reader.load(ItemView, 'backward');
  expect(client.getRequestResult(largeRequest).items.items.map(({ node }) => node.id)).toEqual([
    '1',
    '2',
    '3',
    '4',
    '6',
    '7',
    '5',
  ]);
  expect(reader.getSnapshot()?.ids).toEqual(['Item:6', 'Item:7', 'Item:5']);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test.each([false, true])(
  'a terminal page removes a stale cached continuation (backwards: %s)',
  async (backwards) => {
    const { client, fetchList } = setup();
    const selection = (count: number) => ({
      items: { args: backwards ? { last: count } : { first: count }, list: Selection },
    });
    fetchList.mockResolvedValueOnce(page(['1', '2', '3', '4', '5', '6'], false));
    await client.request(selection(6));
    const result = (await client.request(selection(2))).items;
    const metadata = (result as typeof result & { [ConnectionTag]: ConnectionMetadata })[
      ConnectionTag
    ];
    fetchList.mockResolvedValueOnce({
      ...page(['3', '4'], false),
      pagination: {
        hasNext: backwards,
        hasPrevious: !backwards,
        nextCursor: '4',
        previousCursor: '3',
      },
    });
    await client.loadConnection(
      ItemView,
      metadata,
      backwards ? { before: '5', last: 2 } : { after: '2', first: 2 },
      { direction: backwards ? 'backward' : 'forward' },
    );
    const loaded = client.getRequestResult(selection(2)).items;
    const expected = backwards ? ['3', '4', '5', '6'] : ['1', '2', '3', '4'];
    expect(loaded.items.map(({ node }) => node.id)).toEqual(expected);
    expect(loaded.pagination).toMatchObject({ hasNext: false, hasPrevious: false });
    expect(client.getRequestResult(selection(6)).items.items.map(({ node }) => node.id)).toEqual(
      expected,
    );
  },
);

const windowMetadata = (connection: unknown) =>
  (connection as { [ConnectionTag]: ConnectionMetadata })[ConnectionTag];

test('row boundaries follow a new link even when both records are healthy', async () => {
  const selection = {
    items: { node: errorBoundary(view<Item & { child: Item }>()({ child: ItemView })) },
  };
  const client = createClient({
    roots: { items: clientRoot('Item') },
    transport: {
      fetchById: async () => [],
      fetchList: async () => ({
        items: [{ cursor: '1', node: { child: { id: '2', name: 'Ada' }, id: '1' } }],
        pagination: { hasNext: false, hasPrevious: false },
      }),
      supportsFieldErrors: true,
    },
    types: [{ fields: { child: { type: 'Item' } }, type: 'Item' }],
  });
  const { items } = await client.request({ items: { list: selection } });
  const reader = createConnectionReader(client, windowMetadata(items), getNodeView(selection));
  const listener = vi.fn();
  const stop = reader.subscribe(listener);
  try {
    const initial = reader.getSnapshot();
    client.write('Item', { child: { id: '3', name: 'Grace' }, id: '1' }, new Set(['child.name']));
    await Promise.resolve();
    expect(listener).not.toHaveBeenCalled();
    expect(reader.getSnapshot()).toBe(initial);
    const name = new FieldFailure([{ message: 'offline', path: ['child', 'name'] }]);
    client.write('Item', { id: '3', name }, new Set(['name']));
    await Promise.resolve();
    expect(listener).toHaveBeenCalledOnce();
    expect(reader.getSnapshot()?.rows).toMatchObject([{ node: { ok: false } }]);
  } finally {
    stop();
  }
});

test('a logical view restores its own paginated range without adopting another view range', async () => {
  const { client, fetchList } = setup();
  const PreviewView = view<Item>()({ id: true, name: true });
  const previewRequest = {
    items: { args: { first: 2 }, list: { ...Selection, items: { node: PreviewView } } },
  };
  fetchList.mockResolvedValueOnce(page(['1', '2', '3', '4', '5', '6'], false));
  await client.request(request(6));
  const preview = (await client.request(previewRequest)).items;
  const feed = (await client.request(request(2))).items;
  const previewReader = createConnectionReader(client, windowMetadata(preview));
  const feedReader = createConnectionReader(client, windowMetadata(feed));
  fetchList.mockResolvedValueOnce(page(['3', '4']));
  await feedReader.load(ItemView, 'forward');
  expect(feedReader.getSnapshot()?.ids).toEqual(['Item:1', 'Item:2', 'Item:3', 'Item:4']);
  expect(previewReader.getSnapshot()?.ids).toEqual(['Item:1', 'Item:2']);
  expect(createConnectionReader(client, windowMetadata(feed)).getSnapshot()?.ids).toEqual([
    'Item:1',
    'Item:2',
    'Item:3',
    'Item:4',
  ]);
  expect(createConnectionReader(client, windowMetadata(preview)).getSnapshot()?.ids).toEqual([
    'Item:1',
    'Item:2',
  ]);
  expect(client.getRequestResult(request(2)).items.items.map(({ node }) => node.id)).toEqual([
    '1',
    '2',
    '3',
    '4',
  ]);
  expect(client.getRequestResult(previewRequest).items.items.map(({ node }) => node.id)).toEqual([
    '1',
    '2',
  ]);
  const restored = setup();
  const snapshot = JSON.stringify(client.dehydrate());
  restored.client.hydrate(JSON.parse(snapshot));
  const restoredFeed = restored.client.getRequestResult(request(2)).items;
  expect(
    createConnectionReader(restored.client, windowMetadata(restoredFeed)).getSnapshot()?.ids,
  ).toEqual(['Item:1', 'Item:2', 'Item:3', 'Item:4']);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test.each([false, true])(
  'nested logical views restore independent ranges (deferred: %s)',
  async (deferred) => {
    type Owner = { __typename: 'Owner'; id: string; items: Array<Item> };
    const connection = { ...Selection, args: { first: 2 } };
    const PreviewView = view<Owner>()({
      id: true,
      items: deferred ? defer(connection) : connection,
    });
    const FeedView = view<Owner>()({
      id: true,
      items: deferred ? defer(connection) : connection,
    });
    const LargeView = view<Owner>()({
      id: true,
      items: { ...Selection, args: { first: 6 }, items: { node: { id: true, name: true } } },
    });
    const fetchById = vi
      .fn()
      .mockResolvedValueOnce([{ id: 'owner', items: page(['1', '2', '3', '4', '5', '6'], false) }]);
    const client = createClient({
      roots: {},
      transport: { fetchById },
      types: [{ fields: { items: { listOf: 'Item' } }, type: 'Owner' }, { type: 'Item' }],
    });
    await client.readView(LargeView, client.ref('Owner', 'owner', LargeView));
    const read = async (selected: typeof PreviewView) => {
      const snapshot = await client.readView<
        Owner,
        ViewSelection<typeof selected>,
        typeof selected
      >(selected, client.ref('Owner', 'owner', selected));
      const value = snapshot.data.items;
      return isDeferred(value) ? (await client.readDeferred(value)).data : value;
    };
    const preview = createConnectionReader(client, windowMetadata(await read(PreviewView)));
    const feed = createConnectionReader(client, windowMetadata(await read(FeedView)));
    fetchById.mockResolvedValueOnce([{ id: 'owner', items: page(['3', '4']) }]);
    await feed.load(ItemView, 'forward');
    expect(feed.getSnapshot()?.ids).toEqual(['Item:1', 'Item:2', 'Item:3', 'Item:4']);
    expect(preview.getSnapshot()?.ids).toEqual(['Item:1', 'Item:2']);
    const restored = createConnectionReader(client, windowMetadata(await read(FeedView)));
    expect(restored.getSnapshot()?.ids).toEqual(['Item:1', 'Item:2', 'Item:3', 'Item:4']);
    expect(
      createConnectionReader(client, windowMetadata(await read(PreviewView))).getSnapshot()?.ids,
    ).toEqual(['Item:1', 'Item:2']);
    expect(fetchById).toHaveBeenCalledTimes(2);
  },
);

test('independent head and tail queries do not replace each other with disconnected pages', async () => {
  const { client, fetchList } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2']));
  await client.request(request(2));
  const tail = { items: { args: { last: 2 }, list: Selection } };
  fetchList.mockResolvedValueOnce({
    ...page(['9', '10'], false),
    pagination: { hasNext: false, hasPrevious: true, nextCursor: '10', previousCursor: '9' },
  });
  expect((await client.request(tail)).items.items.map(({ node }) => node.id)).toEqual(['9', '10']);
  expect(client.getRequestResult(request(2)).items.items.map(({ node }) => node.id)).toEqual([
    '1',
    '2',
  ]);
  expect(client.getRequestResult(tail).items.items.map(({ node }) => node.id)).toEqual(['9', '10']);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test.each(['after', 'before'] as const)(
  'a null %s cursor shares first-page direction and retained pagination with an absent cursor',
  async (cursor) => {
    const { client, fetchList, read } = setup();
    fetchList.mockResolvedValueOnce(page(['1', '2']));
    await client.request(request(2));
    const head = { items: { args: { [cursor]: null, first: 2 }, list: Selection } };
    expect((await client.request(head)).items.items.map(({ node }) => node.id)).toEqual(['1', '2']);
    expect(fetchList).toHaveBeenCalledTimes(1);
    fetchList.mockResolvedValueOnce(page(['3', '4']));
    await client.loadConnection(ItemView, windowMetadata(read(2)), { after: '2', first: 2 });
    expect((await client.request(head)).items.items.map(({ node }) => node.id)).toEqual([
      '1',
      '2',
      '3',
      '4',
    ]);
    expect(fetchList).toHaveBeenCalledTimes(2);
  },
);

test('explicit insertions do not satisfy the server-page coverage of a larger request', async () => {
  const { client, fetchList, ids, mutate, read } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2']));
  await client.request(request(2));
  for (const id of ['new-a', 'new-b', 'new-c']) {
    mutate.mockResolvedValueOnce({ __typename: 'Item', id, name: id });
    await client.mutations.add({
      input: { name: id },
      insert: { into: read(2)!, position: 'before' },
      view: ItemView,
    });
  }
  fetchList.mockResolvedValueOnce(page(['1', '2', '3', '4', '5']));
  await client.request(request(5));
  expect(fetchList).toHaveBeenCalledTimes(2);
  expect(ids(5)).toEqual(['new-c', 'new-b', 'new-a', '1', '2', '3', '4', '5']);
});

test.each([false, true])(
  'local insertions not yet observed by a query survive an empty snapshot (cursor page: %s)',
  async (cursorPage) => {
    const { client, fetchList, ids, mutate, read } = setup();
    fetchList.mockResolvedValueOnce(page(['1', '2'], cursorPage));
    await client.request(request(2));
    mutate.mockResolvedValueOnce({ __typename: 'Item', id: 'new', name: 'New' });
    await client.mutations.add({
      input: { name: 'New' },
      insert: { into: read(2)!, position: cursorPage ? 'after' : 'before' },
      view: ItemView,
    });
    fetchList.mockResolvedValueOnce(page([], false));
    if (cursorPage) {
      await client.loadConnection(ItemView, windowMetadata(read(2)), { after: '2', first: 2 });
    } else {
      await client.request(request(2), { mode: 'network-only' });
    }
    expect(ids(2)).toEqual(cursorPage ? ['1', '2', 'new'] : ['new']);
    client.deleteRecord('Item', 'new');
    expect(ids(2)).toEqual(cursorPage ? ['1', '2'] : []);
  },
);

test('connector recovery refreshes the full loaded window', async () => {
  const { client, fetchList, ids, read, subscribeConnection } = setup();
  fetchList
    .mockResolvedValueOnce(page(['1']))
    .mockResolvedValueOnce(page(['2'], false))
    .mockResolvedValueOnce(page(['3']))
    .mockResolvedValueOnce(page(['1']));
  await client.request(request(1));
  const metadata = windowMetadata(read(1));
  await client.loadConnection(ItemView, metadata, { after: '1', first: 1 });
  expect(ids(1)).toEqual(['1', '2']);
  const dispose = client.subscribeLiveListView(ItemView, metadata);
  try {
    const handlers = subscribeConnection.mock.calls[0][5];
    await handlers.onRecover?.(new AbortController().signal);
    expect(ids(1)).toEqual(['3', '1']);
    expect(fetchList.mock.calls.slice(2).map((call) => call[2])).toEqual([
      { first: 2 },
      { after: '3', first: 1 },
    ]);
  } finally {
    dispose();
  }
});

test('an aborted recovery settles pending list activity even if the transport ignores the signal', async () => {
  const { client, fetchList, read, subscribeConnection } = setup();
  fetchList.mockResolvedValueOnce(page(['1']));
  await client.request(request(1));
  const pending = Promise.withResolvers<ReturnType<typeof page>>();
  fetchList.mockReturnValueOnce(pending.promise);
  const finish = vi.fn();
  const start = vi.fn(() => finish);
  client.onOperation(start);
  const dispose = client.subscribeLiveListView(ItemView, windowMetadata(read(1)));
  const controller = new AbortController();
  try {
    const recovery = subscribeConnection.mock.calls[0][5].onRecover!(controller.signal);
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    controller.abort();
    pending.resolve(page(['2']));
    await expect(recovery).rejects.toBe(controller.signal.reason);
    expect(finish).toHaveBeenCalledExactlyOnceWith({ error: controller.signal.reason });
  } finally {
    dispose();
  }
});

test('a rejected optimistic insertion rolls back after a page loads while it is pending', async () => {
  const { client, fetchList, ids, mutate, read } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2']));
  await client.request(request(2));
  const response = Promise.withResolvers<Item>();
  mutate.mockReturnValueOnce(response.promise);
  const pending = client.mutations
    .add({
      input: { name: 'New' },
      insert: { into: read(2)!, position: 'before' },
      optimistic: { id: 'temp', name: 'New' },
      view: ItemView,
    })
    .catch(() => undefined);
  fetchList.mockResolvedValueOnce(page(['3', '4'], false));
  await createConnectionReader(client, windowMetadata(read(2))).load(ItemView, 'forward');
  expect(ids(2)).toEqual(['temp', '1', '2', '3', '4']);
  response.reject(new Error('Rejected'));
  await pending;
  expect(ids(2)).toEqual(['1', '2', '3', '4']);
});

test('a rejected optimistic removal rolls back after a page loads while it is pending', async () => {
  const { client, fetchList, ids, mutate, read } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2']));
  await client.request(request(2));
  const response = Promise.withResolvers<Item>();
  mutate.mockReturnValueOnce(response.promise);
  const list = read(2)!;
  const pending = client.mutations
    .add({
      input: { name: '1' },
      remove: { from: list, node: list.items[0].node },
      view: ItemView,
    })
    .catch(() => undefined);
  fetchList.mockResolvedValueOnce(page(['3', '4'], false));
  await createConnectionReader(client, windowMetadata(read(2))).load(ItemView, 'forward');
  expect(ids(2)).toEqual(['2', '3', '4']);
  response.reject(new Error('Rejected'));
  await pending;
  expect(ids(2)).toEqual(['1', '2', '3', '4']);
});

test('rolling back an optimistic deletion restores the record after a page loads', async () => {
  const { client, fetchList, ids, read } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2']));
  await client.request(request(2));
  const rollback = client.store.optimisticUpdate(() => client.deleteRecord('Item', '1'));
  fetchList.mockResolvedValueOnce(page(['3', '4'], false));
  await createConnectionReader(client, windowMetadata(read(2))).load(ItemView, 'forward');
  expect(ids(2)).toEqual(['2', '3', '4']);
  rollback();
  expect(ids(2)).toEqual(['1', '2', '3', '4']);
});

test('a failed continuation leaves the original live window intact', async () => {
  const { client, fetchList, ids, read, subscribeConnection } = setup();
  fetchList
    .mockResolvedValueOnce(page(['1']))
    .mockResolvedValueOnce(page(['2']))
    .mockResolvedValueOnce(page(['3']))
    .mockRejectedValueOnce(new Error('offline'));
  await client.request(request(1));
  const metadata = windowMetadata(read(1));
  await client.loadConnection(ItemView, metadata, { after: '1', first: 1 });
  const dispose = client.subscribeLiveListView(ItemView, metadata);
  try {
    await expect(
      subscribeConnection.mock.calls[0][5].onRecover!(new AbortController().signal),
    ).rejects.toThrow('offline');
    expect(ids(1)).toEqual(['1', '2']);
  } finally {
    dispose();
  }
});

const row = (id: string) => [
  {
    id: 'owner',
    items: { ...page([id]), pagination: { hasNext: false, hasPrevious: true, previousCursor: id } },
  },
];

test('live recovery follows fresh backward cursors on a nested connection', async () => {
  type Owner = { __typename: 'Owner'; id: string; items: Array<Item> };
  const OwnerView = view<Owner>()({ id: true, items: { ...Selection, args: { last: 1 } } });
  const fetchById = vi
    .fn()
    .mockResolvedValueOnce(row('2'))
    .mockResolvedValueOnce(row('1'))
    .mockResolvedValueOnce(row('4'))
    .mockResolvedValueOnce(row('3'));
  const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(() => () => {});
  const client = createClient({
    roots: {},
    transport: { fetchById, subscribeConnection },
    types: [{ fields: { items: { listOf: 'Item' } }, type: 'Owner' }, { type: 'Item' }],
  });
  const ref = client.ref<Owner>('Owner', 'owner', OwnerView);
  const metadata = windowMetadata((await client.readView(OwnerView, ref)).data.items);
  const reader = createConnectionReader(client, metadata);
  await reader.load(ItemView, 'backward');
  expect(reader.getSnapshot()?.ids).toEqual(['Item:1', 'Item:2']);
  const dispose = client.subscribeLiveListView(ItemView, metadata);
  try {
    await subscribeConnection.mock.calls[0][5].onRecover!(new AbortController().signal);
    expect(fetchById.mock.calls.slice(2).map((call) => call[3].items)).toEqual([
      { last: 2 },
      { before: '4', last: 1 },
    ]);
    expect(reader.getSnapshot()?.ids).toEqual(['Item:3', 'Item:4']);
  } finally {
    dispose();
  }
});

test.each([true, false])(
  'an empty result cannot restart across its origin (backward: %s)',
  async (backward) => {
    const { client, fetchList } = setup();
    const empty = page([], backward);
    empty.pagination.hasPrevious = !backward;
    fetchList.mockResolvedValue(empty);
    const { items } = await client.request(cursorRequest(backward, 2));
    const reader = createConnectionReader(client, windowMetadata(items));
    const direction = backward ? 'forward' : 'backward';
    expect(reader.canLoad(reader.getSnapshot()?.pagination, direction)).toBe(false);
    await reader.load(ItemView, direction);
    expect(fetchList).toHaveBeenCalledOnce();
  },
);

test('a zero-sized page without a cursor cannot restart pagination', async () => {
  const { client, fetchList } = setup();
  fetchList.mockResolvedValue(page([]));
  const { items } = await client.request(request(0));
  const reader = createConnectionReader(client, windowMetadata(items));
  expect(reader.canLoad(reader.getSnapshot()?.pagination, 'forward')).toBe(false);
  await reader.load(ItemView, 'forward');
  expect(fetchList).toHaveBeenCalledOnce();
});

test('a zero-size live preview cannot clear another reader’s loaded rows on recovery', async () => {
  const { client, fetchList, ids, read, subscribeConnection } = setup();
  fetchList.mockImplementation(async (_field, _select, args) =>
    page(['1', '2', '3'].slice(0, args.first)),
  );
  await client.request(request(3));
  await client.request(request(0));
  const dispose = client.subscribeLiveListView(ItemView, windowMetadata(read(0)));
  try {
    const recover = subscribeConnection.mock.calls[0][5].onRecover!;
    await recover(new AbortController().signal);
    await recover(new AbortController().signal);
    expect(fetchList.mock.calls.at(-1)?.[2]?.first).toBe(3);
    expect(ids(3)).toEqual(['1', '2', '3']);
    expect(ids(0)).toEqual([]);
  } finally {
    dispose();
  }
});

test('recovery keeps the previous window when the last page repeats its cursor', async () => {
  const { client, fetchList, ids, read, subscribeConnection } = setup();
  fetchList
    .mockResolvedValueOnce(page(['1']))
    .mockResolvedValueOnce(page(['2']))
    .mockResolvedValue(page(['3']));
  await client.request(request(1));
  const metadata = windowMetadata(read(1));
  await client.loadConnection(ItemView, metadata, { after: '1', first: 1 });
  const dispose = client.subscribeLiveListView(ItemView, metadata);
  try {
    await expect(
      subscribeConnection.mock.calls[0][5].onRecover!(new AbortController().signal),
    ).rejects.toThrow(/cursor/);
    expect(ids(1)).toEqual(['1', '2']);
  } finally {
    dispose();
  }
});

const livePages = (backward: boolean, sparse = false, strict = false, initialCap = Infinity) => {
  let cap = initialCap;
  const { client, fetchList, subscribeConnection } = setup();
  const all = Array.from({ length: 12 }, (_, i) => String(i + 1));
  fetchList.mockImplementation(async (_field, _select, { after, before, first, last }) => {
    if (strict && (first ?? last) > 2) {
      throw new FateRequestError('BAD_REQUEST', 'Too large');
    }
    const take = Math.min(first ?? last, cap);
    const end = before ? all.indexOf(before) : all.length;
    const start = after ? all.indexOf(after) + 1 : 0;
    const ids = last ? all.slice(Math.max(0, end - take), end) : all.slice(start, start + take);
    const result = page(ids, last ? end < all.length : start + ids.length < all.length);
    result.pagination.hasPrevious = last ? end > ids.length : start > 0;
    return sparse ? { ...result, items: result.items.map(({ node }) => ({ node })) } : result;
  });
  const open = async (size: number) => {
    const args = backward ? { before: '8', last: size } : { after: '5', first: size };
    const { items } = await client.request({ items: { args, list: Selection } });
    const metadata = windowMetadata(items);
    const reader = createConnectionReader(client, metadata);
    return {
      ids: () => reader.getSnapshot()?.ids.map((id) => id.slice(5)),
      load: (back: boolean) => reader.load(ItemView, back ? 'backward' : 'forward'),
      stop: client.subscribeLiveListView(ItemView, metadata),
    };
  };
  return {
    all,
    fetchList,
    insert: (backward: boolean) =>
      subscribeConnection.mock.calls[0][5].onEvent({
        edge: { cursor: 'new', node: { __typename: 'Item', id: 'new', name: 'new' } },
        nodeType: 'Item',
        targetCursor: backward ? '9' : '4',
        type: backward ? 'insertEdgeAfter' : 'insertEdgeBefore',
      }),
    open,
    recover: () => subscribeConnection.mock.calls[0][5].onRecover!(new AbortController().signal),
    setCap: (size: number) => {
      cap = size;
    },
  };
};

test.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])('recovery restores both sides (backward: %s, sparse: %s)', async (backward, sparse) => {
  const { all, fetchList, open, recover } = livePages(backward, sparse);
  const reader = await open(2);
  try {
    await reader.load(true);
    await reader.load(false);
    expect(reader.ids()).toEqual(all.slice(3, 9));
    for (let i = 0; i < 2; i++) {
      await recover();
      expect(reader.ids()).toEqual(all.slice(3, 9));
    }
    expect(fetchList).toHaveBeenCalledTimes(7);
    await reader.load(!backward);
    expect(reader.ids()).toEqual(backward ? all.slice(3, 11) : all.slice(1, 9));
  } finally {
    reader.stop();
  }
});

test.each([
  [false, true],
  [true, true],
  [false, false],
  [true, false],
])(
  'a smaller live preview retains its page cursor (backward: %s, both live: %s)',
  async (backward, both) => {
    const { open, recover } = livePages(backward, true);
    const large = await open(3);
    const small = await open(2);
    if (!both) {
      large.stop();
    }
    try {
      await recover();
      await small.load(backward);
      expect(small.ids()).toEqual(backward ? ['4', '5', '6', '7'] : ['6', '7', '8', '9']);
      expect(large.ids()).toHaveLength(3);
    } finally {
      large.stop();
      small.stop();
    }
  },
);

test.each([false, true])(
  'recovery can shrink either side to the accepted page size (backward: %s)',
  async (backward) => {
    const { all, open, recover } = livePages(backward, false, true);
    const reader = await open(2);
    try {
      await reader.load(!backward);
      await reader.load(!backward);
      await recover();
      expect(reader.ids()).toEqual(backward ? all.slice(5, 11) : all.slice(1, 7));
      if (backward) {
        all.splice(0, 7);
      } else {
        all.splice(5);
      }
      await recover();
      expect(reader.ids()).toEqual(backward ? all.slice(0, 4) : all.slice(-4));
    } finally {
      reader.stop();
    }
  },
);

test.each([120, 200])(
  'recovery requests the loaded window, then only the remainder (cap: %i)',
  async (cap) => {
    const { client, fetchList, ids, read, subscribeConnection } = setup();
    fetchList.mockImplementation(async (_field, _select, { after, first }) =>
      page(
        Array.from({ length: Math.min(first, cap) }, (_, i) => String(Number(after ?? 0) + i + 1)),
      ),
    );
    await client.request(request(3));
    const metadata = windowMetadata(read(3));
    const reader = createConnectionReader(client, metadata);
    for (let i = 0; i < 40; i++) {
      await reader.load(ItemView, 'forward');
    }
    const expected = ids(3);
    expect(expected).toHaveLength(123);
    fetchList.mockClear();
    const stop = client.subscribeLiveListView(ItemView, metadata);
    try {
      await subscribeConnection.mock.calls[0][5].onRecover!(new AbortController().signal);
      expect(ids(3)).toEqual(expected);
      expect(fetchList.mock.calls.map((call) => call[2])).toEqual(
        cap === 120 ? [{ first: 123 }, { after: '120', first: 3 }] : [{ first: 123 }],
      );
    } finally {
      stop();
    }
  },
);

test.each(['BAD_REQUEST', 'FORBIDDEN', 'VALIDATION_ERROR'] as const)(
  'only a rejected larger page can fall back to the original size (%s)',
  async (code) => {
    const { client, fetchList, ids, read, subscribeConnection } = setup();
    const error = new FateRequestError(code, 'Rejected');
    fetchList
      .mockResolvedValueOnce(page(['1']))
      .mockResolvedValueOnce(page(['2']))
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(page(['3']))
      .mockResolvedValueOnce(page(['4']));
    await client.request(request(1));
    const metadata = windowMetadata(read(1));
    await createConnectionReader(client, metadata).load(ItemView, 'forward');
    const stop = client.subscribeLiveListView(ItemView, metadata);
    try {
      const recovery = subscribeConnection.mock.calls[0][5].onRecover!(
        new AbortController().signal,
      );
      if (code !== 'BAD_REQUEST') {
        await expect(recovery).rejects.toBe(error);
        expect(fetchList).toHaveBeenCalledTimes(3);
        expect(ids(1)).toEqual(['1', '2']);
      } else {
        await recovery;
        expect(fetchList.mock.calls.slice(2).map((call) => call[2])).toEqual([
          { first: 2 },
          { first: 1 },
          { after: '3', first: 1 },
        ]);
        expect(ids(1)).toEqual(['3', '4']);
      }
    } finally {
      stop();
    }
  },
);

test.each([false, true])(
  'overlapping previews keep both page boundaries (backward: %s)',
  async (backward) => {
    const { open, recover } = livePages(backward, true);
    const large = await open(3);
    const small = await open(2);
    try {
      await large.load(backward);
      await large.load(!backward);
      await small.load(!backward);
      const before = [large.ids(), small.ids()];
      expect(before.map((ids) => ids?.length)).toEqual([9, 4]);
      await recover();
      expect([large.ids(), small.ids()]).toEqual(before);
      await small.load(backward);
      expect(small.ids()).toHaveLength(6);
    } finally {
      large.stop();
      small.stop();
    }
  },
);

test.each([false, true])(
  'a shared live preview can grow after a short page (backward: %s)',
  async (backward) => {
    const { all, open, recover } = livePages(backward, true);
    const missing = backward ? all.splice(0, 5) : all.splice(7);
    const large = await open(10);
    const small = await open(1);
    try {
      expect(large.ids()).toHaveLength(2);
      if (backward) {
        all.unshift(...missing);
      } else {
        all.push(...missing);
      }
      await recover();
      expect(large.ids()).toEqual(backward ? all.slice(0, 7) : all.slice(5));
      expect(small.ids()).toEqual([backward ? '7' : '6']);
    } finally {
      large.stop();
      small.stop();
    }
  },
);

test.each([false, true])(
  'a shared capped preview retains its loaded depth (backward: %s)',
  async (backward) => {
    const { open, recover } = livePages(backward, true, false, 3);
    const large = await open(5);
    const small = await open(1);
    try {
      await large.load(!backward);
      const before = large.ids();
      expect(before).toHaveLength(6);
      await recover();
      expect(large.ids()).toEqual(before);
      await large.load(backward);
      expect(large.ids()).toHaveLength(9);
    } finally {
      large.stop();
      small.stop();
    }
  },
);

test('native recovery and its retries cannot consume another read’s budget', async () => {
  const transport = createHTTPTransport({
    fetch: async (_, init) => {
      const { operations } = JSON.parse(String(init?.body));
      const results = [];
      for (const { args, id, kind } of operations) {
        if (operations.length > 1 || args?.first > 1) {
          return Response.json({ code: 'BAD_REQUEST', message: 'Over budget' }, { status: 400 });
        }
        const data = kind === 'query' ? { id: 'ok' } : page([args.after ? '4' : '3']);
        results.push({ data, id, ok: true });
      }
      return Response.json({ results, version: 4 });
    },
    url: '/fate',
  });
  const prepare = async () => {
    const { client, fetchList, ids, read, subscribeConnection } = setup();
    fetchList
      .mockResolvedValueOnce(page(['1']))
      .mockResolvedValueOnce(page(['2']))
      .mockImplementation(transport.fetchList!);
    await client.request(request(1));
    const metadata = windowMetadata(read(1));
    await createConnectionReader(client, metadata).load(ItemView, 'forward');
    const stop = client.subscribeLiveListView(ItemView, metadata);
    return {
      ids,
      recover: () => subscribeConnection.mock.calls[0][5].onRecover!(new AbortController().signal),
      stop,
    };
  };
  const first = await prepare();
  const second = await prepare();
  try {
    const [, , query] = await Promise.all([
      first.recover(),
      second.recover(),
      transport.fetchQuery!('other', new Set(['id'])),
    ]);
    expect(query).toEqual({ id: 'ok' });
    expect(first.ids(1)).toEqual(['3', '4']);
    expect(second.ids(1)).toEqual(['3', '4']);
  } finally {
    first.stop();
    second.stop();
  }
});

test.each([false, true])(
  'live insertions do not move the recovery origin (backward: %s)',
  async (backward) => {
    const { insert, open, recover } = livePages(backward);
    const reader = await open(2);
    try {
      await reader.load(!backward);
      await reader.load(backward);
      const before = reader.ids();
      insert(backward);
      expect(reader.ids()).toContain('new');
      await recover();
      expect(reader.ids()).toEqual(before);
    } finally {
      reader.stop();
    }
  },
);

test.each(['open', 'capped', 'rejected'] as const)(
  'implicit pagination recovers the loaded range (%s)',
  async (policy) => {
    const { client, fetchList, subscribeConnection } = setup();
    fetchList.mockResolvedValueOnce(page(['1'], false));
    fetchList.mockImplementation(async (_field, _select, args) => {
      if (policy === 'rejected' && args?.first !== undefined) {
        throw new FateRequestError('BAD_REQUEST', 'Use default');
      }
      const count = Math.min(args?.first ?? 20, policy === 'capped' ? 80 : 120);
      return page(
        Array.from({ length: count }, (_, i) => String(Number(args?.after ?? 0) + i + 1)),
      );
    });
    const { items } = await client.request({ items: { list: Selection } });
    const metadata = windowMetadata(items);
    const reader = createConnectionReader(client, metadata);
    const stop = client.subscribeLiveListView(ItemView, metadata);
    const recover = () =>
      subscribeConnection.mock.calls[0][5].onRecover!(new AbortController().signal);
    try {
      await recover();
      expect(fetchList.mock.calls.map((call) => call[2])).toEqual([undefined, undefined]);
      for (let i = 0; i < 5; i++) {
        await reader.load(ItemView, 'forward');
      }
      expect(reader.getSnapshot()?.ids).toHaveLength(120);
      for (let i = 0; i < 2; i++) {
        fetchList.mockClear();
        await recover();
        expect(reader.getSnapshot()?.ids).toHaveLength(120);
        expect(fetchList.mock.calls.map((call) => call[2])).toEqual([
          { first: 120 },
          ...(policy === 'capped'
            ? [{ after: '80', first: 40 }]
            : policy === 'rejected'
              ? [undefined, ...[20, 40, 60, 80, 100].map((offset) => ({ after: String(offset) }))]
              : []),
        ]);
      }
    } finally {
      stop();
    }
  },
);

test.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])(
  'capped readers keep their own window (backward: %s, cached preview: %s)',
  async (backward, cached) => {
    const { fetchList, open, recover } = livePages(backward, true, false, 3);
    const first = await open(cached ? 10 : 5);
    const second = await open(cached ? 5 : 10);
    const [small, large] = cached ? [second, first] : [first, second];
    try {
      const initial = small.ids();
      expect(initial).toHaveLength(3);
      expect(fetchList).toHaveBeenCalledTimes(cached ? 1 : 2);
      await large.load(backward);
      expect(large.ids()).toHaveLength(6);
      expect(small.ids()).toEqual(initial);
      await recover();
      expect(large.ids()).toHaveLength(6);
      expect(small.ids()).toEqual(initial);
      await small.load(backward);
      expect(small.ids()).toEqual(large.ids());
      expect(fetchList.mock.calls.at(-1)?.[2]).toMatchObject(
        backward ? { before: '5', last: 5 } : { after: '8', first: 5 },
      );
    } finally {
      small.stop();
      large.stop();
    }
  },
);

test('a capped preview keeps its page after hydration and adopts a new limit on refresh', async () => {
  const { client, fetchList, read } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2'])).mockResolvedValueOnce(page(['3', '4']));
  await client.request(request(8));
  await client.request(request(5));
  await createConnectionReader(client, windowMetadata(read(8))).load(ItemView, 'forward');
  const restored = setup();
  const snapshot = JSON.stringify(client.dehydrate());
  restored.client.hydrate(JSON.parse(snapshot));
  expect(restored.ids(8)).toEqual(['1', '2', '3', '4']);
  expect(restored.ids(5)).toEqual(['1', '2']);
  restored.fetchList.mockResolvedValueOnce(page(['1', '2', '3', '4', '5']));
  await restored.client.request(request(5), { mode: 'network-only' });
  expect(restored.ids(5)).toEqual(['1', '2', '3', '4', '5']);
});

test('implicit pagination leaves live edges visible', async () => {
  const { client, fetchList, subscribeConnection } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2'])).mockResolvedValueOnce(page(['3', '4'], false));
  const { items } = await client.request({ items: { list: Selection } });
  const metadata = windowMetadata(items);
  const reader = createConnectionReader(client, metadata);
  const stop = client.subscribeLiveListView(ItemView, metadata);
  try {
    await reader.load(ItemView, 'forward');
    for (const type of ['appendEdge', 'prependEdge'] as const) {
      const id = type === 'appendEdge' ? '5' : '0';
      subscribeConnection.mock.calls[0][5].onEvent({
        edge: { cursor: id, node: { __typename: 'Item', id, name: id } },
        nodeType: 'Item',
        type,
      });
    }
    expect(reader.getSnapshot()?.ids).toEqual([
      'Item:0',
      'Item:1',
      'Item:2',
      'Item:3',
      'Item:4',
      'Item:5',
    ]);
  } finally {
    stop();
  }
});

test('an implicit default does not limit an explicit cache read', async () => {
  const { client, fetchList } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2'])).mockResolvedValueOnce(page(['3', '4']));
  const args = { filter: 'active' };
  const { items } = await client.request({ items: { args, list: Selection } });
  await createConnectionReader(client, windowMetadata(items)).load(ItemView, 'forward');
  const explicit = await client.request({
    items: { args: { ...args, first: 4 }, list: Selection },
  });
  expect(explicit.items.items).toHaveLength(4);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])(
  'a larger server cap keeps readers pageable (backward: %s, shared: %s)',
  async (backward, shared) => {
    const { open, recover, setCap } = livePages(backward, true, false, 2);
    const large = await open(10);
    const small = shared ? await open(5) : undefined;
    try {
      setCap(6);
      await recover();
      const reader = small ?? large;
      expect(reader.ids()).toHaveLength(shared ? 2 : 6);
      await reader.load(backward);
      expect(reader.ids()).toHaveLength(7);
    } finally {
      large.stop();
      small?.stop();
    }
  },
);

test('an implicit cursor refresh preserves explicit coverage', async () => {
  const { client, fetchList } = setup();
  fetchList
    .mockResolvedValueOnce(middlePage(['3', '4', '5', '6', '7']))
    .mockResolvedValueOnce(middlePage(['3', '4']));
  const explicit = cursorRequest(false, 5);
  await client.request(explicit);
  await client.request(cursorRequest(false), { mode: 'network-only' });
  expect((await client.request(explicit)).items.items).toHaveLength(5);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

for (const backward of [false, true]) {
  const direction = backward ? 'backward' : 'forward';
  const edge = backward ? 'b' : 'c';
  const survivor = backward ? 'c' : 'b';
  test.each([2, 3, 5])(
    `rows across the cursor do not cover a deleted ${direction} page of size %i`,
    async (size) => {
      const { client, fetchList } = setup();
      fetchList
        .mockResolvedValueOnce(middlePage(['b', 'c']))
        .mockResolvedValueOnce(middlePage(backward ? ['origin', 'y'] : ['a', 'origin']))
        .mockResolvedValueOnce(middlePage(['d', 'e']));
      const { items } = await client.request(cursorRequest(backward, size === 2 ? 2 : 5));
      const reader = createConnectionReader(client, windowMetadata(items));
      await reader.load(ItemView, backward ? 'forward' : 'backward');
      client.deleteRecord('Item', 'b');
      client.deleteRecord('Item', 'c');
      const next = await client.request(cursorRequest(backward, size));
      const recovered = next.items.items.map(({ node }) => node.id);
      expect(recovered).toEqual(
        size === 3 ? ['d', 'e'] : backward ? ['d', 'e', 'origin', 'y'] : ['a', 'origin', 'd', 'e'],
      );
      expect(fetchList).toHaveBeenCalledTimes(3);
    },
  );

  test.each(['record', 'edge'] as const)(
    `a shortened capped ${direction} page refetches after a %s deletion`,
    async (kind) => {
      const { client, fetchList, subscribeConnection } = setup();
      fetchList
        .mockResolvedValueOnce(middlePage(['b', 'c']))
        .mockResolvedValueOnce(middlePage(backward ? ['a', 'c'] : ['b', 'd']));
      const read = () => client.request(cursorRequest(backward, 5));
      const { items } = await read();
      const stop = client.subscribeLiveListView(ItemView, windowMetadata(items));
      try {
        await read();
        expect(fetchList).toHaveBeenCalledOnce();
        if (kind === 'edge') {
          subscribeConnection.mock.calls[0][5].onEvent({
            id: edge,
            nodeType: 'Item',
            type: 'deleteEdge',
          });
        } else {
          client.deleteRecord('Item', edge);
        }
        expect((await read()).items.items.map(({ node }) => node.id)).toEqual(
          backward ? ['a', 'c'] : ['b', 'd'],
        );
        await read();
        expect(fetchList).toHaveBeenCalledTimes(2);
      } finally {
        stop();
      }
    },
  );

  test.each(['one', 'all', 'head'])(
    `a ${direction} reader never continues from a deleted boundary (%s)`,
    async (mode) => {
      const { client, fetchList, subscribeConnection } = setup();
      const args =
        mode === 'head'
          ? backward
            ? { last: 2 }
            : { first: 2 }
          : cursorRequest(backward, 2).items.args;
      const initial = middlePage(['b', 'c']);
      if (mode === 'head') {
        initial.pagination.hasPrevious = backward;
        initial.pagination.hasNext = !backward;
      }
      fetchList
        .mockResolvedValueOnce(initial)
        .mockResolvedValueOnce(page([backward ? 'a' : 'd'], false));
      const { items } = await client.request({ items: { args, list: Selection } });
      const meta = windowMetadata(items);
      const stop = client.subscribeLiveListView(ItemView, meta);
      const reader = createConnectionReader(client, meta);
      try {
        for (const id of mode === 'one' ? [edge] : [edge, survivor]) {
          subscribeConnection.mock.calls[0][5].onEvent({
            id,
            nodeType: 'Item',
            type: 'deleteEdge',
          });
        }
        expect(reader.canLoad(reader.getSnapshot()?.pagination, direction)).toBe(true);
        await reader.load(ItemView, direction);
        const cursor = mode === 'one' ? survivor : mode === 'head' ? undefined : 'origin';
        expect(fetchList).toHaveBeenCalledTimes(2);
        expect(fetchList.mock.calls[1][2]?.[backward ? 'before' : 'after']).toBe(cursor);
        expect(reader.getSnapshot()?.ids).toContain(backward ? 'Item:a' : 'Item:d');
      } finally {
        stop();
      }
    },
  );
}

test.each([false, true])(
  'a deleted boundary resumes at the nearest surviving cursor (backward: %s)',
  async (backward) => {
    const { client, fetchList } = setup();
    const original = cursorRequest(backward, 3);
    fetchList
      .mockResolvedValueOnce(withoutCursors(['b', 'c', 'd']))
      .mockResolvedValueOnce(withoutCursors(backward ? ['a', 'c'] : ['c', 'e']));
    const { items } = await client.request(original);
    const reader = createConnectionReader(client, windowMetadata(items));
    client.deleteRecord('Item', backward ? 'b' : 'd');
    await reader.load(ItemView, backward ? 'backward' : 'forward');
    expect(fetchList.mock.calls[1][2]).toEqual(
      backward ? { before: 'd', last: 3 } : { after: 'b', first: 3 },
    );
    expect(reader.getSnapshot()?.ids).toContain(backward ? 'Item:a' : 'Item:e');
  },
);

test('deleting from a continuation does not expand another capped reader', async () => {
  const { client, fetchList, ids, read } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2'])).mockResolvedValueOnce(page(['3', '4']));
  await client.request(request(8));
  await client.request(request(5));
  await createConnectionReader(client, windowMetadata(read(8))).load(ItemView, 'forward');
  client.deleteRecord('Item', '4');
  expect(ids(5)).toEqual(['1', '2']);
  expect(ids(8)).toEqual(['1', '2', '3']);
});

test('loading after a deletion keeps the server cap for other readers', async () => {
  const { client, fetchList, ids, read } = setup();
  fetchList.mockResolvedValueOnce(page(['1', '2'])).mockResolvedValueOnce(page(['3', '4']));
  await client.request(request(8));
  await client.request(request(5));
  const reader = createConnectionReader(client, windowMetadata(read(8)));
  client.deleteRecord('Item', '2');
  await reader.load(ItemView, 'forward');
  expect(ids(5)).toEqual(['1', '3']);
  expect(ids(8)).toEqual(['1', '3', '4']);
  await client.request(request(8));
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test.each(['name first', 'title first', 'live update', 'delete'])(
  'recovery merges concurrent projections and preserves newer writes (%s)',
  async (order) => {
    const { client, fetchList, read, subscribeConnection } = setup();
    fetchList.mockResolvedValueOnce(page(['1', '2'], false));
    await client.request(request(2));
    const metadata = windowMetadata(read(2));
    const titleView = view<Item & { title: string }>()({ id: true, title: true });
    const stopName = client.subscribeLiveListView(ItemView, metadata);
    const stopTitle = client.subscribeLiveListView(titleView, metadata);
    try {
      const name = Promise.withResolvers<unknown>();
      const title = Promise.withResolvers<unknown>();
      fetchList.mockReturnValueOnce(name.promise).mockReturnValueOnce(title.promise);
      const [nameDone, titleDone] = subscribeConnection.mock.calls.map((call) =>
        call[5].onRecover!(new AbortController().signal),
      );
      const finishTitle = async () => {
        title.resolve({
          items: [{ cursor: '1', node: { __typename: 'Item', id: '1', title: 'New' } }],
          pagination: page([], false).pagination,
        });
        await titleDone;
      };
      if (order !== 'name first') {
        await finishTitle();
      }
      if (order === 'live update') {
        subscribeConnection.mock.calls[0][5].onEvent({
          edge: { cursor: '1', node: { __typename: 'Item', id: '1', name: 'Live' } },
          nodeType: 'Item',
          type: 'appendEdge',
        });
      } else if (order === 'delete') {
        client.deleteRecord('Item', '1');
      }
      // The name projection needs a second page to refresh item 1.
      const lastPage = page(['1'], false);
      lastPage.items[0].node.name = 'Fresh';
      fetchList.mockResolvedValueOnce(lastPage);
      name.resolve(page(['2']));
      await nameDone;
      if (order === 'name first') {
        await finishTitle();
      }
      if (order === 'delete') {
        expect(client.store.read('Item:1')).toBeUndefined();
      } else {
        expect(client.store.read('Item:1')).toMatchObject({
          name: order === 'live update' ? 'Live' : 'Fresh',
          title: 'New',
        });
      }
      expect(client.store.getListState(metadata.key)?.ids).toEqual(
        order === 'delete' ? [] : ['Item:1'],
      );
    } finally {
      stopName();
      stopTitle();
    }
  },
);

test('recovery groups readers by cursor origin without rescanning unrelated windows', async () => {
  const { client, fetchList, subscribeConnection } = setup();
  const stops: Array<() => void> = [];
  let visits = 0;
  fetchList.mockResolvedValue(page(['a'], false));
  try {
    for (let i = 0; i < 32; i++) {
      const args = { after: String(i), first: 1 };
      const { items } = await client.request({ items: { args, list: Selection } });
      const metadata = windowMetadata(items);
      stops.push(
        client.subscribeLiveListView(ItemView, {
          ...metadata,
          get key() {
            visits++;
            return metadata.key;
          },
        }),
      );
    }
    expect(subscribeConnection).toHaveBeenCalledOnce();
    fetchList.mockClear();
    visits = 0;
    await subscribeConnection.mock.calls[0][5].onRecover!(new AbortController().signal);
    expect(fetchList).toHaveBeenCalledTimes(stops.length);
    // Allow normal cache access, but rule out even half a full scan per window.
    expect(visits).toBeLessThan(stops.length ** 2 / 2);
  } finally {
    for (const stop of stops) {
      stop();
    }
  }
});

test.each(['name first', 'title first', 'live name', 'live title', 'replace', 'delete'])(
  'recovery merges embedded siblings but protects newer writes (%s)',
  async (order) => {
    type Row = { __typename: 'Item'; id: string; profile: { name: string; title: string } | null };
    const nameView = view<Row>()({ id: true, profile: { name: true } });
    const titleView = view<Row>()({ id: true, profile: { title: true } });
    const both = view<Row>()({ id: true, profile: { name: true, title: true } });
    const roots = { items: clientRoot<Row, 'Item'>('Item') };
    const fetchList = vi.fn();
    const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(
      () => () => {},
    );
    const client = createClient({
      roots,
      transport: { fetchById: async () => [], fetchList, subscribeConnection },
      types: [{ fields: { profile: { embedded: 'Profile' } }, type: 'Item' }],
    });
    const edge = (profile: Partial<NonNullable<Row['profile']>> | null) => ({
      cursor: '1',
      node: { __typename: 'Item', id: '1', profile },
    });
    const data = (profile: Partial<NonNullable<Row['profile']>>) => ({
      items: [edge(profile)],
      pagination: { hasNext: false, hasPrevious: false },
    });
    fetchList.mockResolvedValueOnce(data({ name: 'Old', title: 'Old' }));
    const { items } = await client.request({
      items: { args: { first: 1 }, list: { items: { node: both } } },
    });
    const metadata = windowMetadata(items);
    const stopName = client.subscribeLiveListView(nameView, metadata);
    const stopTitle = client.subscribeLiveListView(titleView, metadata);
    try {
      const pending = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
      fetchList.mockReturnValueOnce(pending[0].promise).mockReturnValueOnce(pending[1].promise);
      const handlers = subscribeConnection.mock.calls.map((call) => call[5]);
      const done = handlers.map((handler) => handler.onRecover!(new AbortController().signal));
      const pages = [data({ name: 'Fresh' }), data({ title: 'New' })];
      const first = order === 'name first' ? 0 : 1;
      pending[first].resolve(pages[first]);
      await done[first];
      if (order === 'delete') {
        client.deleteRecord('Item', '1');
      } else if (order.startsWith('live') || order === 'replace') {
        const title = order === 'live title';
        handlers[title ? 1 : 0].onEvent({
          edge: edge(order === 'replace' ? null : title ? { title: 'Live' } : { name: 'Live' }),
          nodeType: 'Item',
          type: 'appendEdge',
        });
      }
      pending[1 - first].resolve(pages[1 - first]);
      await done[1 - first];
      expect(client.store.read('Item:1')?.profile).toEqual(
        order === 'delete'
          ? undefined
          : order === 'replace'
            ? null
            : {
                name: order === 'live name' ? 'Live' : 'Fresh',
                title: order === 'live title' ? 'Live' : 'New',
              },
      );
    } finally {
      stopName();
      stopTitle();
    }
  },
);

test('a terminal continuation supersedes a live edge inserted after its cursor', async () => {
  const { client, fetchList, ids, subscribeConnection } = setup();
  fetchList.mockResolvedValueOnce(page(['a', 'b'])).mockResolvedValueOnce(page(['c', 'd'], false));
  const { items } = await client.request(request(2));
  const metadata = windowMetadata(items);
  const stop = client.subscribeLiveListView(ItemView, metadata);
  try {
    subscribeConnection.mock.calls[0][5].onEvent({
      edge: { cursor: 'z', node: { __typename: 'Item', id: 'z', name: 'z' } },
      nodeType: 'Item',
      targetCursor: 'b',
      type: 'insertEdgeAfter',
    });
    expect(ids(2)).toEqual(['a', 'b', 'z']);
    await client.loadConnection(ItemView, metadata, { after: 'b', first: 2 });
    expect(ids(2)).toEqual(['a', 'b', 'c', 'd']);
  } finally {
    stop();
  }
});

test('an opaque continuation keeps the order of overlapping members', async () => {
  const { client, fetchList, ids } = setup();
  const initial = page(['a', 'b']);
  initial.pagination.nextCursor = 'opaque';
  fetchList.mockResolvedValueOnce(initial).mockResolvedValueOnce(page(['a', 'c'], false));
  const { items } = await client.request(request(2));
  await client.loadConnection(ItemView, windowMetadata(items), { after: 'opaque', first: 2 });
  expect(ids(2)).toEqual(['a', 'b', 'c']);
});

test('a repeated boundary in the second page retains the last distinct edge on the third page', async () => {
  const { client, fetchList, ids } = setup();
  fetchList
    .mockResolvedValueOnce(page(['a', 'b']))
    .mockResolvedValueOnce(page(['c', 'd', 'c']))
    .mockResolvedValueOnce(page(['e'], false));
  const { items } = await client.request(request(2));
  const metadata = windowMetadata(items);
  await client.loadConnection(ItemView, metadata, { after: 'b', first: 3 });
  await client.loadConnection(ItemView, metadata, { after: 'c', first: 3 });
  expect(ids(2)).toEqual(['a', 'b', 'c', 'd', 'e']);
});

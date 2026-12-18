import { expect, test, vi } from 'vite-plus/test';
import {
  clientQuery,
  clientRoot,
  clientSchema,
  createClient,
  dataView,
  toEntityId,
  view,
} from '../index.ts';

type Item = { __typename: 'Item'; id: string };
type Page = { __typename: 'Page'; id: string; items: Array<Item> };
const detail = view<Page>()({ id: true, items: { items: { node: { id: true } } } });
const request = (id: string) => ({ page: { id, view: detail } });
const setup = (gcOnUnlink = true) =>
  createClient({
    gcBufferCacheOnly: false,
    gcOnUnlink,
    gcReleaseBufferSize: 1,
    roots: { page: clientRoot<Page, 'Page'>('Page') },
    types: [{ fields: { items: { listOf: 'Item' } }, type: 'Page' }, { type: 'Item' }],
  }).registerClientSchema(
    clientSchema({
      roots: { draft: clientQuery.byId('Draft'), state: clientQuery.byId('State') },
      types: {
        Draft: {
          defaults: (id) => ({ id }),
          view: dataView<{ id: string }>('Draft')({ id: true }),
        },
        State: {
          defaults: (id) => ({ id }),
          retainWith: ['Page'],
          view: dataView<{ id: string }>('State')({ id: true }),
        },
      },
    }),
  );

test('a local record follows its same-ID owner through failed reads and the release buffer', async () => {
  const client = setup();
  const active = client.retain(request('a'));
  client.write('State', { id: 'a' }, new Set(['id']));
  client.write('Draft', { id: 'a' }, new Set(['id']));
  client.gc();
  const state = () => client.store.read(toEntityId('State', 'a'));
  expect(state()).toBeDefined();
  active.dispose();
  client.gc();
  expect(state()).toBeDefined();
  client.retain(request('b')).dispose();
  await Promise.resolve();
  expect(state()).toBeUndefined();
  expect(client.store.read(toEntityId('Draft', 'a'))).toBeDefined();
});

test.each([true, false])(
  'collects detached children only on opt-in (%s) and ignores additions and reordering',
  async (enabled) => {
    const client = setup(enabled);
    const write = (id: string, ...ids: Array<string>) =>
      client.write('Page', { id, items: ids.map((id) => ({ id })) }, new Set(['id', 'items.id']));
    const gc = vi.spyOn(client, 'gc');
    const a = client.retain(request('a'));
    const b = client.retain(request('b'));
    write('a', 'x', 'y');
    write('b', 'y');
    write('a', 'x', 'y', 'z');
    write('a', 'z', 'x', 'y');
    await Promise.resolve();
    expect(gc).not.toHaveBeenCalled();
    write('a', 'z');
    await Promise.resolve();
    expect(gc).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(!!client.store.read(toEntityId('Item', 'x'))).toBe(!enabled);
    expect(client.store.read(toEntityId('Item', 'y'))).toBeDefined();
    a.dispose();
    b.dispose();
  },
);

test('cache-only projections stay alive while mounted without evicting a recently opened page', async () => {
  const client = setup();
  client.write('Page', { id: 'a', items: [] }, new Set(['id', 'items.id']));
  client.retain(request('a')).dispose();
  client.write('Page', { id: 'b', items: [] }, new Set(['id', 'items.id']));
  const stop = client.observeRequest(request('b'), { mode: 'cache-only' }).subscribe(() => {});
  client.gc();
  expect(client.store.read(toEntityId('Page', 'b'))).toBeDefined();
  const gc = vi.spyOn(client, 'gc');
  stop();
  await Promise.resolve();
  expect(gc).not.toHaveBeenCalled();
  client.gc();
  expect(client.store.read(toEntityId('Page', 'a'))).toBeDefined();
  expect(client.store.read(toEntityId('Page', 'b'))).toBeUndefined();
});

test('bounds collection during rolling window updates and sweeps the final detached child', async () => {
  vi.useFakeTimers();
  try {
    const client = setup();
    const held = client.retain(request('a'));
    const write = (id: string) =>
      client.write('Page', { id: 'a', items: [{ id }] }, new Set(['id', 'items.id']));
    write('0');
    const gc = vi.spyOn(client, 'gc');
    for (let i = 1; i <= 30; i++) {
      write(String(i));
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(gc).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(gc).toHaveBeenCalledTimes(2);
    expect(client.store.read(toEntityId('Item', '29'))).toBeUndefined();
    expect(client.store.read(toEntityId('Item', '30'))).toBeDefined();
    held.dispose();
  } finally {
    vi.useRealTimers();
  }
});

test('collection follows normalized edges without traversing retained scalar payloads', () => {
  const client = setup();
  const held = client.retain(request('a'));
  const read = vi.fn(() => 'content');
  const payload = {
    get text() {
      return read();
    },
  };
  client.write(
    'Page',
    { id: 'a', items: [{ id: 'x', payload }] },
    new Set(['id', 'items.id', 'items.payload']),
  );
  read.mockClear();
  client.gc();
  expect(client.store.read(toEntityId('Item', 'x'))?.payload).toBe(payload);
  expect(read).not.toHaveBeenCalled();
  held.dispose();
});

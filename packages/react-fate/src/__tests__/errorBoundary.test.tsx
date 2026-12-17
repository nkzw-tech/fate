import type { Transport } from '@nkzw/fate';
/** @vitest-environment happy-dom */
import { act, memo, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { vi, expect, expectTypeOf, test } from 'vite-plus/test';
import {
  clientRoot,
  createClient,
  createHTTPTransport,
  defer,
  errorBoundary,
  FateClient,
  useLiveView,
  useView,
  useViews,
  useListView,
  view,
} from '../index.tsx';
import renderHydrated from './renderHydrated.tsx';
// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;
type User = { __typename: 'User'; friend: User; friends: Array<User>; id: string; name: string };
const Friend = view<User>()({ name: true });
const Parent = view<User>()({ friend: defer(errorBoundary(Friend)) });
test('deferred boundaries resolve to a result and update after a failed field recovers', async () => {
  const client = createClient({
    roots: {},
    transport: createHTTPTransport({
      fetch: async () =>
        Response.json({
          results: [
            {
              data: [{ friend: { id: '2', name: null }, id: '1' }],
              error: { code: 'INTERNAL_ERROR', message: 'unavailable' },
              fieldErrors: [{ message: 'unavailable', path: [0, 'friend', 'name'] }],
              id: '1',
              ok: false,
            },
          ],
          version: 4,
        }),
      live: false,
      url: '/http',
    }),
    types: [{ fields: { friend: { type: 'User' } }, type: 'User' }],
  });
  client.write('User', { id: '1' }, new Set(['id']));
  const parent = client.ref('User', '1', Parent);
  function Content() {
    const { friend } = useView(Parent, parent);
    const result = useView(Friend, friend);
    const [first, empty] = useViews(Friend, [friend, null]);
    expect(first).toEqual(result);
    expectTypeOf(first).toEqualTypeOf<typeof result>();
    expectTypeOf(empty).toEqualTypeOf<null>();
    return first.ok ? first.value.name : first.errors[0].message;
  }
  const host = document.createElement('main');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <FateClient client={client}>
          <Suspense fallback="pending">
            <Content />
          </Suspense>
        </FateClient>,
      ),
    );
    expect(host.textContent).toBe('unavailable');
    await act(async () => client.write('User', { id: '2', name: 'Ada' }, new Set(['name'])));
    expect(host.textContent).toBe('Ada');
  } finally {
    await act(async () => root.unmount());
  }
});

test('a deferred connection exposes a failed result and then its recovered items', async () => {
  const selection = { items: { node: Friend } };
  const Viewer = view<User>()({ friends: defer(errorBoundary(selection)) });
  const client = createClient({
    roots: {},
    transport: createHTTPTransport({
      fetch: async () =>
        Response.json({
          results: [
            {
              data: [{ friends: null, id: '1' }],
              error: { code: 'INTERNAL_ERROR', message: 'offline' },
              fieldErrors: [{ message: 'offline', path: [0, 'friends'] }],
              id: '1',
              ok: false,
            },
          ],
          version: 4,
        }),
      live: false,
      url: '/http',
    }),
    types: [{ fields: { friends: { listOf: 'User' } }, type: 'User' }],
  });
  client.write('User', { id: '1' }, new Set(['id']));
  const viewer = client.ref('User', '1', Viewer);
  function Content() {
    const { friends } = useView(Viewer, viewer);
    const [items] = useListView(selection, friends);
    return items.ok ? items.value.map(({ node }) => node.id).join(',') : items.errors[0].message;
  }
  const host = document.createElement('main');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <FateClient client={client}>
          <Suspense fallback="pending">
            <Content />
          </Suspense>
        </FateClient>,
      ),
    );
    expect(host.textContent).toBe('offline');
    await act(async () =>
      client.write(
        'User',
        { friends: { items: [{ node: { id: '2', name: 'Ada' } }] }, id: '1' },
        new Set(['friends.name']),
      ),
    );
    expect(host.textContent).toBe('2');
  } finally {
    await act(async () => root.unmount());
  }
});

test('deferred live boundaries keep receiving events after a failed field', async () => {
  const subscribeById = vi.fn<NonNullable<Transport['subscribeById']>>(() => () => {});
  const onLiveError = vi.fn();
  const client = createClient({
    onLiveError,
    roots: {},
    transport: { fetchById: async () => [], subscribeById, supportsFieldErrors: true },
    types: [{ fields: { friend: { type: 'User' } }, type: 'User' }],
  });
  client.write('User', { friend: { id: '2', name: 'Ada' }, id: '1' }, new Set(['friend.name']));
  const { data } = await client.readView(Parent, client.ref('User', '1', Parent));
  const host = document.createElement('main');
  function Content() {
    const result = useLiveView(Friend, data.friend);
    return result.ok ? result.value.name : result.errors[0].message;
  }
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <FateClient client={client}>
          <Suspense>
            <Content />
          </Suspense>
        </FateClient>,
      ),
    );
    expect(host.textContent).toBe('Ada');
    const handlers = subscribeById.mock.calls[0][4];
    await act(async () =>
      handlers.onData(
        { id: '2', name: null },
        ['name'],
        [{ message: 'Unavailable', path: ['name'] }],
      ),
    );
    expect(host.textContent).toBe('Unavailable');
    await act(async () => handlers.onData({ id: '2', name: 'Grace' }));
    expect(host.textContent).toBe('Grace');
    expect(onLiveError).not.toHaveBeenCalled();
    expect(subscribeById).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});

test('row boundaries preserve the previous cursor when paging backwards', async () => {
  const selection = { args: { after: 'start', first: 1 }, items: { node: errorBoundary(Friend) } };
  const fetchList = vi.fn<NonNullable<Transport['fetchList']>>().mockResolvedValue({
    items: [{ cursor: 'first', node: { id: '1', name: 'Ada' } }],
    pagination: { hasNext: false, hasPrevious: true, previousCursor: 'first' },
  });
  const roots = { friends: clientRoot<User, 'User'>('User') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: { fetchById: async () => [], fetchList, supportsFieldErrors: true },
    types: [{ type: 'User' }],
  });
  const { friends } = await client.request({ friends: { list: selection } });
  let previous: (() => Promise<void>) | null;
  function List() {
    const [items, , loadPrevious] = useListView(selection, friends);
    previous = loadPrevious;
    return items[0].node.ok ? 'ok' : 'failed';
  }
  const root = createRoot(document.createElement('main'));
  try {
    await act(async () =>
      root.render(
        <FateClient client={client}>
          <List />
        </FateClient>,
      ),
    );
    await act(async () => previous!());
    expect(fetchList.mock.lastCall![2]).toEqual({ before: 'first', last: 1 });
  } finally {
    await act(async () => root.unmount());
  }
});

test.each([true, false])(
  'stable row boundaries recover with a write before hydration %s',
  async (beforeHydration) => {
    const selection = { items: { node: errorBoundary(Friend) } };
    const roots = { friends: clientRoot<User, 'User'>('User') };
    const makeClient = () =>
      createClient<[typeof roots, Record<never, never>]>({
        roots,
        transport: createHTTPTransport({
          fetch: async () =>
            Response.json({
              results: [
                {
                  data: {
                    items: [
                      { node: { id: '1', name: null } },
                      { node: { id: '2', name: 'Grace' } },
                    ],
                  },
                  error: { code: 'INTERNAL_ERROR', message: 'offline' },
                  fieldErrors: [{ message: 'offline', path: ['items', 0, 'node', 'name'] }],
                  id: '1',
                  ok: false,
                },
              ],
              version: 4,
            }),
          live: false,
          url: '/http',
        }),
        types: [{ type: 'User' }],
      });
    const server = makeClient();
    const { friends } = await server.request({ friends: { list: selection } });
    const state = server.dehydrate();
    const browser = makeClient();
    browser.hydrate(state);
    const recover = () => browser.write('User', { id: '1', name: 'Ada' }, new Set(['name']));
    if (beforeHydration) {
      recover();
    }
    const renders = vi.fn();
    const Row = memo(function Row({ node }: { node: (typeof friends.items)[number]['node'] }) {
      renders();
      return <p>{node.ok ? node.value.id : node.errors[0].message}</p>;
    });
    function List() {
      const [items] = useListView({ items: { node: errorBoundary(Friend) } }, friends);
      return items.map(({ node }, index) => <Row key={index} node={node} />);
    }
    const { container, expectServerNodes, render, serverText } = await renderHydrated(
      <FateClient client={server}>
        <List />
      </FateClient>,
      <FateClient client={browser} hydrationState={state}>
        <List />
      </FateClient>,
    );
    expect(serverText).toEqual(['offline', '2']);
    const subscribe = vi.spyOn(browser.store, 'subscribe');
    renders.mockClear();
    await render(
      <FateClient client={browser} hydrationState={state}>
        <List />
      </FateClient>,
    );
    await act(async () => browser.write('User', { id: '2', name: 'Alice' }, new Set(['name'])));
    expect(renders).not.toHaveBeenCalled();
    if (!beforeHydration) {
      expect(container.firstElementChild?.textContent).toBe('offline');
      await act(async () => {
        recover();
      });
      expect(renders).toHaveBeenCalledOnce();
    }
    expect(subscribe).not.toHaveBeenCalled();
    expectServerNodes();
    expect(container.firstElementChild?.textContent).toBe('1');
  },
);

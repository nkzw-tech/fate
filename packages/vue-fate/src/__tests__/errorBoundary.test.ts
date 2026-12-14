/** @vitest-environment happy-dom */
import type { Transport } from '@nkzw/fate';
import { vi, expect, test } from 'vite-plus/test';
import { createApp, h, defineComponent, nextTick } from 'vue';
import {
  createClient,
  createHTTPTransport,
  defer,
  errorBoundary,
  FateClient,
  useLiveView,
  useView,
  view,
} from '../index.ts';
type User = { __typename: 'User'; friend: User; id: string; name: string };
const Friend = view<User>()({ name: true });
const Parent = view<User>()({ friend: defer(errorBoundary(Friend)) });
test('Vue unwraps deferred boundary refs and observes recovery', async () => {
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
          version: 1,
        }),
      live: false,
      url: '/http',
    }),
    types: [{ fields: { friend: { type: 'User' } }, type: 'User' }],
  });
  client.write('User', { id: '1' }, new Set(['id']));
  const { data } = await client.readView(Parent, client.ref('User', '1', Parent));
  let ready!: Promise<unknown>;
  const Content = defineComponent({
    setup() {
      const friend = useView(Friend, data.friend);
      ready = friend.ready();
      return () =>
        h('span', friend.value?.ok ? friend.value.value.name : friend.value?.errors[0].message);
    },
  });
  const host = document.createElement('main');
  const app = createApp({ render: () => h(FateClient, { client }, { default: () => h(Content) }) });
  app.mount(host);
  try {
    await ready;
    await nextTick();
    expect(host.textContent).toBe('unavailable');
    client.write('User', { id: '2', name: 'Ada' }, new Set(['name']));
    await nextTick();
    await nextTick();
    expect(host.textContent).toBe('Ada');
  } finally {
    app.unmount();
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
  const Content = defineComponent({
    setup() {
      const result = useLiveView(Friend, data.friend);
      return () =>
        h('span', result.value?.ok ? result.value.value.name : result.value?.errors[0].message);
    },
  });
  const app = createApp({ render: () => h(FateClient, { client }, { default: () => h(Content) }) });
  try {
    app.mount(host);
    await nextTick();
    expect(host.textContent).toBe('Ada');
    const handlers = subscribeById.mock.calls[0][4];
    handlers.onData(
      { id: '2', name: null },
      ['name'],
      [{ message: 'Unavailable', path: ['name'] }],
    );
    await nextTick();
    await nextTick();
    expect(host.textContent).toBe('Unavailable');
    handlers.onData({ id: '2', name: 'Grace' });
    await nextTick();
    await nextTick();
    expect(host.textContent).toBe('Grace');
    expect(onLiveError).not.toHaveBeenCalled();
    expect(subscribeById).toHaveBeenCalledOnce();
  } finally {
    app.unmount();
  }
});

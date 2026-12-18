import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
type User = { __typename: 'User'; id: string; name: string };
const UserView = view<User>()({ id: true, name: true });
const request = { viewer: { view: UserView } };
const setup = () => {
  const fetchQuery = vi.fn(async () => ({ id: '1', name: 'Ada' }));
  const client = createClient({
    roots: { viewer: clientRoot<User | null, 'User'>('User') },
    transport: { fetchById: vi.fn(async () => []), fetchQuery },
    types: [{ type: 'User' }],
  });
  return { client, fetchQuery };
};
test.each(['before', 'after', 'none'] as const)(
  'new subscriber joins %s wake then original leaves',
  async (join) => {
    const { client, fetchQuery } = setup();
    const pane = client.observeRequest(request, { cancelOnUnsubscribe: true });
    const stop = pane.subscribe(() => {});
    await pane.getSnapshot().refetch();
    const slow = Promise.withResolvers<{ id: string; name: string }>();
    fetchQuery.mockReturnValueOnce(slow.promise);
    const pending = client.request(request, { mode: 'network-only' });
    await vi.waitFor(() => expect(fetchQuery).toHaveBeenCalledTimes(2));
    const other = client.observeRequest(request, { cancelOnUnsubscribe: true });
    const mount = () => other.subscribe(() => {});
    let off = join === 'before' ? mount() : undefined;
    const wake = client.refetchObserved({ policy: 'invalidate', request });
    if (join === 'after') {
      off = mount();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    stop();
    slow.resolve({ id: '1', name: 'stale' });
    await Promise.all([pending, wake]);
    expect.soft(fetchQuery).toHaveBeenCalledTimes(join === 'none' ? 2 : 3);
    if (off) {
      expect(client.peekView(UserView, client.ref('User', '1', UserView))?.data.name).toBe('Ada');
      off();
    }
  },
);

test.each(['match', 'other', 'gap', 'cancel', 'network-only'] as const)(
  'keeps a filtered wake only while an eligible reader remains: %s',
  async (kind) => {
    const { client, fetchQuery } = setup();
    const a = client.observeRequest(request, { meta: 'active' });
    const offA = a.subscribe(() => {});
    const offIdle = client.observeRequest(request, { meta: 'idle' }).subscribe(() => {});
    await a.getSnapshot().refetch();
    const slow = Promise.withResolvers<{ id: string; name: string }>();
    fetchQuery.mockReturnValueOnce(slow.promise);
    const pending = client.request(request, { mode: 'network-only' });
    await vi.waitFor(() => expect(fetchQuery).toHaveBeenCalledTimes(2));
    const wake = client.refetchObserved({
      filter: (reader) => reader.meta === 'active',
      policy: 'invalidate',
      request,
    });
    if (kind === 'gap') {
      offA();
    }
    if (kind === 'cancel') {
      a.cancel();
    }
    const b = client.observeRequest(request, {
      meta: kind === 'other' ? 'idle' : 'active',
      mode: kind === 'network-only' ? 'network-only' : 'cache-first',
    });
    const offB = b.subscribe(() => {});
    await new Promise<void>((resolve) => setImmediate(resolve));
    offA();
    slow.resolve({ id: '1', name: 'stale' });
    await Promise.all([wake, pending]);
    const keep = kind === 'match' || kind === 'network-only';
    expect(fetchQuery).toHaveBeenCalledTimes(keep ? 3 : 2);
    expect(client.peekView(UserView, client.ref('User', '1', UserView))?.data.name).toBe(
      keep ? 'Ada' : 'stale',
    );
    offB();
    offIdle();
  },
);

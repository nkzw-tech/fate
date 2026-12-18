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

test.each([false, true])(
  'shared wake survives the only polling reader leaving: %s',
  async (leave) => {
    const { client, fetchQuery } = setup();
    const a = client.observeRequest(request, { cancelOnUnsubscribe: true });
    const b = client.observeRequest(request, { cancelOnUnsubscribe: true });
    const offA = a.subscribe(() => {});
    const offB = b.subscribe(() => {});
    await Promise.all([a.getSnapshot().refetch(), b.getSnapshot().refetch()]);
    expect(fetchQuery).toHaveBeenCalledTimes(1);
    const slow = Promise.withResolvers<{ id: string; name: string }>();
    fetchQuery.mockReturnValueOnce(slow.promise);
    const poll = a
      .getSnapshot()
      .refetch()
      .catch(() => {});
    await vi.waitFor(() => expect(fetchQuery).toHaveBeenCalledTimes(2));
    const wake = client.refetchObserved({ policy: 'invalidate', request });
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (leave) {
      offA();
    }
    slow.resolve({ id: '1', name: 'stale' });
    await Promise.all([poll, wake]);
    expect.soft(fetchQuery).toHaveBeenCalledTimes(3);
    expect(client.peekView(UserView, client.ref('User', '1', UserView))?.data.name).toBe('Ada');
    offA();
    offB();
  },
);

test.each(['all', 'filtered', 'surviving'])(
  'coalesces a burst and drops released matches: %s',
  async (kind) => {
    const { client, fetchQuery } = setup();
    const a = client.observeRequest(request, { meta: 'a' });
    const b = client.observeRequest(request, { meta: 'b' });
    const offA = a.subscribe(() => {});
    const offB = b.subscribe(() => {});
    await Promise.all([a.getSnapshot().refetch(), b.getSnapshot().refetch()]);
    const slow = Promise.withResolvers<{ id: string; name: string }>();
    fetchQuery.mockReturnValueOnce(slow.promise);
    const poll = a.getSnapshot().refetch();
    await vi.waitFor(() => expect(fetchQuery).toHaveBeenCalledTimes(2));
    const burst = Array.from({ length: 12 }, () =>
      client.refetchObserved({
        filter: (o) => kind !== 'filtered' || o.meta === 'a',
        policy: 'invalidate',
        request,
      }),
    );
    offA();
    if (kind === 'all') {
      offB();
    }
    slow.resolve({ id: '1', name: 'stale' });
    await Promise.all([poll, ...burst]);
    expect(fetchQuery).toHaveBeenCalledTimes(kind === 'surviving' ? 3 : 2);
    offB();
  },
);

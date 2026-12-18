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

test.each([
  ['observer', 'invalidate'],
  ['client', 'invalidate'],
  ['client', 'replace'],
] as const)('existing %s read with %s', async (source, policy) => {
  const { client, fetchQuery } = setup();
  const pane = client.observeRequest(request, { cancelOnUnsubscribe: true });
  const stop = pane.subscribe(() => {});
  await pane.getSnapshot().refetch();
  expect(fetchQuery).toHaveBeenCalledTimes(1);
  const slow = Promise.withResolvers<{ id: string; name: string }>();
  fetchQuery.mockReturnValueOnce(slow.promise);
  const pending =
    source === 'client'
      ? client.request(request, { mode: 'network-only' })
      : pane.getSnapshot().refetch();
  await vi.waitFor(() => expect(fetchQuery).toHaveBeenCalledTimes(2));
  const wake = client.refetchObserved({ policy, request });
  await new Promise<void>((resolve) => setImmediate(resolve));
  slow.resolve({ id: '1', name: 'stale' });
  await Promise.all([pending, wake]);
  expect.soft(fetchQuery).toHaveBeenCalledTimes(3);
  expect(client.peekView(UserView, client.ref('User', '1', UserView))?.data.name).toBe('Ada');
  stop();
});

test.each(['released', 'aborted', 'failed'] as const)(
  'a pending imperative request is independent of a queued wake: %s',
  async (kind) => {
    const { client, fetchQuery } = setup();
    const pane = client.observeRequest(request);
    const stop = pane.subscribe(() => {});
    await pane.getSnapshot().refetch();
    const slow = Promise.withResolvers<{ id: string; name: string }>();
    const controller = new AbortController();
    fetchQuery.mockReturnValueOnce(slow.promise);
    const pending = client.request(request, { mode: 'network-only', signal: controller.signal });
    await vi.waitFor(() => expect(fetchQuery).toHaveBeenCalledTimes(2));
    const wakes = Array.from({ length: 8 }, () => pane.invalidate());
    if (kind === 'released') {
      stop();
      slow.resolve({ id: '1', name: 'still wanted' });
      await pending;
    } else {
      if (kind === 'aborted') {
        controller.abort();
      } else {
        slow.reject(new Error('offline'));
      }
      await expect(pending).rejects.toThrow();
    }
    await Promise.all(wakes);
    expect(fetchQuery).toHaveBeenCalledTimes(kind === 'released' ? 2 : 3);
    slow.resolve({ id: '1', name: 'stale' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(client.peekView(UserView, client.ref('User', '1', UserView))?.data.name).toBe(
      kind === 'released' ? 'still wanted' : 'Ada',
    );
    stop();
  },
);

import { expect, test, vi } from 'vite-plus/test';
import { createClient, type FateClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import { clientRoot } from '../root.ts';
import type { Transport } from '../transport.ts';
import { view } from '../view.ts';

/**
 * Proposal: `client.onOperation(listener)` reports every operation the client
 * performs, so apps can drive loading UI, telemetry and activity indicators
 * without parsing fate's private request body or wrapping `client.transport`.
 *
 * Nothing like this exists yet, so the shape below is a sketch and these tests
 * reach the method through a cast. Each `test.fails` fails today because
 * `client.onOperation` is not a function.
 */
type OperationKind = 'byId' | 'list' | 'mutation' | 'query' | 'subscription';

type ObservedOperation = Readonly<{
  /** Set once the operation settles. */
  endedAt?: number;
  error?: unknown;
  /** Stable per operation, so a listener can pair the pending and settled reports. */
  id: string;
  kind: OperationKind;
  /** Root, list or mutation name; the type name for by-id fetches. */
  name: string;
  select: ReadonlyArray<string>;
  source: 'cache' | 'network';
  startedAt: number;
  status: 'error' | 'pending' | 'success';
  type: string;
}>;

type OperationObservable = {
  onOperation(listener: (operation: ObservedOperation) => void): () => void;
};

const observe = (client: FateClient<any, any, any>) => {
  const operations: Array<ObservedOperation> = [];
  const unsubscribe = (client as FateClient<any, any, any> & OperationObservable).onOperation(
    (operation) => {
      operations.push(operation);
    },
  );
  return { operations, unsubscribe };
};

type Profile = { __typename: 'Profile'; bio: string; id: string; name: string };
const ProfileView = view<Profile>()({ bio: true, id: true, name: true });

const createProfileClient = (fetchQuery: NonNullable<Transport['fetchQuery']>) =>
  createClient({
    roots: { profile: clientRoot<Profile, 'Profile'>('Profile') },
    transport: { fetchById: async () => [], fetchQuery },
    types: [{ type: 'Profile' }],
  });

test('today, only a wrapped transport sees operations, and it misses cache-served reads', async () => {
  // fate-devtools wraps the client's private `transport` in a Proxy; apps wrap
  // `fetch` and parse fate's private request body. Either way the hook sits at
  // the transport, which is all this mock observes.
  const fetchQuery = vi.fn(async (_proc: string, _select: Iterable<string>) => ({
    bio: 'Bio',
    id: '1',
    name: 'Ada',
  }));
  const client = createProfileClient(fetchQuery);

  await client.request({ profile: { view: ProfileView } });
  await client.request({ profile: { view: ProfileView } });

  // The transport sees one call with the root name. It has no record type, no
  // operation kind, and no trace of the second request, which the cache answered.
  expect(fetchQuery.mock.calls.map(([proc]) => proc)).toEqual(['profile']);
});

test.fails('reports a network query when it starts and when it settles', async () => {
  const client = createProfileClient(async () => ({ bio: 'Bio', id: '1', name: 'Ada' }));
  const { operations } = observe(client);

  await client.request({ profile: { view: ProfileView } });

  expect(operations).toHaveLength(2);
  const [pending, settled] = operations;
  expect(pending).toMatchObject({
    kind: 'query',
    name: 'profile',
    source: 'network',
    status: 'pending',
    type: 'Profile',
  });
  expect([...pending.select].sort()).toEqual(['bio', 'id', 'name']);
  expect(pending.endedAt).toBeUndefined();
  expect(settled).toMatchObject({ id: pending.id, status: 'success' });
  expect(settled.endedAt).toBeGreaterThanOrEqual(settled.startedAt);
});

test.fails('reports a failed operation with its error', async () => {
  const failure = new Error('Network down');
  const client = createProfileClient(async () => {
    throw failure;
  });
  const { operations } = observe(client);

  await expect(client.request({ profile: { view: ProfileView } })).rejects.toBe(failure);

  expect(operations.at(-1)).toMatchObject({
    error: failure,
    kind: 'query',
    status: 'error',
    type: 'Profile',
  });
});

test.fails('reports reads the cache answered without a network round trip', async () => {
  const fetchQuery = vi.fn(async () => ({ bio: 'Bio', id: '1', name: 'Ada' }));
  const client = createProfileClient(fetchQuery);
  await client.request({ profile: { view: ProfileView } });
  const { operations } = observe(client);

  await client.request({ profile: { view: ProfileView } });

  expect(fetchQuery).toHaveBeenCalledTimes(1);
  expect(operations.at(-1)).toMatchObject({
    kind: 'query',
    name: 'profile',
    source: 'cache',
    status: 'success',
    type: 'Profile',
  });
});

test.fails('reports mutations with their name and result type', async () => {
  type Note = { __typename: 'Note'; id: string; title: string };
  const input = { id: '1', title: 'Updated' };
  const mutations = { edit: mutation<Note, typeof input, Note>('Note') };
  const roots = {};
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: {
      fetchById: async () => [],
      // @ts-expect-error The mock returns a concrete Note; the transport method is generic.
      mutate: async () => ({ ...input, __typename: 'Note' }),
    },
    types: [{ type: 'Note' }],
  });
  const { operations } = observe(client);

  await client.mutations.edit({ input });

  expect(operations.map(({ kind, name, status, type }) => ({ kind, name, status, type }))).toEqual([
    { kind: 'mutation', name: 'edit', status: 'pending', type: 'Note' },
    { kind: 'mutation', name: 'edit', status: 'success', type: 'Note' },
  ]);
});

test.fails('stops reporting after unsubscribe', async () => {
  const client = createProfileClient(async () => ({ bio: 'Bio', id: '1', name: 'Ada' }));
  const { operations, unsubscribe } = observe(client);

  await client.request({ profile: { view: ProfileView } });
  const reported = operations.length;
  expect(reported).toBeGreaterThan(0);

  unsubscribe();
  await client.request({ profile: { view: ProfileView } }, { mode: 'network-only' });

  expect(operations).toHaveLength(reported);
});

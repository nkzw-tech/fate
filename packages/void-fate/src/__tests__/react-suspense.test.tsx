/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, mutation, type Persistence, view } from '@nkzw/fate';
import { act, Activity, startTransition, StrictMode, Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FateClient, useFateClient, useLiveView, useRequest, useView } from 'react-fate';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { VoidFateClient, type VoidFatePersistenceOptions } from '../react.tsx';
import { memoryStorage } from './memoryStorage.ts';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; id: string; title: string };
type ClientOptions = Readonly<{ persistence?: Persistence; userId?: string }>;

const PostView = view<Post>()({ id: true, title: true });
const mutations = { edit: mutation<Post, { id: string }, Post>('Post') };
const roots = { post: clientRoot<Post, 'Post'>('Post') };

const listeners = new Map<string, (post: Omit<Post, '__typename'>) => void>();
let details: PromiseWithResolvers<Array<unknown>>;
let liveEvents: Array<string>;

const createTestClient = ({ persistence, userId }: ClientOptions) =>
  createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence,
    roots,
    transport: {
      closeLiveSubscriptions: () => {
        liveEvents.push(`close stream of user ${userId}`);
      },
      fetchById: async (_type, [id]) =>
        id === 'details' ? details.promise : [{ id, title: 'First' }],
      mutateDurably: async () => {
        throw new Error('Offline');
      },
      subscribeById: (_type, id, _select, _args, { onData }) => {
        const listener = (post: Omit<Post, '__typename'>) => onData(post, ['title']);
        listeners.set(String(id), listener);
        liveEvents.push(`subscribe user ${userId}`);
        return () => {
          liveEvents.push(`unsubscribe user ${userId}`);
          if (listeners.get(String(id)) === listener) {
            listeners.delete(String(id));
          }
        };
      },
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

vi.mock('react-fate/client', () => ({
  createFateClient: (options: ClientOptions) => createTestClient(options),
}));
vi.mock('@void/react', () => ({
  useRouter: () => ({ prefetchSignal: undefined, url: new URL('https://example.com/') }),
}));

const usePost = (id: string) => {
  const request = { post: { id, view: PostView } };
  return useRequest<typeof request, typeof roots>(request).post;
};

const LivePost = () => <h1>{useLiveView(PostView, usePost('live')).title}</h1>;
const Details = () => <p>{useView(PostView, usePost('details')).title}</p>;

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement('div');
  root = createRoot(container);
  details = Promise.withResolvers();
  liveEvents = [];
  listeners.clear();
});

afterEach(() => act(() => root.unmount()));

const text = (selector: string) => container.querySelector(selector)?.textContent;
const publish = (title: string) => act(async () => listeners.get('live')?.({ id: 'live', title }));

type Setup = Readonly<{
  /** Where the nearest `Suspense` boundary above the suspending content is. */
  boundary: 'above the provider' | 'inside the provider';
  persistence?: VoidFatePersistenceOptions;
  plain?: boolean;
  strict?: boolean;
  transition?: boolean;
}>;

/** Renders a page like Void's router does, with a boundary above the app's layout. */
const renderPage = async ({ boundary, persistence, plain, strict, transition }: Setup) => {
  let client: ReturnType<typeof createTestClient>;
  let open: () => void;
  const Page = () => {
    const [isOpen, setOpen] = useState(false);
    client = useFateClient<any>() as typeof client;
    open = () => setOpen(true);
    const content = isOpen && <Details />;
    return (
      <>
        <LivePost />
        {boundary === 'inside the provider' ? (
          <Suspense fallback="Loading">{content}</Suspense>
        ) : (
          content
        )}
      </>
    );
  };
  const page = (
    <Suspense fallback="Loading">
      {plain ? (
        <FateClient client={createTestClient({ userId: '1' })}>
          <Page />
        </FateClient>
      ) : (
        <VoidFateClient persistence={persistence} userId="1">
          <Page />
        </VoidFateClient>
      )}
    </Suspense>
  );
  await act(async () => root.render(strict ? <StrictMode>{page}</StrictMode> : page));
  await act(() => vi.waitFor(() => expect(text('h1')).toBe('First')));

  const openDetails = async () => {
    await act(async () => (transition ? startTransition(open) : open()));
    expect(container.textContent?.includes('Loading')).toBe(!transition);
    await act(async () => details.resolve([{ id: 'details', title: 'Details' }]));
    await act(() => vi.waitFor(() => expect(text('p')).toBe('Details')));
    expect(container.textContent).not.toContain('Loading');
  };
  return { client: client!, openDetails };
};

const expectLiveViewToKeepUpdating = async (setup: Setup) => {
  const { openDetails } = await renderPage(setup);
  await publish('Before');
  expect(text('h1')).toBe('Before');
  await openDetails();
  await publish('After');
  expect(text('h1')).toBe('After');
};

const expectMutationToStayQueued = async (setup: Setup) => {
  const { client, openDetails } = await renderPage({
    ...setup,
    persistence: { online: () => false, storage: memoryStorage() },
  });
  const settled = vi.fn();
  await act(async () => {
    const pending = client.mutations.edit({
      input: { id: 'live' },
      optimistic: { title: 'Draft' },
    });
    pending.then(settled, settled);
    await pending.locallyPersisted;
  });
  await openDetails();
  await act(() => vi.waitFor(() => expect(text('h1')).toBe('Draft')));
  expect(client.persistence?.getSnapshot().mutations).toMatchObject([{ status: 'queued' }]);
  expect(settled.mock.calls).toEqual([]);
};

// When a visible tree suspends, React runs its layout effect cleanups but keeps its other effects
// mounted. `VoidFateClient` ends the session in a layout effect cleanup, and the hooks below it
// never learn that their subscriptions are gone.
test.fails('a live view keeps updating after content suspends above VoidFateClient', () =>
  expectLiveViewToKeepUpdating({ boundary: 'above the provider' }));

test.fails('a queued mutation stays pending when content suspends above VoidFateClient', () =>
  expectMutationToStayQueued({ boundary: 'above the provider' }));

// In development, Strict Mode replays every effect below a boundary when it reveals its content.
// That subscribes live views again, but it also runs the cleanup of a passive effect.
test('Strict Mode subscribes a live view again after content suspends above VoidFateClient', () =>
  expectLiveViewToKeepUpdating({ boundary: 'above the provider', strict: true }));

test.fails('a queued mutation stays pending in Strict Mode when content suspends above VoidFateClient', () =>
  expectMutationToStayQueued({ boundary: 'above the provider', strict: true }));

const workingSetups: ReadonlyArray<[string, Setup]> = [
  ['in a boundary inside VoidFateClient', { boundary: 'inside the provider' }],
  [
    'in a boundary inside VoidFateClient in Strict Mode',
    { boundary: 'inside the provider', strict: true },
  ],
  ['in a transition', { boundary: 'above the provider', transition: true }],
];

test.each([
  ...workingSetups,
  ['above a plain FateClient', { boundary: 'above the provider', plain: true }] as const,
])('a live view keeps updating after content suspends %s', (_name, setup) =>
  expectLiveViewToKeepUpdating(setup),
);

test.each(workingSetups)(
  'a queued mutation stays pending when content suspends %s',
  (_name, setup) => expectMutationToStayQueued(setup),
);

const renderUser = (userId: string) =>
  act(async () =>
    root.render(
      <Suspense fallback="Loading">
        <VoidFateClient userId={userId}>
          <LivePost />
        </VoidFateClient>
      </Suspense>,
    ),
  );

test('switching users closes the previous stream before its views unsubscribe', async () => {
  await renderUser('1');
  expect(liveEvents).toEqual(['subscribe user 1']);
  liveEvents = [];
  await renderUser('2');
  expect(text('h1')).toBe('First');
  // Unsubscribing on an open stream would send a request with the next user's cookie.
  expect(liveEvents.filter((event) => event.endsWith('user 1'))).toEqual([
    'close stream of user 1',
    'unsubscribe user 1',
  ]);
  await publish('Second');
  expect(text('h1')).toBe('Second');
});

const renderActivity = (mode: 'hidden' | 'visible') =>
  act(async () =>
    root.render(
      <Suspense fallback="Loading">
        <Activity mode={mode}>
          <VoidFateClient userId="1">
            <LivePost />
          </VoidFateClient>
        </Activity>
      </Suspense>,
    ),
  );

test('a live view stops updating while an Activity hides it and resumes when revealed', async () => {
  await renderActivity('visible');
  await renderActivity('hidden');
  expect(listeners.size).toBe(0);
  await renderActivity('visible');
  await publish('Revealed');
  expect(text('h1')).toBe('Revealed');
});

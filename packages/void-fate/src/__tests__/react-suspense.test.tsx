/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, mutation, type Persistence, view } from '@nkzw/fate';
import { act, Activity, Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useLiveView, useRequest, useView } from 'react-fate';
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

let client: ReturnType<typeof createTestClient>;
vi.mock('react-fate/client', () => ({
  createFateClient: (options: ClientOptions) => {
    client = createTestClient(options);
    return client;
  },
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

const renderPage = async (persistence?: VoidFatePersistenceOptions) => {
  let open: () => void;
  const Page = () => {
    const [isOpen, setOpen] = useState(false);
    open = () => setOpen(true);
    return (
      <>
        <LivePost />
        {isOpen && <Details />}
      </>
    );
  };
  await act(async () =>
    root.render(
      <Suspense fallback="Loading">
        <VoidFateClient persistence={persistence} userId="1">
          <Page />
        </VoidFateClient>
      </Suspense>,
    ),
  );
  expect(text('h1')).toBe('First');
  return async () => {
    await act(async () => open());
    expect(container.textContent).toContain('Loading');
    await act(async () => details.resolve([{ id: 'details', title: 'Details' }]));
    expect(text('p')).toBe('Details');
  };
};

test('a live view keeps updating after content suspends above VoidFateClient', async () => {
  const openDetails = await renderPage();
  await publish('Before');
  expect(text('h1')).toBe('Before');
  await openDetails();
  await publish('After');
  expect(text('h1')).toBe('After');
});

test('a queued mutation stays pending when content suspends above VoidFateClient', async () => {
  const openDetails = await renderPage({ online: () => false, storage: memoryStorage() });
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
  expect(text('h1')).toBe('Draft');
  expect(client.persistence?.getSnapshot().mutations).toMatchObject([{ status: 'queued' }]);
  expect(settled).not.toHaveBeenCalled();
});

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

test('a session change disconnects the old queue and stream while the next page loads', async () => {
  const persistence = { online: () => false, storage: memoryStorage() };
  const render = (userId: string) =>
    act(async () =>
      root.render(
        <VoidFateClient persistence={persistence} userId={userId}>
          <Suspense fallback="Loading">{userId === '1' ? <LivePost /> : <Details />}</Suspense>
        </VoidFateClient>,
      ),
    );

  await render('1');
  const disconnected = vi.fn();
  await act(async () => {
    const pending = client.mutations.edit({ input: { id: 'live' } });
    void pending.catch(disconnected);
    await pending.locallyPersisted;
  });
  expect(disconnected).not.toHaveBeenCalled();
  await render('2');
  expect(container.textContent).toContain('Loading');
  expect(liveEvents).toContain('close stream of user 1');
  expect(listeners.size).toBe(0);
  expect(disconnected.mock.calls[0]?.[0]).toMatchObject({
    message: expect.stringContaining('disconnected'),
  });
  await act(async () => details.resolve([{ id: 'details', title: 'Details' }]));
  expect(text('p')).toBe('Details');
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

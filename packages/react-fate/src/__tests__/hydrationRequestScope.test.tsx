/**
 * @vitest-environment happy-dom
 */

import { clientRoot, clientValueRoot, ConnectionTag, createClient, view } from '@nkzw/fate';
import { act, Activity, StrictMode, Suspense } from 'react';
import { expect, test, vi } from 'vite-plus/test';
import { FateClient, useRequest } from '../index.tsx';
import renderHydrated from './renderHydrated.tsx';

type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ id: true, title: true });
const roots = { posts: clientRoot('Post') };
const types = [{ fields: { title: 'scalar' }, type: 'Post' }] as const;
const requestFor = (filter: string) => ({ posts: { args: { filter }, list: PostView } }) as const;

type Client = ReturnType<typeof createClient<[typeof roots, Record<never, never>]>>;
type Posts = ReadonlyArray<unknown> & { [ConnectionTag]?: { args?: unknown } };

const createPostClient = (items: Array<Post>) =>
  createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: {
      fetchById: vi.fn(),
      fetchList: vi.fn(async () => ({
        items: items.map((node) => ({ cursor: node.id, node })),
        pagination: { hasNext: false, hasPrevious: false },
      })),
    },
    types,
  });

const hydrate = async (items: Array<Post>) => {
  let latest: { posts: Posts } | undefined;

  function Posts({ filter }: { filter: string }) {
    latest = useRequest(requestFor(filter)) as { posts: Posts };
    return <p>{latest.posts.length}</p>;
  }

  const server = createPostClient(items);
  await server.request(requestFor('a'));
  const snapshot = server.dehydrate();
  const app = (client: Client, filter = 'a') => (
    <FateClient client={client} hydrationState={snapshot}>
      <Suspense fallback={null}>
        <Posts filter={filter} />
      </Suspense>
    </FateClient>
  );
  const browser = createPostClient(items);
  browser.hydrate(snapshot);
  const { render } = await renderHydrated(app(server), app(browser));
  return {
    browser,
    posts: () => latest!.posts,
    render: (client: Client, filter?: string) => render(app(client, filter)),
    snapshot,
  };
};

test.each(['collected', 'pending'])(
  'reconnects a hydrated Activity with a %s request',
  async (scenario) => {
    const post: Post = { __typename: 'Post', id: 'p1', title: 'One' };
    const server = createPostClient([post]);
    await server.request(requestFor('a'));
    const snapshot = server.dehydrate();
    const data = {
      items: [{ cursor: post.id, node: post }],
      pagination: { hasNext: false, hasPrevious: false },
    };
    const pending = Promise.withResolvers<typeof data>();
    const fetchList = vi.fn(async () => (scenario === 'pending' ? pending.promise : data));
    const browser = createClient<[typeof roots, Record<never, never>]>({
      gcReleaseBufferSize: scenario === 'pending' ? 10 : 0,
      roots,
      transport: { fetchById: vi.fn(), fetchList },
      types,
    });
    browser.hydrate(snapshot);
    const renders: Array<number> = [];
    function Posts() {
      const { posts } = useRequest(requestFor('a'), { mode: 'network-only' });
      renders.push(posts.length);
      return <p>{posts.length}</p>;
    }
    const app = (client: Client, mode: 'visible' | 'hidden') => (
      <StrictMode>
        <FateClient client={client} hydrationState={snapshot}>
          <Suspense fallback="Loading">
            <Activity mode={mode}>
              <Posts />
            </Activity>
          </Suspense>
        </FateClient>
      </StrictMode>
    );
    const { container, render } = await renderHydrated(
      app(server, 'visible'),
      app(browser, 'visible'),
    );
    expect(fetchList).toHaveBeenCalledTimes(1);
    await render(app(browser, 'hidden'));
    await render(app(browser, 'visible'));
    expect(container.textContent).toBe('1');
    expect(renders).not.toContain(0);
    if (scenario === 'pending') {
      expect(fetchList).toHaveBeenCalledTimes(1);
      await expect(async () => {
        await act(async () => pending.reject(new Error('Refresh failed')));
      }).rejects.toThrow('Refresh failed');
    } else {
      expect(fetchList).toHaveBeenCalledTimes(2);
    }
  },
);

test('does not hold the hydrated result after the request changes', async () => {
  const { browser, posts, render } = await hydrate([]);
  expect(posts()[ConnectionTag]?.args).toEqual({ filter: 'a' });
  await render(browser, 'b');
  expect(posts()).toEqual([]);
  expect(posts()[ConnectionTag]?.args).toEqual({ filter: 'b' });
});

test('does not hold the hydrated result after the client changes', async () => {
  const post: Post = { __typename: 'Post', id: 'p1', title: 'One' };
  const { posts, render, snapshot } = await hydrate([post]);
  const other = createPostClient([post]);
  other.hydrate(snapshot);
  await render(other);
  expect(posts()).toHaveLength(1);
  expect(() => other['resolveMutationList'](posts(), 'Removal')).not.toThrow();
});

type Settings = { theme: string };
const settingsRoots = { settings: clientValueRoot<Settings>() };
const settingsRequest = (version: number) =>
  ({ settings: { args: { version }, value: true } }) as const;

// Every version returns equal data without tags, so only the scope tells them apart.
const createSettingsClient = () =>
  createClient<[typeof settingsRoots, Record<never, never>]>({
    roots: settingsRoots,
    transport: { fetchById: vi.fn(), fetchQuery: vi.fn(async () => ({ theme: 'dark' })) },
  });

const hydrateSettings = async () => {
  let latestSettings: object | undefined;

  function SettingsTheme({ mode, version }: { mode?: 'cache-only'; version: number }) {
    const result = useRequest<ReturnType<typeof settingsRequest>, typeof settingsRoots>(
      settingsRequest(version),
      { mode },
    );
    latestSettings = result;
    return <p>{result?.settings.theme}</p>;
  }

  const server = createSettingsClient();
  await server.request(settingsRequest(1));
  await server.request(settingsRequest(2));
  const snapshot = server.dehydrate();
  const app = (
    client: ReturnType<typeof createSettingsClient>,
    version = 1,
    mode?: 'cache-only',
  ) => (
    <FateClient client={client} hydrationState={snapshot}>
      <Suspense fallback={null}>
        <SettingsTheme mode={mode} version={version} />
      </Suspense>
    </FateClient>
  );
  const browser = createSettingsClient();
  browser.hydrate(snapshot);
  const { render } = await renderHydrated(app(server), app(browser));
  const hydrated = latestSettings;
  expect(hydrated).toEqual({ settings: { theme: 'dark' } });
  return {
    hydrated,
    latest: () => latestSettings,
    render: (version: number, mode?: 'cache-only') => render(app(browser, version, mode)),
  };
};

test('does not hold the hydrated result for another request with the same data', async () => {
  const { hydrated, latest, render } = await hydrateSettings();
  await render(2);
  expect(latest()).toEqual(hydrated);
  expect(latest()).not.toBe(hydrated);
});

test('does not hold the hydrated result after the mode changes', async () => {
  const { hydrated, latest, render } = await hydrateSettings();
  await render(1, 'cache-only');
  expect(latest()).toEqual(hydrated);
  expect(latest()).not.toBe(hydrated);
});

/**
 * @vitest-environment happy-dom
 */

import { clientRoot, clientValueRoot, ConnectionTag, createClient, view } from '@nkzw/fate';
import { act, Suspense } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, test, vi } from 'vite-plus/test';
import { FateClient, useRequest } from '../index.tsx';

// @ts-expect-error React act environment flag.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ id: true, title: true });
const roots = { posts: clientRoot('Post') };
const types = [{ fields: { title: 'scalar' }, type: 'Post' }] as const;
const requestFor = (filter: string) => ({ posts: { args: { filter }, list: PostView } }) as const;

type Client = ReturnType<typeof createClient<[typeof roots, Record<never, never>]>>;
type Posts = ReadonlyArray<unknown> & { [ConnectionTag]?: { args?: unknown } };

let latest: { posts: Posts } | undefined;

function Posts({ filter }: { filter: string }) {
  latest = useRequest(requestFor(filter)) as { posts: Posts };
  return <p>{latest.posts.length}</p>;
}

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
  const container = document.createElement('div');
  container.innerHTML = renderToString(app(server));
  const browser = createPostClient(items);
  browser.hydrate(snapshot);
  const onRecoverableError = vi.fn();
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(container, app(browser), { onRecoverableError });
  });
  expect(onRecoverableError).not.toHaveBeenCalled();
  return {
    browser,
    render: (client: Client, filter?: string) => act(async () => root!.render(app(client, filter))),
    snapshot,
    unmount: () => act(async () => root?.unmount()),
  };
};

test('does not hold the hydrated result after the request changes', async () => {
  const { browser, render, unmount } = await hydrate([]);
  try {
    expect(latest?.posts[ConnectionTag]?.args).toEqual({ filter: 'a' });
    await render(browser, 'b');
    expect(latest?.posts).toEqual([]);
    expect(latest?.posts[ConnectionTag]?.args).toEqual({ filter: 'b' });
  } finally {
    await unmount();
  }
});

test('does not hold the hydrated result after the client changes', async () => {
  const post: Post = { __typename: 'Post', id: 'p1', title: 'One' };
  const { render, snapshot, unmount } = await hydrate([post]);
  try {
    const other = createPostClient([post]);
    other.hydrate(snapshot);
    await render(other);
    expect(latest?.posts).toHaveLength(1);
    expect(() => other['resolveMutationList'](latest!.posts, 'Removal')).not.toThrow();
  } finally {
    await unmount();
  }
});

type Settings = { theme: string };
const settingsRoots = { settings: clientValueRoot<Settings>() };
const settingsRequest = (version: number) =>
  ({ settings: { args: { version }, value: true } }) as const;

let latestSettings: object | undefined;

function SettingsTheme({ mode, version }: { mode?: 'cache-only'; version: number }) {
  const result = useRequest<ReturnType<typeof settingsRequest>, typeof settingsRoots>(
    settingsRequest(version),
    { mode },
  );
  latestSettings = result;
  return <p>{result?.settings.theme}</p>;
}

// Every version returns equal data without tags, so only the scope tells them apart.
const createSettingsClient = () =>
  createClient<[typeof settingsRoots, Record<never, never>]>({
    roots: settingsRoots,
    transport: { fetchById: vi.fn(), fetchQuery: vi.fn(async () => ({ theme: 'dark' })) },
  });

const hydrateSettings = async () => {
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
  const container = document.createElement('div');
  container.innerHTML = renderToString(app(server));
  const browser = createSettingsClient();
  browser.hydrate(snapshot);
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(container, app(browser));
  });
  const hydrated = latestSettings;
  expect(hydrated).toEqual({ settings: { theme: 'dark' } });
  return {
    hydrated,
    render: (version: number, mode?: 'cache-only') =>
      act(async () => root!.render(app(browser, version, mode))),
    unmount: () => act(async () => root?.unmount()),
  };
};

test('does not hold the hydrated result for another request with the same data', async () => {
  const { hydrated, render, unmount } = await hydrateSettings();
  try {
    await render(2);
    expect(latestSettings).toEqual(hydrated);
    expect(latestSettings).not.toBe(hydrated);
  } finally {
    await unmount();
  }
});

test('does not hold the hydrated result after the mode changes', async () => {
  const { hydrated, render, unmount } = await hydrateSettings();
  try {
    await render(1, 'cache-only');
    expect(latestSettings).toEqual(hydrated);
    expect(latestSettings).not.toBe(hydrated);
  } finally {
    await unmount();
  }
});

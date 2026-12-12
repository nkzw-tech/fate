/**
 * @vitest-environment happy-dom
 */

import { clientRoot, clientValueRoot, createClient, view, type ViewRef } from '@nkzw/fate';
import { act, memo, Suspense, use } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, test, vi } from 'vite-plus/test';
import { FateClient, useRequest, useView } from '../index.tsx';

// @ts-expect-error React act environment flag.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; createdAt: Date; id: string; title: string };
type Settings = { tags: Array<string>; theme: string };

const PostView = view<Post>()({ createdAt: true, id: true, title: true });
const PostConnectionView = {
  items: { cursor: true, node: PostView },
  pagination: { hasNext: true, nextCursor: true },
} as const;
const roots = {
  feed: clientRoot('Post'),
  posts: clientRoot('Post'),
  settings: clientValueRoot<Settings>(),
};
const types = [{ fields: { createdAt: 'scalar', title: 'scalar' }, type: 'Post' }] as const;
const request = {
  feed: { args: { first: 1 }, list: PostConnectionView },
  posts: { ids: ['post'], view: PostView },
  settings: { value: true },
} as const;

const post = { __typename: 'Post', createdAt: new Date(0), id: 'post', title: 'Title' };

// Stands in for boundaries whose code or streamed HTML is not ready yet.
let gate: Promise<void> | null = null;
const useGate = () => {
  if (gate) {
    use(gate);
  }
};

function PostTitle({ post }: { post: ViewRef<'Post'> }) {
  useGate();
  const { createdAt, title } = useView(PostView, post);
  return (
    <span>
      {title} {createdAt.toISOString()}
    </span>
  );
}

function SettingsTheme({ settings }: { settings: Settings }) {
  useGate();
  return (
    <span>
      {settings.theme} {settings.tags.join(',')}
    </span>
  );
}

type Result = Readonly<{
  feed: { items: ReadonlyArray<{ node: ViewRef<'Post'> }> };
  posts: ReadonlyArray<ViewRef<'Post'>>;
  settings: Settings;
}>;

function Page({ result }: { result: Result }) {
  return (
    <main>
      <Suspense fallback={null}>
        <PostTitle post={result.posts[0]} />
      </Suspense>
      <Suspense fallback={null}>
        <PostTitle post={result.feed.items[0].node} />
      </Suspense>
      <Suspense fallback={null}>
        <SettingsTheme settings={result.settings} />
      </Suspense>
    </main>
  );
}

const Memoized = memo(Page);

const results = new Set<object>();

function Parent({ memoized }: { memoized: boolean }) {
  const Panel = memoized ? Memoized : Page;
  const result: Result = useRequest(request);
  results.add(result);
  return <Panel result={result} />;
}

const setup = async (memoized = false) => {
  const server = createClient({
    roots,
    transport: {
      fetchById: vi.fn(async () => [post]),
      fetchList: vi.fn(async () => ({
        items: [{ cursor: 'cursor', node: post }],
        pagination: { hasNext: false, hasPrevious: false },
      })),
      fetchQuery: vi.fn(async () => ({ tags: ['a', 'b'], theme: 'dark' })),
    },
    types,
  });
  await server.request(request);
  const snapshot = server.dehydrate();
  const container = document.createElement('div');
  container.innerHTML = renderToString(
    <FateClient client={server}>
      <Parent memoized={memoized} />
    </FateClient>,
  );
  const nodes = [...container.querySelectorAll('span')];
  const fetch = vi.fn();
  const browser = createClient({
    roots,
    transport: { fetchById: fetch, fetchList: fetch, fetchQuery: fetch },
    types,
  });
  browser.hydrate(snapshot);
  results.clear();
  const ready = Promise.withResolvers<void>();
  gate = ready.promise;
  const onRecoverableError = vi.fn();
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(
      container,
      <FateClient client={browser} hydrationState={snapshot}>
        <Parent memoized={memoized} />
      </FateClient>,
      { onRecoverableError },
    );
  });
  await act(async () => ready.resolve());
  return {
    browser,
    container,
    dispose: async () => {
      gate = null;
      await act(async () => root?.unmount());
    },
    fetch,
    nodes,
    onRecoverableError,
  };
};

test.each([true, false])(
  'keeps nodes, list and value roots stable when hydration ends (memoized %s)',
  async (memoized) => {
    const { container, dispose, fetch, nodes, onRecoverableError } = await setup(memoized);
    try {
      expect(nodes.map((node) => node.textContent)).toEqual([
        'Title 1970-01-01T00:00:00.000Z',
        'Title 1970-01-01T00:00:00.000Z',
        'dark a,b',
      ]);
      expect(onRecoverableError).not.toHaveBeenCalled();
      [...container.querySelectorAll('span')].forEach((node, index) =>
        expect(node).toBe(nodes[index]),
      );
      expect(results.size).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await dispose();
    }
  },
);

test('shows a changed date written right after hydration', async () => {
  const { browser, container, dispose, onRecoverableError } = await setup();
  try {
    await act(async () => {
      browser.write(
        'Post',
        { __typename: 'Post', createdAt: new Date(1000), id: 'post' },
        new Set(['createdAt']),
      );
    });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container.querySelector('span')?.textContent).toBe('Title 1970-01-01T00:00:01.000Z');
  } finally {
    await dispose();
  }
});

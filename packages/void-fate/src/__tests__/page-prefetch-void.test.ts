/**
 * @vitest-environment node
 */

// Runs `FatePage`'s mode choice and `void-fate/prefetch-context` against
// Void's real client router. Skipped until the installed `void` has
// `router.isPrefetched()` (voidzero-dev/void#1169).
// TODO: Bump the `void` devDependency to that release so this runs in CI.

import { clientRoot, createClient, view } from '@nkzw/fate';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { createRouterFacade, createVoidRouter, ssrProxy, type VoidRouter } from 'void/pages-client';
import { setActiveVoidFateClient } from '../active-client.ts';
import { type FatePageRouter, getVoidFatePageMode } from '../page.ts';
import voidFatePrefetchContext, { type VoidFatePrefetchContext } from '../prefetch-context.ts';

type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ id: true, title: true });
const postRequest = (id: string) => ({ post: { id, view: PostView } }) as const;
const fetchById = vi.fn(async (_type: string, ids: ReadonlyArray<string | number>) =>
  ids.map((id) => ({ __typename: 'Post', id: String(id), title: `Post ${id}` })),
);

function stubBrowser() {
  vi.stubGlobal('document', {
    body: { replaceChildren: vi.fn() },
    createElement: vi.fn(() => ({ appendChild: vi.fn(), style: {} })),
    getElementById: vi.fn((id: string) =>
      id === '__VOID_PAGE_DATA__'
        ? { textContent: JSON.stringify({ component: 'home', props: {} }) }
        : id === 'app'
          ? { getAttribute: () => null }
          : null,
    ),
    head: { appendChild: vi.fn(), querySelector: () => null, querySelectorAll: () => [] },
    querySelector: () => null,
  });
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    location: { hash: '', origin: 'http://localhost', pathname: '/', search: '' },
    scrollTo: vi.fn(),
    scrollX: 0,
    scrollY: 0,
  });
  vi.stubGlobal('history', {
    pushState: vi.fn(),
    replaceState: vi.fn(),
    scrollRestoration: 'auto',
  });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => pageData(url)),
  );
}

const postMatch = (path: string) => {
  const match = /^\/post\/([^/]+)$/.exec(new URL(path, 'http://localhost').pathname);
  return match ? { id: 'post/[id]', params: { id: match[1] } } : null;
};

// Page data for the page the URL matches, as Void's server sends it.
const pageData = async (url: string, rendered = postMatch(url) ?? { id: 'home', params: {} }) =>
  Response.json(
    { component: rendered.id, params: rendered.params, props: {}, query: {}, url },
    { headers: { 'X-VoidPages': 'true' } },
  );

// The page's `prefetch` export, as the docs write it.
const prefetch = ({
  context,
  params,
}: {
  context: VoidFatePrefetchContext;
  params: Record<string, string>;
}) => context.fate.request(postRequest(params.id));

async function createRouter(page: { prefetch?: typeof prefetch }) {
  stubBrowser();
  const { router } = await createVoidRouter({
    adapter: {
      applyUpdate: vi.fn(),
      createDeferred: () => ({}),
      isLoading: () => false,
      rejectDeferred: (_ref: unknown, error: unknown) => error,
      resolveDeferred: (_ref: unknown, value: unknown) => value,
    },
    components: {
      home: async () => ({ default: {} }),
      'post/[id]': async () => ({ default: {}, ...page }),
    },
    layoutTree: {},
    matchRoute: (path: string) => (postMatch(path) ? 'post/[id]' : 'home'),
    matchRouteParams: (path: string) => postMatch(path) ?? { id: 'home', params: {} },
    prefetchContext: async () => [{ default: voidFatePrefetchContext }],
    prefetchDefaultCacheFor: { expires: 30_000, stale: 30_000 },
    prefetchHoverDelay: 75,
    routeMeta: {},
    viewTransitions: false,
  } as Parameters<typeof createVoidRouter>[0]);
  return router;
}

// What `useRouter()` returns inside the page at `path`.
// TODO: Drop the assertion once the `void` devDependency ships `isPrefetched()`.
const pageRouter = (router: VoidRouter, path: string) =>
  createRouterFacade(router, () => path) as VoidRouter & FatePageRouter;

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

const hasIsPrefetched = typeof (ssrProxy as { isPrefetched?: unknown }).isPrefetched === 'function';

describe.skipIf(!hasIsPrefetched)("FatePage with Void's client router", () => {
  let deactivate: (() => void) | undefined;
  const activate = () => {
    const client = createClient({
      roots: { post: clientRoot('Post') },
      transport: { fetchById },
      types: [{ fields: { title: 'scalar' }, type: 'Post' }],
    });
    deactivate = setActiveVoidFateClient(client);
    return client;
  };

  afterEach(() => {
    deactivate?.();
    fetchById.mockClear();
    vi.unstubAllGlobals();
  });

  test('reads cache-first after a Link prefetch ran the page prefetch', async () => {
    const client = activate();
    const request = vi.spyOn(client, 'request');
    const router = await createRouter({ prefetch });

    await router.prefetch('/post/1');
    await settle();

    expect(request).toHaveBeenCalledWith(postRequest('1'), { mode: 'network-only' });
    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/post/1#comments'))).toBe(
      'cache-first',
    );
    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/post/2'))).toBe(
      'stale-while-revalidate',
    );
  });

  test('reads cache-first after a visit started the page prefetch', async () => {
    activate();
    const router = await createRouter({ prefetch });

    await router.visit('/post/1');
    await settle();

    expect(fetchById).toHaveBeenCalledOnce();
    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/post/1'))).toBe(
      'cache-first',
    );
  });

  test('refreshes in the background for a page without a prefetch export', async () => {
    activate();
    const router = await createRouter({});

    await router.prefetch('/post/1');
    await settle();

    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/post/1'))).toBe(
      'stale-while-revalidate',
    );
  });

  test('refreshes in the background after the page prefetch rejected', async () => {
    activate();
    fetchById.mockRejectedValueOnce(new Error('Offline'));
    const router = await createRouter({ prefetch });

    await router.prefetch('/post/1');
    await settle();

    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/post/1'))).toBe(
      'stale-while-revalidate',
    );
  });

  test('refreshes in the background after the prefetch expired', async () => {
    activate();
    const router = await createRouter({ prefetch });

    await router.prefetch('/post/1', { cacheFor: 20 });
    await settle();
    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/post/1'))).toBe(
      'cache-first',
    );
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/post/1'))).toBe(
      'stale-while-revalidate',
    );
  });

  test('refreshes in the background when no VoidFateClient is mounted', async () => {
    const router = await createRouter({ prefetch });

    await router.prefetch('/post/1');
    await settle();

    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/post/1'))).toBe(
      'stale-while-revalidate',
    );
  });

  test('reads stale-while-revalidate after middleware renders another page', async () => {
    activate();
    const router = await createRouter({ prefetch });
    // Middleware rewrites `/post/1` to another post.
    vi.mocked(fetch).mockImplementation((url) =>
      pageData(String(url), { id: 'post/[id]', params: { id: '2' } }),
    );

    await router.visit('/post/1');
    await settle();

    expect(fetchById).toHaveBeenCalledOnce();
    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/post/1'))).toBe(
      'stale-while-revalidate',
    );
  });

  test('router.refresh() leaves isPrefetched as it was', async () => {
    activate();
    const router = await createRouter({ prefetch });

    // A full page load, then a refresh: no page prefetch ran for this URL.
    await router.refresh();
    await settle();
    expect(fetchById).not.toHaveBeenCalled();
    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/'))).toBe(
      'stale-while-revalidate',
    );

    await router.visit('/post/1');
    await settle();
    // The stubbed history doesn't move `location`.
    Object.assign(window.location, { pathname: '/post/1' });
    await router.refresh();
    await settle();
    expect(fetchById).toHaveBeenCalledOnce();
    expect(getVoidFatePageMode('navigated', false, pageRouter(router, '/post/1'))).toBe(
      'cache-first',
    );
  });
});

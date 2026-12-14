/**
 * @vitest-environment happy-dom
 */
import { clientRoot, createClient, view } from '@nkzw/fate';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { useView } from 'react-fate';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { FatePage, type FatePageMode, VoidFateClient, usePageRequest } from '../react.tsx';

// Proposal: `FatePage` provides its read mode through context, and
// `usePageRequest` reads it when `mode` is omitted. Sections nested under a
// page then no longer receive and forward `mode` by hand.

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

// No Void prefetch signal: `usePageRequest` only honors the page's mode when
// no Void visit is in flight, which is the case this proposal is about.
const router = vi.hoisted(() => ({
  prefetchScope: {},
  prefetchSignal: undefined as AbortSignal | undefined,
  url: new URL('https://example.com/post/1'),
}));
vi.mock('@void/react', () => ({ useRouter: () => router }));
vi.mock('react-fate/client', () => ({ createFateClient: () => client }));

type Post = { __typename: 'Post'; body: string; id: string; title: string };
const Detail = view<Post>()({ body: true, title: true });
const fresh = { body: 'fresh', id: '1', title: 'New' };
const fetchById = vi.fn(async (): Promise<Array<Partial<Post>>> => [fresh]);
const makeClient = () =>
  createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ type: 'Post' }],
  });
let client: ReturnType<typeof makeClient>;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

// Today `usePageRequest` requires `mode`. Omitting it is a type error, and
// calling it with no options at all throws on `options.persist` before any
// read happens. Passing `{}` through a cast reaches the read itself, so the
// test fails on the mode it reads with rather than on a crash.
type PageRequestOptions = Parameters<typeof usePageRequest>[1];
const withoutMode = {} as PageRequestOptions;

function NestedSection() {
  const { post } = usePageRequest({ post: { id: '1', view: Detail } }, withoutMode);
  return <p>{useView(Detail, post).body}</p>;
}

function NestedSectionWithMode({ mode }: { mode: FatePageMode }) {
  const { post } = usePageRequest({ post: { id: '1', view: Detail } }, { mode });
  return <p>{useView(Detail, post).body}</p>;
}

// A client navigation: `FatePage` picks `stale-while-revalidate`.
const render = (children: (mode: FatePageMode) => ReactNode) =>
  act(async () => {
    root.render(
      <VoidFateClient userId="a">
        <FatePage missing={null} preview="loading" record="1" status="navigated" unavailable={null}>
          {children}
        </FatePage>
      </VoidFateClient>,
    );
  });

beforeEach(() => {
  fetchById.mockClear();
  client = makeClient();
  // An earlier visit left an older copy of the post in the store.
  client.write('Post', { ...fresh, body: 'stale' }, new Set(['title', 'body']));
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

test('a section that forwards the page mode by hand revalidates cached data', async () => {
  // Today's pattern, and the baseline the proposal must match.
  await render((mode) => <NestedSectionWithMode mode={mode} />);
  expect(fetchById).toHaveBeenCalledOnce();
  expect(container.textContent).toBe('fresh');
});

test.fails('a nested section without `mode` reads with the page mode', async () => {
  // The render prop's mode is ignored: the section sits anywhere below the page.
  await render(() => (
    <section>
      <NestedSection />
    </section>
  ));
  // Fails today: without `mode`, `useRequest` falls back to `cache-first`, so
  // the section shows the stale copy and never revalidates.
  expect(fetchById).toHaveBeenCalledOnce();
  expect(container.textContent).toBe('fresh');
});

test('outside a page, a read without `mode` stays `cache-first`', async () => {
  await act(async () => {
    root.render(
      <VoidFateClient userId="a">
        <NestedSection />
      </VoidFateClient>,
    );
  });
  expect(fetchById).not.toHaveBeenCalled();
  expect(container.textContent).toBe('stale');
});

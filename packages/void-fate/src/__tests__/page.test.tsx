/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, type FateDehydratedState, view } from '@nkzw/fate';
import { FateRequestError } from '@nkzw/fate/server';
import { act, Component, type ReactNode, StrictMode, Suspense, useEffect } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { FateClient, useRequest, useView } from 'react-fate';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { FateHydrate, FatePage, type FatePageMode, type FatePageStatus } from '../react.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ id: true, title: true });
const roots = { post: clientRoot('Post') };
const types = [{ fields: { title: 'scalar' }, type: 'Post' }] as const;
const posts = new Map<string, Post>([
  ['1', { __typename: 'Post', id: '1', title: 'First' }],
  ['2', { __typename: 'Post', id: '2', title: 'Second' }],
]);

const fetchById = vi.fn(async (_type: string, ids: ReadonlyArray<string | number>) =>
  ids.flatMap((id) => posts.get(String(id)) ?? []),
);

const makeClient = (transport: { fetchById: typeof fetchById } = { fetchById }) =>
  createClient({ roots, transport, types });

const prefetchPost = async (id: string) => {
  const server = makeClient();
  await server.request({ post: { id, view: PostView } });
  return server.dehydrate();
};

const modes: Array<FatePageMode> = [];

function PostTitle({ id, mode }: { id: string; mode: FatePageMode }) {
  const { post } = useRequest({ post: { id, view: PostView } }, { mode });
  return <h1>{useView(PostView, post).title}</h1>;
}

const renderPost = (id: string) =>
  function renderPage(mode: FatePageMode) {
    modes.push(mode);
    return <PostTitle id={id} mode={mode} />;
  };

type CatchState = Readonly<{ error: unknown }>;

class Catch extends Component<{ children: ReactNode }, CatchState> {
  override state: CatchState = { error: null };
  static getDerivedStateFromError(error: unknown): CatchState {
    return { error };
  }
  override render() {
    return this.state.error
      ? `Caught: ${(this.state.error as Error).message}`
      : this.props.children;
  }
}

const pageProps = {
  missing: 'Missing',
  preview: 'Preview',
  unavailable: 'Unavailable',
} as const;

const roots_: Array<ReturnType<typeof createRoot>> = [];

const mount = (client: ReturnType<typeof makeClient>, element: ReactNode) => {
  const container = document.createElement('div');
  const root = createRoot(container);
  roots_.push(root);
  const render = (next: ReactNode) =>
    act(async () => {
      root.render(
        <Catch>
          <FateClient client={client}>{next}</FateClient>
        </Catch>,
      );
    });
  return { container, ready: render(element), render };
};

afterEach(() => {
  for (const root of roots_.splice(0)) {
    act(() => root.unmount());
  }
  modes.length = 0;
  posts.set('1', { __typename: 'Post', id: '1', title: 'First' });
});

test('FateHydrate renders server data on the server and in the browser without fetching', async () => {
  const snapshot = await prefetchPost('1');
  fetchById.mockClear();
  const tree = (
    <FateHydrate snapshot={snapshot}>
      <PostTitle id="1" mode="cache-first" />
    </FateHydrate>
  );

  const server = makeClient();
  const html = renderToString(<FateClient client={server}>{tree}</FateClient>);
  expect(html).toBe('<h1>First</h1>');

  const container = document.createElement('div');
  container.innerHTML = html;
  const browser = makeClient();
  const onRecoverableError = vi.fn();
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(container, <FateClient client={browser}>{tree}</FateClient>, {
      onRecoverableError,
    });
  });
  expect(container.innerHTML).toBe('<h1>First</h1>');
  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(fetchById).not.toHaveBeenCalled();
  await act(async () => root?.unmount());
});

test('FateHydrate hydrates each snapshot once per client', async () => {
  const snapshot = await prefetchPost('1');
  const client = makeClient();
  const hydrate = vi.spyOn(client, 'hydrate');
  const tree = (key: number) => (
    <StrictMode key={key}>
      <FateHydrate snapshot={snapshot}>
        <PostTitle id="1" mode="cache-first" />
      </FateHydrate>
      <FateHydrate snapshot={snapshot}>
        <PostTitle id="1" mode="cache-first" />
      </FateHydrate>
    </StrictMode>
  );
  const { container, ready, render } = mount(client, tree(0));
  await ready;
  expect(container.textContent).toBe('FirstFirst');
  await render(tree(1));
  expect(hydrate).toHaveBeenCalledOnce();

  const other = makeClient();
  const otherHydrate = vi.spyOn(other, 'hydrate');
  await mount(other, tree(0)).ready;
  expect(otherHydrate).toHaveBeenCalledOnce();

  const next = await prefetchPost('2');
  await render(
    <FateHydrate snapshot={next}>
      <PostTitle id="2" mode="cache-first" />
    </FateHydrate>,
  );
  expect(container.textContent).toBe('Second');
  expect(hydrate).toHaveBeenCalledTimes(2);
});

// Depends on nkzw-tech/fate#45: until it lands, `hydrate` throws "Cannot
// hydrate while requests are pending" because the sibling's request started
// first. Remove `.fails` once it merges.
test.fails('FateHydrate renders after a sibling that is still fetching', async () => {
  const snapshot = await prefetchPost('1');
  const pending = new Promise<Array<Post>>(() => {});
  const server = makeClient({ fetchById: vi.fn(() => pending) });
  const html = renderToString(
    <FateClient client={server}>
      <Suspense fallback="Loading">
        <PostTitle id="2" mode="cache-first" />
      </Suspense>
      <FateHydrate snapshot={snapshot}>
        <PostTitle id="1" mode="cache-first" />
      </FateHydrate>
    </FateClient>,
  );
  expect(html).toContain('<h1>First</h1>');
});

test('FatePage renders found pages from the snapshot in cache-first mode', async () => {
  const snapshot = await prefetchPost('1');
  fetchById.mockClear();
  const html = renderToString(
    <FateClient client={makeClient()}>
      <FatePage {...pageProps} snapshot={snapshot} status="found">
        {renderPost('1')}
      </FatePage>
    </FateClient>,
  );
  expect(html).toBe('<h1>First</h1>');

  const { container, ready } = mount(
    makeClient(),
    <FatePage {...pageProps} snapshot={snapshot} status="found">
      {renderPost('1')}
    </FatePage>,
  );
  await ready;
  expect(container.textContent).toBe('First');
  expect(fetchById).not.toHaveBeenCalled();
  expect(new Set(modes)).toEqual(new Set(['cache-first']));
});

test('FatePage shows newer snapshot values over cached ones', async () => {
  const client = makeClient();
  await client.request({ post: { id: '2', view: PostView } });
  const page = (snapshot: FateDehydratedState) => (
    <FatePage {...pageProps} snapshot={snapshot} status="found">
      {renderPost('1')}
    </FatePage>
  );
  const { container, ready, render } = mount(client, page(await prefetchPost('1')));
  await ready;
  expect(container.textContent).toBe('First');

  await render(
    <FatePage {...pageProps} record="2" status="navigated">
      {renderPost('2')}
    </FatePage>,
  );
  expect(container.textContent).toBe('Second');

  posts.set('1', { __typename: 'Post', id: '1', title: 'Edited' });
  const edited = await prefetchPost('1');
  fetchById.mockClear();
  await render(page(edited));
  expect(container.textContent).toBe('Edited');
  expect(fetchById).not.toHaveBeenCalled();
  // Cached records the snapshot doesn't contain are kept.
  await render(
    <FatePage {...pageProps} record="2" status="navigated">
      {renderPost('2')}
    </FatePage>,
  );
  expect(container.textContent).toBe('Second');
});

test('FatePage renders missing and unavailable pages as given', async () => {
  const children = vi.fn(() => null);
  const { container, ready, render } = mount(
    makeClient(),
    <FatePage {...pageProps} status="missing">
      {children}
    </FatePage>,
  );
  await ready;
  expect(container.textContent).toBe('Missing');
  await render(
    <FatePage {...pageProps} status="unavailable">
      {children}
    </FatePage>,
  );
  expect(container.textContent).toBe('Unavailable');
  await render(
    <FatePage {...pageProps} available={false} record="1" status="navigated">
      {children}
    </FatePage>,
  );
  expect(container.textContent).toBe('Unavailable');
  expect(children).not.toHaveBeenCalled();
});

test('FatePage shows the preview during a navigation and then the page', async () => {
  const response = Promise.withResolvers<Array<Post>>();
  const client = makeClient({ fetchById: vi.fn(() => response.promise) });
  const { container, ready } = mount(
    client,
    <FatePage {...pageProps} record="1" status="navigated">
      {renderPost('1')}
    </FatePage>,
  );
  await ready;
  expect(container.textContent).toBe('Preview');
  await act(async () => response.resolve([posts.get('1')!]));
  expect(container.textContent).toBe('First');
  expect(new Set(modes)).toEqual(new Set(['stale-while-revalidate']));
});

test('FatePage draws `fallback` while the preview suspends', async () => {
  const pending = new Promise<never>(() => {});
  function SuspendingPreview(): ReactNode {
    throw pending;
  }
  const client = makeClient({ fetchById: vi.fn(() => pending) });
  const { container, ready } = mount(
    client,
    <FatePage
      {...pageProps}
      fallback="Loading"
      preview={<SuspendingPreview />}
      record="1"
      status="navigated"
    >
      {renderPost('1')}
    </FatePage>,
  );
  await ready;
  expect(container.textContent).toBe('Loading');
});

test('FatePage shows `missing` when a navigation reads a missing record', async () => {
  const { container, ready } = mount(
    makeClient(),
    <FatePage {...pageProps} record="missing" status="navigated">
      {renderPost('missing')}
    </FatePage>,
  );
  await ready;
  expect(container.textContent).toBe('Missing');
});

test('FatePage rethrows errors other than NOT_FOUND', async () => {
  const error = new FateRequestError('FORBIDDEN', 'Forbidden');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { container, ready } = mount(
    makeClient({ fetchById: vi.fn(() => Promise.reject(error)) }),
    <FatePage {...pageProps} record="1" status="navigated">
      {renderPost('1')}
    </FatePage>,
  );
  await ready;
  expect(container.textContent).toBe('Caught: Forbidden');
});

const mounts = vi.fn();

function Mounted({ children }: { children: ReactNode }) {
  useEffect(() => mounts(), []);
  return children;
}

const navigatedPage = (id: string) => (
  <FatePage {...pageProps} record={id} status="navigated">
    {(mode) => <Mounted>{renderPost(id)(mode)}</Mounted>}
  </FatePage>
);

test('FatePage starts fresh when the record changes, before the URL updates', async () => {
  window.history.replaceState(null, '', '/post/missing');
  const { container, ready, render } = mount(makeClient(), navigatedPage('missing'));
  await ready;
  expect(container.textContent).toBe('Missing');

  // Void renders the next page first and writes history once the navigation
  // commits, then renders again.
  mounts.mockClear();
  await render(navigatedPage('2'));
  expect(container.textContent).toBe('Second');
  window.history.pushState(null, '', '/post/2#comments');
  await render(navigatedPage('2'));
  expect(container.textContent).toBe('Second');
  expect(mounts).toHaveBeenCalledOnce();
});

test('FatePage props require a snapshot for found pages and a record for navigations', () => {
  const status = 'found' as FatePageStatus;
  void (
    <>
      {/* @ts-expect-error A found page requires a snapshot. */}
      <FatePage {...pageProps} status="found">
        {renderPost('1')}
      </FatePage>
      {/* @ts-expect-error A navigation requires a record. */}
      <FatePage {...pageProps} status="navigated">
        {renderPost('1')}
      </FatePage>
      <FatePage {...pageProps} record="1" snapshot={{} as FateDehydratedState} status={status}>
        {renderPost('1')}
      </FatePage>
    </>
  );
});

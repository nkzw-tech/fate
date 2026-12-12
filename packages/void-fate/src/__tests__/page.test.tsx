/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { FateRequestError } from '@nkzw/fate/server';
import { act, Component, type ReactNode, StrictMode, Suspense, use, useEffect } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { FateClient, useRequest, useView } from 'react-fate';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  FateHydrate,
  FatePage,
  type FatePageMode,
  type FatePageStatus,
  type VoidFateSnapshot,
} from '../react.tsx';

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

const fetchPosts = async (_type: string, ids: ReadonlyArray<string | number>) =>
  ids.flatMap((id) => posts.get(String(id)) ?? []);
const fetchById = vi.fn(fetchPosts);

const makeClient = (transport: { fetchById: typeof fetchById } = { fetchById }) =>
  createClient({ roots, transport, types });

const prefetchPost = async (id: string) => {
  const server = makeClient();
  await server.request({ post: { id, view: PostView } });
  return { ...server.dehydrate(), id: crypto.randomUUID() };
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

// Renders `element` on the server, then hydrates it in the browser like a full page load.
const mountFullLoad = async (
  client: ReturnType<typeof makeClient>,
  element: ReactNode,
  serverElement = element,
) => {
  const wrap = (next: ReactNode, fate = client) => (
    <Catch>
      <FateClient client={fate}>{next}</FateClient>
    </Catch>
  );
  const container = document.createElement('div');
  container.innerHTML = renderToString(wrap(serverElement, makeClient()));
  let root: Root | undefined;
  await act(async () => {
    root = hydrateRoot(container, wrap(element));
  });
  roots_.push(root!);
  const render = (next: ReactNode) =>
    act(async () => {
      root!.render(wrap(next));
    });
  return { container, render };
};

afterEach(() => {
  for (const root of roots_.splice(0)) {
    act(() => root.unmount());
  }
  modes.length = 0;
  posts.set('1', { __typename: 'Post', id: '1', title: 'First' });
  fetchById.mockImplementation(fetchPosts);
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
  const tree = (
    <StrictMode>
      <FateHydrate snapshot={snapshot}>
        <PostTitle id="1" mode="cache-first" />
      </FateHydrate>
      <FateHydrate snapshot={snapshot}>
        <PostTitle id="1" mode="cache-first" />
      </FateHydrate>
    </StrictMode>
  );
  const { container } = await mountFullLoad(client, tree);
  expect(container.textContent).toBe('FirstFirst');
  expect(hydrate).toHaveBeenCalledOnce();

  const other = makeClient();
  const otherHydrate = vi.spyOn(other, 'hydrate');
  await mountFullLoad(other, tree);
  expect(otherHydrate).toHaveBeenCalledOnce();
});

test('FateHydrate leaves the client alone on client navigations', async () => {
  const client = makeClient();
  await client.request({ post: { id: '1', view: PostView } });
  posts.set('1', { __typename: 'Post', id: '1', title: 'Edited' });
  const snapshot = await prefetchPost('1');
  const hydrate = vi.spyOn(client, 'hydrate');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const header = <PostTitle id="1" mode="cache-first" />;
  const { container, ready, render } = mount(client, header);
  await ready;

  await render(
    <>
      {header}
      <FateHydrate snapshot={snapshot}>
        <PostTitle id="1" mode="cache-first" />
      </FateHydrate>
    </>,
  );
  expect(container.textContent).toBe('FirstFirst');
  expect(hydrate).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});

test('FateHydrate hydrates beside a request that is still fetching', async () => {
  const snapshot = await prefetchPost('1');
  const pending = new Promise<Array<Post>>(() => {});
  const page = (sibling: ReactNode) => (
    <>
      <Suspense fallback="Loading">{sibling}</Suspense>
      <Suspense fallback="Loading">
        <FateHydrate snapshot={snapshot}>
          <PostTitle id="1" mode="cache-first" />
        </FateHydrate>
      </Suspense>
    </>
  );
  // The server rendered the sibling, but the browser fetches its data again.
  const { container } = await mountFullLoad(
    makeClient({ fetchById: vi.fn(() => pending) }),
    page(<PostTitle id="2" mode="cache-first" />),
    page(<h1>Second</h1>),
  );
  expect(container.textContent).toBe('SecondFirst');
});

test('FateHydrate merges into the client only after React hydrates the tree', async () => {
  const snapshot = await prefetchPost('1');
  const cachedDuringRender: Array<boolean> = [];
  const browser = makeClient();
  function Probe() {
    cachedDuringRender.push(Boolean(browser.store.read('Post:1')));
    return null;
  }
  const tree = (
    <FateHydrate snapshot={snapshot}>
      <PostTitle id="1" mode="cache-first" />
      <Probe />
    </FateHydrate>
  );
  const container = document.createElement('div');
  container.innerHTML = renderToString(<FateClient client={makeClient()}>{tree}</FateClient>);
  cachedDuringRender.length = 0;
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(container, <FateClient client={browser}>{tree}</FateClient>);
  });
  expect(container.innerHTML).toBe('<h1>First</h1>');
  expect(cachedDuringRender[0]).toBe(false);
  expect(browser.store.read('Post:1')).toMatchObject({ title: 'First' });
  await act(async () => root?.unmount());
});

test('FatePage preserves the server node of a nested boundary while its code loads', async () => {
  const snapshot = await prefetchPost('1');
  fetchById.mockClear();
  const ready = Promise.withResolvers<void>();
  function Panel({ delayed }: { delayed: boolean }) {
    if (delayed) {
      use(ready.promise);
    }
    return <PostTitle id="1" mode="cache-first" />;
  }
  const page = (delayed: boolean) => (
    <FateClient client={makeClient()}>
      <FatePage {...pageProps} snapshot={snapshot} status="found">
        {() => (
          <Suspense fallback="Loading">
            <Panel delayed={delayed} />
          </Suspense>
        )}
      </FatePage>
    </FateClient>
  );
  const container = document.createElement('div');
  container.innerHTML = renderToString(page(false));
  const original = container.querySelector('h1');
  expect(original?.textContent).toBe('First');
  const onRecoverableError = vi.fn();
  await act(async () => {
    roots_.push(hydrateRoot(container, page(true), { onRecoverableError }));
  });
  expect(container.querySelector('h1')).toBe(original);
  await act(async () => ready.resolve());
  expect(container.querySelector('h1')).toBe(original);
  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(fetchById).not.toHaveBeenCalled();
});

test('FatePage renders found pages from the snapshot in cache-first mode on a full load', async () => {
  const snapshot = await prefetchPost('1');
  fetchById.mockClear();
  const { container } = await mountFullLoad(
    makeClient(),
    <FatePage {...pageProps} snapshot={snapshot} status="found">
      {renderPost('1')}
    </FatePage>,
  );
  expect(container.textContent).toBe('First');
  expect(fetchById).not.toHaveBeenCalled();
  expect(new Set(modes)).toEqual(new Set(['cache-first']));
});

test('FatePage reads and refreshes client data for found pages on client navigations', async () => {
  const snapshot = await prefetchPost('1');
  const response = Promise.withResolvers<Array<Post>>();
  const client = makeClient({ fetchById: vi.fn(() => response.promise) });
  const { container, ready } = mount(
    client,
    <FatePage {...pageProps} snapshot={snapshot} status="found">
      {renderPost('1')}
    </FatePage>,
  );
  await ready;
  expect(container.textContent).toBe('Preview');
  await act(async () => response.resolve([{ __typename: 'Post', id: '1', title: 'Fresh' }]));
  expect(container.textContent).toBe('Fresh');
  expect(new Set(modes)).toEqual(new Set(['stale-while-revalidate']));
});

test('FatePage refreshes data the client already has on client navigations', async () => {
  const client = makeClient();
  await client.request({ post: { id: '1', view: PostView } });
  posts.set('1', { __typename: 'Post', id: '1', title: 'Edited' });
  const snapshot = await prefetchPost('1');
  const hydrate = vi.spyOn(client, 'hydrate');
  const { container, ready } = mount(
    client,
    <FatePage {...pageProps} snapshot={snapshot} status="found">
      {renderPost('1')}
    </FatePage>,
  );
  await ready;
  expect(container.textContent).toBe('Edited');
  expect(hydrate).not.toHaveBeenCalled();
});

// Like a mutation that the server saved: the server and the client both have it.
const like = (client: ReturnType<typeof makeClient>) => {
  posts.set('1', { __typename: 'Post', id: '1', title: 'Liked' });
  return act(async () =>
    client.write('Post', { __typename: 'Post', id: '1', title: 'Liked' }, new Set(['title'])),
  );
};

const mounts = vi.fn();

function Mounted({ children }: { children: ReactNode }) {
  useEffect(() => mounts(), []);
  return children;
}

const foundPage = (snapshot: VoidFateSnapshot, record?: string) => (
  <FatePage {...pageProps} record={record} snapshot={snapshot} status="found">
    {(mode) => <Mounted>{renderPost('1')(mode)}</Mounted>}
  </FatePage>
);

test('FatePage keeps the page and the client when a refresh brings a new snapshot', async () => {
  const client = makeClient();
  const hydrate = vi.spyOn(client, 'hydrate');
  const { container, render } = await mountFullLoad(
    client,
    foundPage(await prefetchPost('1'), '1'),
  );
  expect(container.textContent).toBe('First');

  // A refresh or an action loads the page again on the server, while the
  // client already has newer data.
  const refreshed = await prefetchPost('1');
  await like(client);
  mounts.mockClear();
  fetchById.mockClear();
  await render(foundPage(refreshed, '1'));
  expect(container.textContent).toBe('Liked');
  expect(mounts).not.toHaveBeenCalled();
  expect(hydrate).toHaveBeenCalledOnce();
  expect(fetchById).not.toHaveBeenCalled();

  // Without a `record`, each snapshot is a new visit.
  await render(foundPage(refreshed));
  await render(foundPage(await prefetchPost('1')));
  expect(container.textContent).toBe('Liked');
  expect(mounts).toHaveBeenCalledTimes(2);
  expect(hydrate).toHaveBeenCalledOnce();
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
  await render(
    <FatePage {...pageProps} available={false} snapshot={await prefetchPost('1')} status="found">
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
      <FatePage {...pageProps} record="1" snapshot={{} as VoidFateSnapshot} status={status}>
        {renderPost('1')}
      </FatePage>
    </>
  );
});

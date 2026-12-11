/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { FateRequestError } from '@nkzw/fate/server';
import { act, Component, type ReactNode, StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { FateClient, useRequest, useView } from 'react-fate';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { FateHydrate, FatePage, type FatePageMode, type FatePageProps } from '../react.tsx';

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

// Hydrating a client while a request is in flight throws "Cannot hydrate while
// requests are pending" until fate core merges snapshots into pending requests.
test.todo('FateHydrate hydrates while a request is pending');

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
    <FatePage {...pageProps} available={false} status="navigated">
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
    <FatePage {...pageProps} status="navigated">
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
    <FatePage {...pageProps} fallback="Loading" preview={<SuspendingPreview />} status="navigated">
      {renderPost('1')}
    </FatePage>,
  );
  await ready;
  expect(container.textContent).toBe('Loading');
});

test('FatePage shows `missing` when a navigation reads a missing record', async () => {
  const { container, ready } = mount(
    makeClient(),
    <FatePage {...pageProps} status="navigated">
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
    <FatePage {...pageProps} status="navigated">
      {renderPost('1')}
    </FatePage>,
  );
  await ready;
  expect(container.textContent).toBe('Caught: Forbidden');
});

test.each([
  ['record', (id: string) => ({ record: id })],
  ['URL', (id: string) => (window.history.pushState(null, '', `/post/${id}`), {})],
] as const)(
  'FatePage starts fresh when the %s changes',
  async (_, key: (id: string) => Partial<FatePageProps>) => {
    const page = (id: string) => (
      <FatePage {...pageProps} {...key(id)} status="navigated">
        {renderPost(id)}
      </FatePage>
    );
    const { container, ready, render } = mount(makeClient(), page('missing'));
    await ready;
    expect(container.textContent).toBe('Missing');
    await render(page('2'));
    expect(container.textContent).toBe('Second');
  },
);

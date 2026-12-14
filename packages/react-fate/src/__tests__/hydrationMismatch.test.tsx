/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { act, Suspense } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { FateClient, useRequest } from '../index.tsx';

// @ts-expect-error React act environment flag.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; content: string; id: string; title: string };

const roots = { post: clientRoot('Post') };
const types = [{ fields: { content: 'scalar', title: 'scalar' }, type: 'Post' }] as const;
const post: Post = { __typename: 'Post', content: 'Body', id: 'p1', title: 'Prefetched' };

const createPostClient = () =>
  createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: { fetchById: vi.fn(async () => [post]) },
    types,
  });

test.fails('reports which root and fields differ when the page request does not match the snapshot', async () => {
  // The loader prefetched `post` with `title`; the page also selects `content`.
  const PrefetchedView = view<Post>()({ id: true, title: true });
  const RenderedView = view<Post>()({ content: true, id: true, title: true });

  type PostView = typeof PrefetchedView | typeof RenderedView;

  function Page({ postView }: { postView: PostView }) {
    const { post } = useRequest({ post: { id: 'p1', view: postView } });
    return <p>{post ? 'post' : 'none'}</p>;
  }

  const server = createPostClient();
  await server.request({ post: { id: 'p1', view: PrefetchedView } });
  const snapshot = server.dehydrate();
  const app = (client: ReturnType<typeof createPostClient>, postView: PostView) => (
    <FateClient client={client} hydrationState={snapshot}>
      <Suspense fallback={null}>
        <Page postView={postView} />
      </Suspense>
    </FateClient>
  );

  const container = document.createElement('div');
  container.innerHTML = renderToString(app(server, PrefetchedView));

  const browser = createPostClient();
  browser.hydrate(snapshot);
  const errors: Array<unknown> = [];
  const collect = (error: unknown) => {
    errors.push(error);
    if (error instanceof Error && error.cause) {
      errors.push(error.cause);
    }
  };
  let root: ReturnType<typeof hydrateRoot>;
  onTestFinished(async () => {
    await act(async () => root?.unmount());
  });
  await act(async () => {
    root = hydrateRoot(container, app(browser, RenderedView), {
      onCaughtError: collect,
      onRecoverableError: collect,
      onUncaughtError: collect,
    });
  });

  const messages = errors.map((error) => (error instanceof Error ? error.message : String(error)));
  const message = messages.find((message) => message.includes('hydration snapshot is missing'));
  expect(message).toBeDefined();
  expect(message).toContain('post');
  expect(message).toContain('content');
});

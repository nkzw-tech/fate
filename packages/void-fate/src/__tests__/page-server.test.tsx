/**
 * @vitest-environment node
 */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { Suspense } from 'react';
import { renderToString } from 'react-dom/server';
import { FateClient, useRequest, useView } from 'react-fate';
import { expect, test, vi } from 'vite-plus/test';
import { FateHydrate } from '../react.tsx';

type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ id: true, title: true });
const roots = { post: clientRoot('Post') };
const types = [{ fields: { title: 'scalar' }, type: 'Post' }] as const;

const makeClient = (fetchById: () => Promise<Array<Post>>) =>
  createClient({ roots, transport: { fetchById }, types });

function PostTitle({ id }: { id: string }) {
  const { post } = useRequest({ post: { id, view: PostView } });
  return <h1>{useView(PostView, post).title}</h1>;
}

test('FateHydrate hydrates the server client while rendering', async () => {
  const server = makeClient(async () => [{ __typename: 'Post', id: '1', title: 'First' }]);
  await server.request({ post: { id: '1', view: PostView } });
  const snapshot = server.dehydrate();
  const fetchById = vi.fn(async () => []);
  const client = makeClient(fetchById);
  const html = renderToString(
    <FateClient client={client}>
      <FateHydrate snapshot={snapshot}>
        <PostTitle id="1" />
      </FateHydrate>
    </FateClient>,
  );
  expect(html).toBe('<h1>First</h1>');
  expect(client.store.read('Post:1')).toMatchObject({ title: 'First' });
  expect(fetchById).not.toHaveBeenCalled();
});

// Depends on nkzw-tech/fate#45: until it lands, `hydrate` throws "Cannot
// hydrate while requests are pending" because the sibling's request started
// first. Remove `.fails` once it merges.
test.fails('FateHydrate renders on the server after a sibling that is still fetching', async () => {
  const server = makeClient(async () => [{ __typename: 'Post', id: '1', title: 'First' }]);
  await server.request({ post: { id: '1', view: PostView } });
  const snapshot = server.dehydrate();
  const html = renderToString(
    <FateClient client={makeClient(() => new Promise(() => {}))}>
      <Suspense fallback="Loading">
        <PostTitle id="2" />
      </Suspense>
      <FateHydrate snapshot={snapshot}>
        <PostTitle id="1" />
      </FateHydrate>
    </FateClient>,
  );
  expect(html).toContain('<h1>First</h1>');
});

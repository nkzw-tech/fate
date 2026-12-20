/**
 * @vitest-environment happy-dom
 */

import {
  clientRoot,
  createClient,
  mutation,
  view,
  withOptimisticSnapshot,
  type Transport,
} from '@nkzw/fate';
import { act, Suspense, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { FateClient, useLiveView, useRequest } from '../index.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; id: string; likes: number; title: string };
type Like = Pick<Post, '__typename' | 'id' | 'likes'>;

const PostView = view<Post>()({ id: true, likes: true, title: true });
const request = { post: { view: PostView } } as const;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

/**
 * Renders a post that the user has just liked. The server applies the like and then someone else
 * deletes the post, but the deletion event arrives before the like's response.
 */
const renderLikedPost = async ({ versioned = false } = {}) => {
  const at = <T extends object>(revision: number, record: T) =>
    versioned ? withOptimisticSnapshot(record, { revision }) : record;
  let stored: Post | null = at(1, { __typename: 'Post', id: '1', likes: 1, title: 'Hello' });
  const response = Promise.withResolvers<Like>();
  const roots = { post: clientRoot<Post | null, 'Post'>('Post') };
  const mutations = { like: mutation<Post, { id: string }, Like>('Post') };
  const subscribeById = vi.fn<NonNullable<Transport['subscribeById']>>(() => () => {});
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: {
      fetchById: async () => (stored ? [stored] : []),
      fetchQuery: async () => stored,
      mutate: vi.fn().mockReturnValue(response.promise),
      subscribeById,
    },
    types: [{ fields: { likes: 'scalar', title: 'scalar' }, type: 'Post' }],
  });
  let shown: string | undefined;
  const Screen = ({ text }: { text: string }) => {
    useLayoutEffect(() => {
      shown = text;
    });
    return text;
  };
  const PostPage = () => {
    const { post } = useRequest<typeof request, typeof roots>(request);
    const data = useLiveView(PostView, post);
    return <Screen text={data ? `${data.title}, ${data.likes} likes` : 'Deleted'} />;
  };
  const root = createRoot(document.createElement('div'));
  cleanups.push(() => act(async () => root.unmount()));
  await act(async () =>
    root.render(
      <FateClient client={client}>
        <Suspense fallback={<Screen text="Loading" />}>
          <PostPage />
        </Suspense>
      </FateClient>,
    ),
  );
  let like: Promise<unknown> | undefined;
  await act(async () => {
    like = client.mutations.like({ input: { id: '1' }, optimistic: { likes: 2 } }).catch(() => {});
  });
  expect(shown).toBe('Hello, 2 likes');

  return {
    deleteLive: () =>
      act(async () => {
        stored = null;
        subscribeById.mock.calls[0][4].onDelete!('1', versioned ? 3 : undefined);
      }),
    refuse: () =>
      act(async () => {
        response.reject(new Error('Not allowed'));
        await like;
      }),
    respond: () =>
      act(async () => {
        response.resolve(at(2, { __typename: 'Post', id: '1', likes: 2 }));
        await like;
      }),
    shown: () => shown,
  };
};

test('a deleted record stays deleted after a pending edit is refused', async () => {
  const page = await renderLikedPost();
  await page.deleteLive();
  await page.refuse();
  expect(page.shown()).toBe('Deleted');
});

test('a versioned deletion stays in place before and after a pending edit is answered', async () => {
  const page = await renderLikedPost({ versioned: true });
  await page.deleteLive();
  expect(page.shown()).toBe('Deleted');
  await page.respond();
  expect(page.shown()).toBe('Deleted');
});

test.fails('a pending edit does not bring a deleted record back', async () => {
  const page = await renderLikedPost();
  await page.deleteLive();
  expect(page.shown()).toBe('Deleted');
});

test.fails('the response to an edit does not bring a deleted record back half empty', async () => {
  const page = await renderLikedPost();
  await page.deleteLive();
  await page.respond();
  expect(page.shown()).toBe('Deleted');
});

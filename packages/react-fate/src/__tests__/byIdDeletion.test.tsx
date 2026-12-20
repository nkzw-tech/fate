/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, mutation, view, type Transport } from '@nkzw/fate';
import { act, Component, Suspense, useLayoutEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { FateClient, useLiveView, useRequest } from '../index.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type BoundaryState = { error?: Error };
type Post = { __typename: 'Post'; id: string; title: string };

const PostView = view<Post>()({ id: true, title: true });
const requests = {
  'by its ID': { post: { id: '1', view: PostView } },
  'from a query root': { post: { view: PostView } },
} as const;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

/** Renders a page for one post and records each state the user sees. */
const renderPost = async (request: (typeof requests)[keyof typeof requests]) => {
  let stored: Post | null = { __typename: 'Post', id: '1', title: 'Post' };
  const response = Promise.withResolvers<Partial<Post>>();
  const roots = { post: clientRoot<Post | null, 'Post'>('Post') };
  const mutations = { remove: mutation<Post, { id: string }, Partial<Post>>('Post') };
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
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const seen: Array<string> = [];
  const Screen = ({ name }: { name: string }) => {
    useLayoutEffect(() => {
      if (seen.at(-1) !== name) {
        seen.push(name);
      }
    });
    return name;
  };
  class ErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
    override state: BoundaryState = {};
    static getDerivedStateFromError(error: Error) {
      return { error };
    }
    override render() {
      const { error } = this.state;
      return error ? <Screen name={`Error: ${error.message}`} /> : this.props.children;
    }
  }
  const PostPage = () => {
    const { post } = useRequest<typeof request, typeof roots>(request);
    const data = useLiveView(PostView, post);
    return <Screen name={data ? data.title : 'Deleted'} />;
  };
  const root = createRoot(document.createElement('div'), { onCaughtError() {} });
  cleanups.push(() => act(async () => root.unmount()));
  await act(async () =>
    root.render(
      <FateClient client={client}>
        <ErrorBoundary>
          <Suspense fallback={<Screen name="Loading" />}>
            <PostPage />
          </Suspense>
        </ErrorBoundary>
      </FateClient>,
    ),
  );
  expect(seen.splice(0)).toEqual(['Loading', 'Post']);

  let removal: Promise<unknown> | undefined;
  return {
    clickDelete: () =>
      act(async () => {
        removal = client.mutations.remove({ delete: true, input: { id: '1' } }).catch(() => {});
      }),
    confirm: () =>
      act(async () => {
        stored = null;
        response.resolve({ id: '1' });
        await removal;
      }),
    /** Someone else deletes the post. */
    deleteLive: () =>
      act(async () => {
        stored = null;
        subscribeById.mock.calls[0][4].onDelete!('1');
      }),
    refuse: () =>
      act(async () => {
        response.reject(new Error('Not allowed'));
        await removal;
      }),
    seen,
  };
};

// This allows a page to keep its last data or to show a deleted state.
const expectPageStayedUp = (seen: ReadonlyArray<string>) =>
  expect(seen.filter((name) => name === 'Loading' || name.startsWith('Error'))).toEqual([]);

describe.each(['from a query root', 'by its ID'] as const)(
  'a page that loads its record %s',
  (kind) => {
    const testById = kind === 'by its ID' ? test.fails : test;

    testById('stays up when the user deletes the record', async () => {
      const page = await renderPost(requests[kind]);
      await page.clickDelete();
      await page.confirm();
      expectPageStayedUp(page.seen);
    });

    testById('stays up when the server refuses the deletion', async () => {
      const page = await renderPost(requests[kind]);
      await page.clickDelete();
      await page.refuse();
      expectPageStayedUp(page.seen);
    });

    testById('stays up when someone else deletes the record', async () => {
      const page = await renderPost(requests[kind]);
      await page.deleteLive();
      expectPageStayedUp(page.seen);
    });
  },
);

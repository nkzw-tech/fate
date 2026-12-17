/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'vite-plus/test';
import { FateClient } from '../context.tsx';
// @ts-expect-error Remove this directive once fixed.
import { RequestBoundary } from '../index.tsx';
import { useRequest } from '../useRequest.tsx';
import { useView } from '../useView.tsx';

// @ts-expect-error React 🤷‍♂️
global.IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The proposed shape of what a `RequestBoundary` fallback receives: one entry
 * per `useRequest` suspended directly under that boundary. `key` matches
 * `client.getRequestKey(request, options)`.
 */
type PendingRequest = Readonly<{ key: string; roots: ReadonlyArray<string> }>;

type Post = { __typename: 'Post'; content: string; id: string };
type User = { __typename: 'User'; id: string; name: string };

const PostView = view<Post>()({ content: true, id: true });
const UserView = view<User>()({ id: true, name: true });

const roots = { post: clientRoot<Post, 'Post'>('Post'), user: clientRoot<User, 'User'>('User') };
const postRequest = { post: { id: 'post-1', view: PostView } };
const userRequest = { user: { id: 'user-1', view: UserView } };

const records = {
  Post: { __typename: 'Post', content: 'Hello', id: 'post-1' },
  User: { __typename: 'User', id: 'user-1', name: 'Ada' },
} as const;

const flushAsync = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const setup = () => {
  const reads = new Map<string, () => void>();
  const operations: Array<string> = [];
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: {
      fetchById: (type: string) =>
        new Promise((resolve) => {
          reads.set(type, () => resolve([records[type as keyof typeof records]]));
        }),
    },
    types: [
      { fields: { content: 'scalar' }, type: 'Post' },
      { fields: { name: 'scalar' }, type: 'User' },
    ],
  });
  client.onOperation(({ kind, name }) => {
    operations.push(`${kind}:${name}`);
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  return {
    client,
    container,
    keys: {
      post: client.getRequestKey(postRequest),
      user: client.getRequestKey(userRequest),
    },
    operations,
    async render(element: React.ReactNode) {
      await act(async () => {
        root.render(<FateClient client={client}>{element}</FateClient>);
        await flushAsync();
      });
    },
    async resolve(type: keyof typeof records) {
      await act(async () => {
        reads.get(type)!();
        await flushAsync();
      });
    },
    unmount: () => act(() => root.unmount()),
  };
};

const PostContent = () => {
  const { post } = useRequest<typeof postRequest, typeof roots>(postRequest);
  return <span>{useView(PostView, post).content}</span>;
};

const UserContent = () => {
  const { user } = useRequest<typeof userRequest, typeof roots>(userRequest);
  return <span>{useView(UserView, user).name}</span>;
};

const describePending = (pending: ReadonlyArray<PendingRequest>) =>
  pending
    .map(({ key, roots }) => ({ key, roots: [...roots] }))
    .toSorted((a, b) => a.roots.join().localeCompare(b.roots.join()));

test.fails('a RequestBoundary fallback receives the request its children are waiting on', async () => {
  const { container, keys, render, resolve, unmount } = setup();
  const seen: Array<ReadonlyArray<PendingRequest>> = [];

  try {
    await render(
      <RequestBoundary
        fallback={(pending: ReadonlyArray<PendingRequest>) => {
          seen.push(pending);
          return <span>Loading {pending.flatMap(({ roots }) => roots).join(', ')}</span>;
        }}
      >
        <PostContent />
      </RequestBoundary>,
    );

    expect(container.textContent).toBe('Loading post');
    expect(describePending(seen.at(-1)!)).toEqual([{ key: keys.post, roots: ['post'] }]);

    await resolve('Post');

    expect(container.textContent).toBe('Hello');
  } finally {
    unmount();
  }
});

test.fails('a resolved request leaves the fallback while its sibling is still pending', async () => {
  const { container, keys, render, resolve, unmount } = setup();
  const seen: Array<ReadonlyArray<PendingRequest>> = [];

  try {
    await render(
      <RequestBoundary
        fallback={(pending: ReadonlyArray<PendingRequest>) => {
          seen.push(pending);
          return <span>Loading</span>;
        }}
      >
        <PostContent />
        <UserContent />
      </RequestBoundary>,
    );

    expect(describePending(seen.at(-1)!)).toEqual([
      { key: keys.post, roots: ['post'] },
      { key: keys.user, roots: ['user'] },
    ]);

    await resolve('User');

    expect(container.textContent).toBe('Loading');
    expect(describePending(seen.at(-1)!)).toEqual([{ key: keys.post, roots: ['post'] }]);

    await resolve('Post');

    expect(container.textContent).toBe('HelloAda');
  } finally {
    unmount();
  }
});

test.fails('each boundary reports only the requests suspended under it, not under a nested boundary', async () => {
  const { container, keys, render, resolve, unmount } = setup();
  const outer: Array<ReadonlyArray<PendingRequest>> = [];
  const inner: Array<ReadonlyArray<PendingRequest>> = [];

  try {
    await render(
      <RequestBoundary
        fallback={(pending: ReadonlyArray<PendingRequest>) => {
          outer.push(pending);
          return <span>Loading page</span>;
        }}
      >
        <UserContent />
        <RequestBoundary
          fallback={(pending: ReadonlyArray<PendingRequest>) => {
            inner.push(pending);
            return <span>Loading post</span>;
          }}
        >
          <PostContent />
        </RequestBoundary>
      </RequestBoundary>,
    );

    expect(container.textContent).toBe('Loading page');
    expect(describePending(outer.at(-1)!)).toEqual([{ key: keys.user, roots: ['user'] }]);

    await resolve('User');

    expect(container.textContent).toBe('AdaLoading post');
    expect(describePending(inner.at(-1)!)).toEqual([{ key: keys.post, roots: ['post'] }]);

    await resolve('Post');

    expect(container.textContent).toBe('AdaHello');
  } finally {
    unmount();
  }
});

test('control: today an operation listener sees both reads, but nothing ties them to the boundary that shows', async () => {
  const { container, operations, render, resolve, unmount } = setup();

  try {
    await render(
      <>
        <Suspense fallback={<span>Loading post</span>}>
          <PostContent />
        </Suspense>
        <Suspense fallback={<span>Loading user</span>}>
          <UserContent />
        </Suspense>
      </>,
    );

    // Both fallbacks show and both reads started together. An app can only
    // guess which read belongs to which fallback from timing.
    expect(container.textContent).toBe('Loading postLoading user');
    expect(operations.toSorted()).toEqual(['byId:Post', 'byId:User']);

    await resolve('Post');
    await resolve('User');

    expect(container.textContent).toBe('HelloAda');
  } finally {
    unmount();
  }
});

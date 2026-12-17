/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, type RequestMode, view } from '@nkzw/fate';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { FateClient, useRequest, useView } from '../index.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

// `useRequest` falls back to `cache-first` when it gets no `mode`. A client-wide
// `requestMode` has to reach it too, or apps still pass `mode` to every hook.

type Post = { __typename: 'Post'; content: string; id: string };
const PostView = view<Post>()({ content: true, id: true });
const request = { post: { id: 'post-1', view: PostView } };
const HOUR = 3_600_000;

afterEach(() => {
  vi.restoreAllMocks();
});

const renderAfterTwoHours = async (
  clientMode: RequestMode | undefined,
  hookMode: RequestMode | undefined,
) => {
  let now = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  let content = 'Saved';
  const fetchById = vi.fn(async () => [{ __typename: 'Post', content, id: 'post-1' }]);
  const client = createClient({
    // @ts-expect-error `requestMode` does not exist yet. Remove this directive once fixed.
    requestMode: clientMode,
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types: [{ fields: { content: 'scalar' }, type: 'Post' }],
  });
  await client.request(request);
  now += 2 * HOUR;
  content = 'Updated';

  const Component = () => {
    const { post } = useRequest(request, hookMode ? { mode: hookMode } : undefined);
    return <span>{useView(PostView, post).content}</span>;
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <FateClient client={client}>
        <Suspense fallback="Loading">
          <Component />
        </Suspense>
      </FateClient>,
    );
  });
  await act(async () => {
    await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
  });
  expect(container.textContent).toBe('Updated');
  act(() => root.unmount());
};

test.fails('useRequest without a mode uses the client-wide requestMode', async () => {
  // Today the hook falls back to `cache-first`, so the two-hour-old read is
  // never revalidated and the transport is called only for the first read.
  await renderAfterTwoHours({ staleAfter: HOUR }, undefined);
});

test('control: useRequest with mode: { staleAfter } revalidates an old read today', async () => {
  await renderAfterTwoHours(undefined, { staleAfter: HOUR });
});

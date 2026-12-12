/**
 * @vitest-environment happy-dom
 */

import { clientRoot, clientValueRoot, createClient, defer, view } from '@nkzw/fate';
import { act, Suspense, use, useEffect, type ReactNode } from 'react';
import { expect, test, vi } from 'vite-plus/test';
import { FateClient, useListView, useRequest, useView, useViews } from '../index.tsx';
import renderHydrated from './renderHydrated.tsx';

type Comment = { __typename: 'Comment'; id: string; text: string };
type Post = { __typename: 'Post'; comments: Array<Comment>; id: string; title: string };

const CommentView = view<Comment>()({ id: true, text: true });
const commentsView = { items: { node: CommentView } };
const PostView = view<Post>()({ comments: defer(commentsView), id: true, title: true });
const request = { post: { id: 'post', view: PostView } };
const roots = { post: clientRoot('Post') };
const types = [
  { fields: { comments: { listOf: 'Comment' }, title: 'scalar' }, type: 'Post' },
  { fields: { text: 'scalar' }, type: 'Comment' },
] as const;

const postData = (title: string, comment: string) => ({
  __typename: 'Post',
  comments: [{ __typename: 'Comment', id: comment, text: comment }],
  id: 'post',
  title,
});

const writePost = (client: ReturnType<typeof createClient>, title: string, comment: string) =>
  client.write(
    'Post',
    postData(title, comment),
    new Set(['id', 'title', 'comments.id', 'comments.text']),
  );

function Preview({ onHydrate }: { onHydrate?: () => void }) {
  const { post } = useRequest(request);
  const { comments, title } = useView(PostView, post);
  const [items] = useListView(commentsView, comments);
  const rows = useViews(
    CommentView,
    items.map(({ node }) => node),
  );
  useEffect(() => onHydrate?.(), [onHydrate]);
  return (
    <p>
      {title}: {rows.map(({ text }) => text).join(', ')}
    </p>
  );
}

function Delay({ children, ready }: { children: ReactNode; ready?: Promise<void> }) {
  if (ready) {
    use(ready);
  }
  return children;
}

test('hydrates an empty view without a cached entity', async () => {
  const EmptyPostView = view<Post>()({});
  const request = { post: { id: 'missing', view: EmptyPostView } };
  const fetchById = vi.fn();
  const server = createClient({ roots, transport: { fetchById }, types });
  await server.request(request);
  const snapshot = server.dehydrate();
  const browser = createClient({ roots, transport: { fetchById }, types });
  browser.hydrate(snapshot);

  function Title() {
    const { post } = useRequest(request);
    return <p>{useView(EmptyPostView, post).__typename}</p>;
  }

  const { expectServerNodes, serverText } = await renderHydrated(
    <FateClient client={server}>
      <Title />
    </FateClient>,
    <FateClient client={browser} hydrationState={snapshot}>
      <Title />
    </FateClient>,
  );
  expect(serverText).toEqual(['Post']);
  expectServerNodes();
  expect(fetchById).not.toHaveBeenCalled();
});

test('hydrates a delayed boundary against the original data and then reads live updates', async () => {
  const server = createClient({ roots, types });
  writePost(server, 'Original', 'First');
  await server.request(request);
  const snapshot = server.dehydrate();
  const fetchById = vi.fn(async () => [postData('Unexpected', 'Unexpected')]);
  const browser = createClient({ roots, transport: { fetchById }, types });
  browser.hydrate(snapshot);
  const ready = Promise.withResolvers<void>();
  const onHydrate = vi.fn();
  const update = vi.fn(() => writePost(browser, 'Edited', 'Second'));
  const app = (ready?: Promise<void>) => (
    <>
      <button onClick={update} type="button">
        Update post
      </button>
      <Suspense fallback={null}>
        <Delay ready={ready}>
          <Preview onHydrate={onHydrate} />
        </Delay>
      </Suspense>
    </>
  );
  const { container, expectServerNodes, serverText } = await renderHydrated(
    <FateClient client={server}>{app()}</FateClient>,
    <FateClient client={browser} hydrationState={snapshot}>
      {app(ready.promise)}
    </FateClient>,
  );
  expect(serverText).toEqual(['Original: First']);
  await act(async () => container.querySelector('button')!.click());
  expect(update).toHaveBeenCalledOnce();
  expect(onHydrate).not.toHaveBeenCalled();
  expectServerNodes();
  expect(container.querySelector('p')?.textContent).toBe('Original: First');

  await act(async () => ready.resolve());
  expect(onHydrate).toHaveBeenCalledOnce();
  expectServerNodes();
  expect(container.querySelector('p')?.textContent).toBe('Edited: Second');
  expect(fetchById).not.toHaveBeenCalled();
});

test('uses the snapshot of an explicit client under a different provider', async () => {
  const server = createClient({ roots, types });
  writePost(server, 'Original', 'First');
  const snapshot = server.dehydrate();
  const browser = createClient({ roots, types });
  browser.hydrate(snapshot);
  writePost(browser, 'Edited', 'Second');
  const otherClient = createClient();
  const readTitle = (client: typeof browser) => {
    function Title() {
      const ref = client.ref<Post>('Post', 'post', PostView);
      return <p>{useView(PostView, ref, { client }).title}</p>;
    }
    return (
      <FateClient client={otherClient}>
        <Title />
      </FateClient>
    );
  };
  const { container, expectServerNodes } = await renderHydrated(
    <FateClient client={server}>{readTitle(server)}</FateClient>,
    <FateClient client={browser} hydrationState={snapshot}>
      {readTitle(browser)}
    </FateClient>,
  );
  expectServerNodes();
  expect(container.querySelector('p')?.textContent).toBe('Edited');
});

test.each(['success', 'failure'])(
  'keeps the server result visible during a network-only refresh after hydration (%s)',
  async (outcome) => {
    const roots = { title: clientValueRoot<string>() };
    const request = { title: { value: true } } as const;
    const fetchById = vi.fn();
    const server = createClient({
      roots,
      transport: { fetchById, fetchQuery: async () => 'Original' },
    });
    await server.request(request);
    const snapshot = server.dehydrate();
    const pending = Promise.withResolvers<string>();
    const onCommit = vi.fn();
    const fetchQuery = vi.fn(() => {
      expect(onCommit).toHaveBeenCalledOnce();
      return pending.promise;
    });
    const browser = createClient({ roots, transport: { fetchById, fetchQuery } });
    browser.hydrate(snapshot);
    function Title() {
      const { title } = useRequest(request, { mode: 'network-only' });
      useEffect(onCommit, []);
      return <p>{title}</p>;
    }
    const app = (
      <Suspense fallback="Refreshing">
        <Title />
      </Suspense>
    );
    const { container, expectServerNodes } = await renderHydrated(
      <FateClient client={server} hydrationState={snapshot}>
        {app}
      </FateClient>,
      <FateClient client={browser} hydrationState={snapshot}>
        {app}
      </FateClient>,
    );
    expectServerNodes();
    expect(fetchQuery).toHaveBeenCalledOnce();
    expect(container.textContent).toBe('Original');
    if (outcome === 'failure') {
      await expect(async () => {
        await act(async () => pending.reject(new Error('Refresh failed')));
      }).rejects.toThrow('Refresh failed');
      expect(fetchQuery).toHaveBeenCalledOnce();
      return;
    }
    await act(async () => pending.resolve('Updated'));
    expectServerNodes();
    expect(container.textContent).toBe('Updated');
  },
);

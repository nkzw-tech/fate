/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view, type ViewRef } from '@nkzw/fate';
import { act, memo, Suspense, use } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, test, vi } from 'vite-plus/test';
import { FateClient, useListView, useRequest, useView, useViews } from '../index.tsx';

// @ts-expect-error React act environment flag.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type User = { __typename: 'User'; id: string; name: string };
type Comment = { __typename: 'Comment'; id: string; text: string };
type Post = {
  __typename: 'Post';
  author: User;
  comments: Array<Comment>;
  id: string;
  title: string;
};

const UserView = view<User>()({ id: true, name: true });
const CommentView = view<Comment>()({ id: true, text: true });
const commentsView = { items: { node: CommentView } };
const PostView = view<Post>()({ author: UserView, comments: commentsView, id: true, title: true });
const request = { post: { id: 'post', view: PostView } };
const roots = { post: clientRoot('Post') };
const types = [
  {
    fields: { author: { type: 'User' }, comments: { listOf: 'Comment' }, title: 'scalar' },
    type: 'Post',
  },
  { fields: { name: 'scalar' }, type: 'User' },
  { fields: { text: 'scalar' }, type: 'Comment' },
] as const;

// Stands in for a boundary whose code or streamed HTML is not ready yet.
let gate: Promise<void> | null = null;

function Leaf({
  comments,
  user,
}: {
  comments: ReadonlyArray<ViewRef<'Comment'>>;
  user: ViewRef<'User'>;
}) {
  if (gate) {
    use(gate);
  }
  const { name } = useView(UserView, user);
  const texts = useViews(CommentView, comments).map(({ text }) => text);
  return (
    <span>
      {name}: {texts.join(', ')}
    </span>
  );
}

const Child = memo(function Child({ post }: { post: ViewRef<'Post'> }) {
  const { author, comments, title } = useView(PostView, post);
  const [items] = useListView(commentsView, comments);
  return (
    <article>
      <h1>{title}</h1>
      <Suspense fallback={null}>
        <Leaf comments={items.map(({ node }) => node)} user={author} />
      </Suspense>
    </article>
  );
});

const results = new Set<object>();

function Parent() {
  const result = useRequest(request);
  results.add(result);
  return <Child post={result.post} />;
}

test.each(['empty', 'records', 'lists', 'both'])(
  'keeps server HTML of nested boundaries below a request when hydration ends (disk %s)',
  async (disk) => {
    const server = createClient({ roots, types });
    server.write(
      'Post',
      {
        __typename: 'Post',
        author: { __typename: 'User', id: 'user', name: 'Ada' },
        comments: [{ __typename: 'Comment', id: 'comment', text: 'Hello' }],
        id: 'post',
        title: 'Title',
      },
      new Set(['author.id', 'author.name', 'comments.id', 'comments.text', 'id', 'title']),
    );
    await server.request(request);
    const snapshot = server.dehydrate();

    const container = document.createElement('div');
    container.innerHTML = renderToString(
      <FateClient client={server}>
        <Parent />
      </FateClient>,
    );
    const leaf = container.querySelector('span');
    expect(leaf?.textContent).toBe('Ada: Hello');

    const fetchById = vi.fn();
    const browser = createClient({ roots, transport: { fetchById }, types });
    if (disk !== 'empty') {
      const saved = server.store.dehydrate();
      browser.restorePersistenceData({
        rootLists: [],
        rootRequests: [],
        store: {
          coverage: disk === 'lists' ? [] : saved.coverage,
          lists: disk === 'records' ? [] : saved.lists,
          records: disk === 'lists' ? [] : saved.records,
        },
      });
    }
    browser.hydrate(snapshot);
    results.clear();
    const ready = Promise.withResolvers<void>();
    gate = ready.promise;
    const onRecoverableError = vi.fn();
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(
          container,
          <FateClient client={browser} hydrationState={snapshot}>
            <Parent />
          </FateClient>,
          { onRecoverableError },
        );
      });
      expect(container.querySelector('span')).toBe(leaf);

      await act(async () => ready.resolve());
      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(container.querySelector('span')).toBe(leaf);
      expect(results.size).toBe(1);
      expect(fetchById).not.toHaveBeenCalled();

      await act(async () => {
        browser.write(
          'Post',
          { __typename: 'Post', id: 'post', title: 'Edited' },
          new Set(['title']),
        );
        browser.write(
          'Comment',
          { __typename: 'Comment', id: 'comment', text: 'Bye' },
          new Set(['text']),
        );
      });
      expect(container.querySelector('h1')?.textContent).toBe('Edited');
      expect(container.querySelector('span')?.textContent).toBe('Ada: Bye');
    } finally {
      gate = null;
      await act(async () => root?.unmount());
    }
  },
);

/** @vitest-environment happy-dom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vite-plus/test';
import { createClient, FateClient, useOwners, view } from '../index.tsx';
// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type User = { __typename: 'User'; id: string };
type Post = { __typename: 'Post'; author: User; id: string };
type Page = { __typename: 'Page'; id: string; items: Array<Post> };
const authored = { field: 'author', type: 'Post', view: view<Post>()({ id: true }) } as const;
const pages = { field: 'items', type: 'Page', view: view<Page>()({ id: true }) } as const;
test('incoming relationships follow late arrival, removal, replacement and eviction without fetching', async () => {
  const fetchById = vi.fn();
  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [
      { type: 'User' },
      { fields: { author: { type: 'User' } }, type: 'Post' },
      { fields: { items: { listOf: 'Post' } }, type: 'Page' },
    ],
  });
  const user = client.ref('User', 'x', view<User>()({ id: true }));
  // @ts-expect-error A page owns posts through items, not users.
  client.owners(user, pages);
  const host = document.createElement('div');
  const root = createRoot(host);
  let renders = 0;
  function Reader() {
    renders++;
    const posts = useOwners(user, authored);
    const memberships = useOwners(
      posts.map(({ owner }) => owner),
      pages,
    );
    return <>{memberships.map(({ owner, target }) => owner.id + '-' + target.id).join(',')}</>;
  }
  const show = (id: string, present = true) =>
    client.write(
      'Page',
      { id, items: present ? [{ author: { id: 'x' }, id: 'post' }] : [] },
      new Set(['id', 'items.id', 'items.author.id']),
    );
  await act(async () =>
    root.render(
      <FateClient client={client}>
        <Reader />
      </FateClient>,
    ),
  );
  expect(host.textContent).toBe('');
  await act(async () => {
    show('a');
  });
  expect(host.textContent).toBe('a-post');
  let rollback!: () => void;
  await act(async () => {
    rollback = client.store.optimisticUpdate(() => show('a', false));
  });
  expect(host.textContent).toBe('');
  await act(async () => rollback());
  expect(host.textContent).toBe('a-post');
  const before = renders;
  await act(async () => {
    client.write('Post', { author: { id: 'y' }, id: 'unrelated' }, new Set(['id', 'author.id']));
  });
  expect(renders).toBe(before);
  await act(async () => {
    show('a', false);
  });
  expect(host.textContent).toBe('');
  await act(async () => {
    show('a');
    show('b');
  });
  expect(host.textContent).toBe('a-post,b-post');
  await act(async () => {
    client.deleteRecord('Page', 'a');
  });
  expect(host.textContent).toBe('b-post');
  expect(client.owners(user, authored)[0]?.owner.id).toBe('post');
  await act(async () => {
    client.deleteRecord('Post', 'post');
  });
  expect(host.textContent).toBe('');
  expect(fetchById).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

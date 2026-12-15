import { expect, test, vi } from 'vite-plus/test';
import { createResolver, dataView, list, reference, resolver } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createSourcePlan } from '../source.ts';

const user = dataView<{ id: string; name: string }>('User')({ id: true, name: true });
const users = { id: 'id', view: user };
const post = dataView<{ authorId: string; id: string }>('Post')({
  author: reference(user, { from: 'authorId' }),
  authorId: resolver({ resolve: () => 'redacted' }),
  id: true,
});
const posts = [
  { authorId: 'a', id: '1' },
  { authorId: 'b', id: '2' },
  { authorId: 'c', id: '3' },
];

test('ordinary plan resolvers still work as array callbacks', async () => {
  const rows = [
    { id: '1', name: 'Ada' },
    { id: '2', name: 'Grace' },
  ];
  const select = ['name'];
  const plan = createSourcePlan({ select, source: users });
  const standalone = createResolver({ select, view: user });
  expect(await Promise.all(rows.map(standalone.resolve))).toEqual(rows);
  expect(await Promise.all(rows.map(plan.resolve))).toEqual(rows);
});

test('references use the stored key before sibling redaction and preserve the executor receiver', async () => {
  const registry = createSourceRegistry([
    [
      users,
      {
        async byIds({ ids }) {
          expect(this).toBe(registry.get(users));
          return ids.map((id) => ({ id, name: id }));
        },
      },
    ],
  ]);
  const plan = createSourcePlan({
    registry,
    select: ['author.name', 'authorId'],
    source: { id: 'id', view: post },
  });
  expect(await plan.resolve(posts[0])).toEqual({
    author: { id: 'a', name: 'a' },
    authorId: 'redacted',
    id: '1',
  });
});

test('skip nested records outside the selected window', async () => {
  const feed = dataView<{ id: string; posts: typeof posts }>('Feed')({
    id: true,
    posts: list(post),
  });
  const byIds = vi.fn(async ({ ids }: { ids: Array<string> }) =>
    ids.map((id) => ({ id, name: id })),
  );
  const registry = createSourceRegistry([[users, { byIds }]]);
  const plan = createSourcePlan({
    args: { posts: { after: '1', first: 1 } },
    registry,
    select: ['posts.author.name'],
    source: { id: 'id', view: feed },
  });
  expect(await plan.resolve({ id: 'feed', posts })).toMatchObject({
    posts: { items: [{ node: { author: { id: 'b', name: 'b' } } }] },
  });
  expect(byIds).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ids: ['b'] }));
});

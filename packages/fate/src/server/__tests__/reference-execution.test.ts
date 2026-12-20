import { expect, test, vi } from 'vite-plus/test';
import type { AnyRecord } from '../../types.ts';
import type { DataView } from '../dataView.ts';
import { createResolver, dataView, list, reference, resolver, field, memo } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { toPrismaSelect } from '../prismaSelect.ts';
import { readReferences } from '../reference-reads.ts';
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
    registry,
    select: ['posts.author.name'],
    selectionArgs: { posts: { after: '1', first: 1 } },
    source: { id: 'id', view: feed },
  });
  expect(await plan.resolve({ id: 'feed', posts })).toMatchObject({
    posts: { items: [{ node: { author: { id: 'b', name: 'b' } } }] },
  });
  expect(byIds).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ids: ['b'] }));
});

test('memos select nested dependencies privately and resolve fields once', async () => {
  const name = vi.fn(() => 'Ada');
  const target = dataView<{ id: string }>('Person')({
    id: true,
    name: resolver({ resolve: name }),
  });
  const account = dataView<{ id: string; personId: string }>('Account')({
    id: true,
    person: reference(target, { from: 'personId' }),
  });
  type Story = { account: { id: string; person?: { name: string } }; id: string };
  const byline = memo({
    resolve: (_row: Story, { account }: { account: { person: { name: string } | null } | null }) =>
      'By ' + account?.person?.name,
    select: { account: { person: { name: true } } },
  });
  const story = dataView<Story>('Story')({
    account: reference(account),
    byline,
    id: true,
  });
  const registry = createSourceRegistry([
    [{ id: 'id', view: account }, { byIds: async () => [{ id: '1', personId: '2' }] }],
    [{ id: 'id', view: target }, { byIds: async () => [{ id: '2' }] }],
  ]);
  const read = (...select: Array<string>) =>
    createSourcePlan({ registry, select, source: { id: 'id', view: story } }).resolve({
      account: { id: '1' },
      id: 's',
    });
  expect(await read('byline')).toEqual({ byline: 'By Ada', id: 's' });
  expect(await read('account.person.id', 'byline')).toEqual({
    account: { id: '1', person: { id: '2' } },
    byline: 'By Ada',
    id: 's',
  });
  expect(await read('byline', 'account.person.name')).toEqual({
    account: { id: '1', person: { id: '2', name: 'Ada' } },
    byline: 'By Ada',
    id: 's',
  });
  expect(await read('account.person', 'byline')).toEqual({
    account: { id: '1', person: { id: '2' } },
    byline: 'By Ada',
    id: 's',
  });
  expect(name).toHaveBeenCalledTimes(4);
});

test('a memo on a reference needs only the local key from the adapter', () => {
  const view = dataView<{ authorId: string; id: string }>('Article')({
    author: reference(user, { from: 'authorId' }),
    id: true,
    label: memo({ resolve: (_, { name }) => name, select: { name: field('author.name') } }),
  });
  const plan = createSourcePlan({
    registry: new Map(),
    select: ['label'],
    source: { id: 'id', view },
  });
  expect(toPrismaSelect(plan)).toEqual({ authorId: true, id: true });
});

test.each(['author', 'author.posts.title', 'embedded.author.name'])(
  'reject unsupported memo path %s instead of exposing other selections or a raw reference',
  (path) => {
    const writer = dataView<{ id: string }>('Writer')({
      id: true,
      posts: list({ Post: post }, { queryByOwner: async () => new Map(), typeName: 'Entries' }),
    });
    const view = dataView<{ id: string }>('Story')({
      author: reference(writer),
      embedded: post,
      id: true,
      label: memo({ resolve: (_, { value }) => value, select: { value: field(path) } }),
    });
    expect(() =>
      createSourcePlan({ registry: new Map(), select: ['label'], source: { id: 'id', view } }),
    ).toThrow(/memo dependency/);
  },
);

test('reference memos only run on visible owners, including nested pages', async () => {
  const resolve = vi.fn((_: unknown, { name }: { name: unknown }) => String(name));
  const item = dataView<{ authorId: string; id: string }>('Article')({
    author: reference(user, { from: 'authorId' }),
    id: true,
    label: memo({ resolve, select: { name: field('author.name') } }),
  });
  const registry = createSourceRegistry([
    [users, { byIds: async ({ ids }) => ids.map((id) => ({ id, name: id })) }],
  ]);
  const plan = createSourcePlan(
    { registry, select: ['label'], source: { id: 'id', view: item } },
    { direction: 'forward', take: 2 },
  );
  expect((await plan.resolveMany(posts))[0]).toEqual({ id: '1', label: 'a' });
  expect(resolve).toHaveBeenCalledTimes(1);
  const feed = dataView<{ id: string; posts: typeof posts }>('Feed')({
    id: true,
    posts: list(item),
  });
  const nested = createSourcePlan({
    registry,
    select: ['posts.label'],
    selectionArgs: { posts: { last: 1 } },
    source: { id: 'id', view: feed },
  });
  expect(await nested.resolve({ id: 'f', posts })).toMatchObject({
    posts: { items: [{ node: { label: 'c' } }] },
  });
  expect(resolve).toHaveBeenCalledTimes(2);
});

test('recursive references allow finite selections and reject circular memo dependencies', async () => {
  type Category = { id: string; parentId: string };
  const view: DataView<Category> = dataView<Category>('Category')({
    id: true,
    get label() {
      return memo({ resolve: (_, { label }) => label, select: { label: field('parent.label') } });
    },
    get parent() {
      return reference(view, { from: 'parentId' });
    },
  });
  const source = { id: 'id', view };
  const item = { id: 'a', parentId: 'a' };
  const registry = createSourceRegistry([[source, { byIds: async () => [item] }]]);
  const plan = (select: string) => createSourcePlan({ registry, select: [select], source });
  expect(await plan('parent.parent.id').resolve(item)).toEqual({
    id: 'a',
    parent: { id: 'a', parent: { id: 'a' } },
  });
  expect(() => plan('label')).toThrow(/Circular memo dependency/);
});

test('a memo reused across different views is not a circular dependency', () => {
  type Category = { id: string; parentId: string };
  const label = memo({
    resolve: (_, { value }) => value,
    select: { value: field('parent.label') },
  });
  const child = (name: string, parent: DataView<AnyRecord>) =>
    dataView<Category>(name)({
      id: true,
      label,
      parent: reference(parent, { from: 'parentId' }),
    });
  const root = dataView<{ id: string; label: string }>('Root')({ id: true, label: true });
  const view = child('Third', child('Second', child('First', root)));
  expect(() =>
    createSourcePlan({ registry: new Map(), select: ['label'], source: { id: 'id', view } }),
  ).not.toThrow();
});

test('preserves ID order across cached, pending and missing rows', async () => {
  const scope = { ctx: undefined, registry: new Map() };
  const fetch = vi.fn(async (ids: Array<string>) =>
    ids.flatMap((id) => (id === 'missing' ? [] : [{ id }])),
  );
  const read = (ids: Array<string>) =>
    readReferences(scope, users, { select: ['name'] }, ids, fetch);
  await read(['a', 'c']);
  expect(await read(['b', 'a', 'missing', 'c', 'b'])).toEqual([
    { id: 'b' },
    { id: 'a' },
    { id: 'c' },
    { id: 'b' },
  ]);
  expect(fetch.mock.calls).toEqual([[['a', 'c']], [['b', 'missing']]]);
});

test('a reference with a lower page limit cannot truncate another read', async () => {
  const scope = { ctx: undefined, registry: new Map() };
  const read = (maxPageSize: number) =>
    readReferences(scope, users, { maxPageSize, select: ['id', 'things.id'] }, ['a'], async () => [
      { id: 'a', take: maxPageSize + 1 },
    ]);
  expect(await Promise.all([read(1), read(4)])).toEqual([
    [{ id: 'a', take: 2 }],
    [{ id: 'a', take: 5 }],
  ]);
});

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

test('nested references and visible fields locate the page once per request', async () => {
  const cursor = vi.fn(() => '1');
  const rows = [
    {
      authorId: 'a',
      get id() {
        return cursor();
      },
    },
    posts[1],
    posts[2],
  ];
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
    select: ['posts.author.name', 'posts.authorId'],
    selectionArgs: { posts: { after: '1', first: 1 } },
    source: { id: 'id', view: feed },
  });
  for (let request = 1; request <= 2; request++) {
    expect(await plan.resolve({ id: 'feed', posts: rows })).toMatchObject({
      posts: { items: [{ node: { author: { id: 'b', name: 'b' }, authorId: 'redacted' } }] },
    });
    expect(cursor).toHaveBeenCalledTimes(request);
    expect(byIds).toHaveBeenCalledTimes(request);
    expect(byIds).toHaveBeenLastCalledWith(expect.objectContaining({ ids: ['b'] }));
  }
});

test('a nested resolver and its references do not position a page by an undeclared ID', async () => {
  const entries = [
    { authorId: 'a', id: 'internal', title: 'A' },
    { authorId: 'b', id: 'other', title: 'B' },
  ];
  const entry = dataView<{ authorId: string; title: string }>('Entry')({
    author: reference(user, { from: 'authorId' }),
    title: resolver({ resolve: ({ title }) => title, select: { title: true } }),
  });
  const feed = dataView<{ entries: typeof entries; id: string }>('Feed')({
    entries: list(entry),
    id: true,
  });
  const byIds = vi.fn(async ({ ids }: { ids: Array<string> }) =>
    ids.map((id) => ({ id, name: id })),
  );
  const plan = createSourcePlan({
    registry: createSourceRegistry([[users, { byIds }]]),
    select: ['entries.author.name', 'entries.title'],
    selectionArgs: { entries: { after: 'internal', first: 1 } },
    source: { id: 'id', view: feed },
  });
  expect(await plan.resolve({ entries, id: 'feed' })).toMatchObject({
    entries: { items: [{ node: { author: { name: 'a' }, title: 'A' } }] },
  });
  expect(byIds).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ids: ['a'] }));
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

test('nested cursor resolution runs concurrently across owners before batching references', async () => {
  const byIds = vi.fn(async ({ ids }: { ids: Array<string> }) =>
    ids.map((id) => ({ id, name: id })),
  );
  let active = 0;
  let peak = 0;
  const article = dataView<(typeof posts)[number]>('Article')({
    author: reference(user, { from: 'authorId' }),
    id: resolver({
      resolve: async ({ id }) => {
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        --active;
        return 'public-' + id;
      },
    }),
  });
  const view = dataView<{ id: string; posts: typeof posts }>('Feed')({
    id: true,
    posts: list(article),
  });
  const plan = createSourcePlan({
    registry: createSourceRegistry([[users, { byIds }]]),
    select: ['posts.author.name'],
    selectionArgs: { posts: { after: 'public-1', first: 1 } },
    source: { id: 'id', view },
  });
  await plan.resolveMany([
    { id: 'left', posts: posts.slice(0, 2) },
    { id: 'right', posts: [posts[0], posts[2]] },
  ]);
  expect(peak).toBe(4);
  expect(byIds).toHaveBeenCalledOnce();
  expect(byIds.mock.calls[0][0].ids).toEqual(['b', 'c']);
});

test.each([
  { after: 'public-1', first: 1 },
  { before: 'public-3', last: 1 },
])('nested references keep the resolved cursor window %o', async (args) => {
  const byIds = vi.fn(async ({ ids }: { ids: Array<string> }) =>
    ids.map((id) => ({ id, name: id })),
  );
  const registry = createSourceRegistry([[users, { byIds }]]);
  const resolve = vi.fn(async ({ id }: { id: string }) => 'public-' + id);
  const article = dataView<(typeof posts)[number]>('Article')({
    author: reference(user, { from: 'authorId' }),
    id: resolver({ resolve }),
    label: memo({ resolve: (_, { name }) => name, select: { name: field('author.name') } }),
  });
  const view = dataView<{ id: string; posts: typeof posts }>('Feed')({
    id: true,
    posts: list(article),
  });
  const read = (select: Array<string>) =>
    createSourcePlan({
      registry,
      select,
      selectionArgs: { posts: args },
      source: { id: 'id', view },
    }).resolve({ id: 'f', posts });
  const plain = await read(['posts.id']);
  resolve.mockClear();
  const result = await read(['posts.id', 'posts.author.name', 'posts.label']);
  expect(result).toMatchObject(plain);
  expect(result).toMatchObject({
    posts: {
      items: [{ cursor: 'public-2', node: { author: { name: 'b' }, id: 'public-2', label: 'b' } }],
    },
  });
  expect(byIds).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ids: ['b'] }));
  expect(resolve).toHaveBeenCalledTimes(posts.length);
});

test('a memo cursor waits for its own reference before paging other reference reads', async () => {
  const registry = createSourceRegistry([
    [users, { byIds: async ({ ids }) => ids.map((id) => ({ id, name: 'public-' + id })) }],
  ]);
  const resolve = vi.fn((_: unknown, { name }: { name: unknown }) => String(name));
  const title = vi.fn(({ id }: { id: string }) => id);
  const article = dataView<(typeof posts)[number]>('Article')({
    author: reference(user, { from: 'authorId' }),
    id: memo({ resolve, select: { name: field('author.name') } }),
    reviewer: reference(user, { from: 'id' }),
    title: resolver({ resolve: title }),
  });
  const view = dataView<{ id: string; posts: typeof posts }>('Feed')({
    id: true,
    posts: list(article),
  });
  const plan = createSourcePlan({
    registry,
    select: ['posts.reviewer.name'],
    selectionArgs: { posts: { after: 'public-a', first: 1 } },
    source: { id: 'id', view },
  });
  expect(await plan.resolve({ id: 'f', posts })).toMatchObject({
    posts: { items: [{ cursor: 'public-b', node: { reviewer: { name: 'public-2' } } }] },
  });
  expect(resolve).toHaveBeenCalledTimes(posts.length);
  const onlyDependency = createSourcePlan({
    registry,
    select: ['posts.title'],
    selectionArgs: { posts: { after: 'public-a', first: 1 } },
    source: { id: 'id', view },
  });
  expect(await onlyDependency.resolve({ id: 'f', posts })).toMatchObject({
    posts: { items: [{ node: { title: '2' } }] },
  });
  expect(title).toHaveBeenCalledOnce();
});

test('a nested reference selection leaves an embedded cursor input intact', async () => {
  const registry = createSourceRegistry([
    [users, { byIds: async ({ ids }) => ids.map((id) => ({ id, name: id })) }],
  ]);
  const detail = dataView<(typeof posts)[number]>('Detail')({
    author: reference(user, { from: 'authorId' }),
    authorId: true,
    id: true,
  });
  const article = dataView<{ detail: (typeof posts)[number]; id: string }>('Article')({
    detail,
    id: memo({
      resolve: (_, { key }) => 'public-' + key,
      select: { key: field('detail.authorId') },
    }),
  });
  const rows = posts.map((detail) => ({ detail, id: detail.id }));
  const view = dataView<{ id: string; rows: typeof rows }>('Feed')({
    id: true,
    rows: list(article),
  });
  const plan = createSourcePlan({
    registry,
    select: ['rows.detail.author.name'],
    selectionArgs: { rows: { after: 'public-a', first: 1 } },
    source: { id: 'id', view },
  });
  expect(await plan.resolve({ id: 'f', rows })).toMatchObject({
    rows: { items: [{ cursor: 'public-b', node: { detail: { author: { name: 'b' } } } }] },
  });
});

test('computed cursors reuse nested list inputs when projecting the visible page', async () => {
  const code = vi.fn(({ id }: { id: string }) => id);
  const child = dataView<{ id: string }>('Child')({ code: resolver({ resolve: code }), id: true });
  const rows = posts.map(({ authorId, id }) => ({ authorId, children: [{ id }], id }));
  const article = dataView<(typeof rows)[number]>('Article')({
    author: reference(user, { from: 'authorId' }),
    children: list(child),
    id: memo({
      resolve: (_, { children }) => 'public-' + children[0].code,
      select: { children: { code: true } },
    }),
  });
  const view = dataView<{ id: string; rows: typeof rows }>('Feed')({
    id: true,
    rows: list(article),
  });
  const plan = createSourcePlan({
    registry: createSourceRegistry([
      [users, { byIds: async ({ ids }) => ids.map((id) => ({ id, name: id })) }],
    ]),
    select: ['rows.children.code', 'rows.author.name', 'rows.id'],
    selectionArgs: { rows: { after: 'public-1', first: 1 } },
    source: { id: 'id', view },
  });
  const result = await plan.resolve({ id: 'feed', rows });
  expect(result).toMatchObject({
    rows: { items: [{ node: { children: { items: [{ node: { code: '2' } }] }, id: 'public-2' } }] },
  });
  expect(code).toHaveBeenCalledTimes(rows.length);
});

test('references batch only when their remaining projection agrees', async () => {
  const scope = { ctx: undefined, registry: new Map() };
  const select = ['id', 'name', 'label'];
  const narrow = vi.fn(async (ids: Array<string>) => ids.map((id) => ({ id, label: 'B' })));
  const full = vi.fn(async (ids: Array<string>) =>
    ids.map((id) => ({ id, label: 'B', name: 'A' })),
  );
  const visible = (id: string) =>
    readReferences(scope, users, { prepared: new Set(['id', 'name']), select }, [id], narrow);
  const records = await Promise.all([
    visible('a'),
    readReferences(scope, users, { select }, ['a'], full),
    visible('b'),
  ]);
  expect(records).toEqual([
    [{ id: 'a', label: 'B' }],
    [{ id: 'a', label: 'B', name: 'A' }],
    [{ id: 'b', label: 'B' }],
  ]);
  expect(narrow).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
  expect(full).toHaveBeenCalledExactlyOnceWith(['a']);
});

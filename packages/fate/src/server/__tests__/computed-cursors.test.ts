import { initTRPC } from '@trpc/server';
import { test, expect, vi } from 'vite-plus/test';
import { resolveConnection, withConnection } from '../connection.ts';
import { createResolver, dataView, list, memo, reference, resolver } from '../dataView.ts';
import { createSourceRegistry, resolveSourcePage } from '../executor.ts';
import { toPrismaSelect } from '../prismaSelect.ts';
import { createSourcePlan } from '../source.ts';
import { createSourceProcedures } from '../sourceRouter.ts';

function fixture(same = false, backward = false, storedName = false) {
  const names: Array<string> = [];
  const labels: Array<string> = [];
  const titles: Array<string> = [];
  const ids: Array<string> = [];
  const calls: Array<{ fields: Array<string>; ids: Array<string> }> = [];
  type User = { id: string; key: string; name: string; text: string };
  const user = dataView<User>('User')({
    greeting: memo({
      resolve: (row: { name?: string }, { name }) => (row.name === name ? 'hi ' + name : 'missing'),
      select: { name: true },
    }),
    id: true,
    label: resolver({
      resolve: ({ id, text }) => {
        labels.push(id);
        if (id === 'c') {
          throw new Error('off-page label');
        }
        return text;
      },
      select: { text: true },
    }),
    name: storedName
      ? true
      : resolver({
          resolve: ({ key }) => {
            names.push(key);
            return key;
          },
          select: { key: true },
        }),
  });
  const rows = (prefix: string) =>
    ['a', 'b', 'c'].map((authorId, index) => ({
      authorId: prefix + authorId,
      id: same ? 'public-' + prefix + authorId : prefix + index,
    }));
  const post = dataView<ReturnType<typeof rows>[number]>('Post')({
    author: reference(user, { from: 'authorId' }),
    id: memo({
      resolve: (_, { author }: { author: { name: string } | null }) => {
        if (!author) {
          throw new Error('no author for cursor');
        }
        ids.push(author.name);
        return 'public-' + author.name;
      },
      select: { author: { name: true } },
    }),
    reviewer: reference(user, { from: 'id' }),
    summary: memo({
      resolve: (_, { author }: { author: { label: string } | null }) => author?.label,
      select: { author: { label: true } },
    }),
    title: resolver({
      resolve: ({ authorId }) => {
        titles.push(authorId);
        return authorId;
      },
      select: { authorId: true },
    }),
  });
  const view = dataView<{ id: string; posts: ReturnType<typeof rows> }>('Feed')({
    id: true,
    posts: list(post),
  });
  const source = { id: 'id', view };
  const feeds = [
    { id: 'visible', posts: rows('') },
    { id: 'hidden', posts: rows('hidden') },
  ];
  const registry = createSourceRegistry([
    [source, { connection: async () => (backward ? feeds.toReversed() : feeds) }],
    [
      { id: 'id', view: user },
      {
        byIds: async ({ ids, plan }) => {
          calls.push({ fields: Object.keys(toPrismaSelect(plan)).sort(), ids });
          return ids.map((id) => ({
            id,
            key: id,
            label: 'stored',
            name: storedName ? id : 'raw',
            text: 'label ' + id,
          }));
        },
      },
    ],
  ]);
  const selectionArgs = {
    posts: backward ? { before: 'public-c', last: 1 } : { after: 'public-a', first: 1 },
  };
  return { calls, feeds, ids, labels, names, registry, selectionArgs, source, titles };
}

for (const backward of [false, true]) {
  for (const same of [false, true]) {
    const tag = (backward ? 'backward' : 'forward') + (same ? ' same' : ' distinct');
    test('outer lookahead ' + tag, async () => {
      const { calls, ids, names, registry, selectionArgs, source, titles } = fixture(
        same,
        backward,
      );
      const connection = await resolveConnection({
        ctx: {},
        input: {
          args: backward ? { last: 1 } : { first: 1 },
          select: ['posts.title'],
          selectionArgs,
        },
        query: (options) => resolveSourcePage({ ...options, registry, source }),
      });
      expect(connection.items).toHaveLength(1);
      expect(connection.pagination).toMatchObject({ hasNext: !backward, hasPrevious: backward });
      expect(connection.items[0].node).toMatchObject({
        id: 'visible',
        posts: { items: [{ cursor: 'public-b', node: { title: 'b' } }] },
      });
      expect(names).toEqual(['a', 'b', 'c']);
      expect(ids).toEqual(names);
      expect(titles).toEqual(['b']);
      expect(calls).toEqual([{ fields: ['id', 'key'], ids: names }]);
    });
    for (const field of ['author.label', 'summary', 'author.greeting', 'author.name']) {
      test('projection ' + field + ' ' + tag, async () => {
        const { calls, feeds, ids, labels, names, registry, selectionArgs, source } = fixture(
          same,
          backward,
        );
        const result = await createSourcePlan({
          registry,
          select: ['posts.' + field],
          selectionArgs,
          source,
        }).resolve(feeds[0]);
        const node =
          field === 'summary'
            ? { summary: 'label b' }
            : {
                author: {
                  [field.split('.')[1]]:
                    field === 'author.name' ? 'b' : field === 'author.label' ? 'label b' : 'hi b',
                  id: 'b',
                },
              };
        expect(result.posts).toMatchObject({ items: [{ cursor: 'public-b', node }] });
        expect((result.posts as { items: Array<{ node: unknown }> }).items[0].node).toEqual(node);
        expect(names).toEqual(['a', 'b', 'c']);
        expect(ids).toEqual(names);
        expect(labels).toEqual(field === 'summary' || field === 'author.label' ? ['b'] : []);
        if (field === 'author.name' || field === 'author.greeting') {
          expect(calls).toHaveLength(1);
        }
        if (field === 'author.label' || field === 'summary') {
          expect(calls).toEqual([
            { fields: ['id', 'key'], ids: ['a', 'b', 'c'] },
            { fields: ['id', 'text'], ids: ['b'] },
          ]);
        }
      });
    }
  }
}

test('distinct pages share reads and unrelated references stay batched', async () => {
  const { calls, feeds, ids, labels, names, registry, selectionArgs, source } = fixture(
    false,
    false,
  );
  const result = await createSourcePlan({
    registry,
    select: ['posts.author.label', 'posts.author.name', 'posts.reviewer.name'],
    selectionArgs,
    source,
  }).resolveMany(feeds);
  expect(result).toMatchObject([
    {
      posts: {
        items: [{ node: { author: { label: 'label b', name: 'b' }, reviewer: { name: '1' } } }],
      },
    },
    {
      posts: {
        items: [
          {
            node: {
              author: { label: 'label hiddena', name: 'hiddena' },
              reviewer: { name: 'hidden0' },
            },
          },
        ],
      },
    },
  ]);
  expect(ids).toHaveLength(6);
  expect(names).toHaveLength(8);
  expect(labels).toEqual(['b', 'hiddena']);
  expect(calls.filter(({ ids }) => ids.includes('1')).map(({ ids }) => ids)).toEqual([
    ['1', 'hidden0'],
  ]);
});

test('repeated visible owners share author resolution', async () => {
  const { calls, feeds, ids, labels, names, registry, selectionArgs, source } = fixture(
    false,
    false,
  );
  await createSourcePlan({
    registry,
    select: ['posts.author.label', 'posts.summary', 'posts.author.greeting'],
    selectionArgs,
    source,
  }).resolveMany([feeds[0], { id: 'another', posts: feeds[0].posts.map((row) => ({ ...row })) }]);
  expect(ids).toHaveLength(6);
  expect(names).toEqual(['a', 'b', 'c']);
  expect(labels).toEqual(['b']);
  expect(calls.map((call) => call.ids)).toEqual([['a', 'b', 'c'], ['b']]);
});

test('a stored cursor input cannot supply a computed field on the visible row', async () => {
  const { calls, feeds, labels, registry, selectionArgs, source } = fixture(false, false, true);
  const plan = createSourcePlan({
    registry,
    select: ['posts.author.name', 'posts.author.label'],
    selectionArgs,
    source,
  });
  expect(await plan.resolve(feeds[0])).toMatchObject({
    posts: { items: [{ cursor: 'public-b', node: { author: { label: 'label b', name: 'b' } } }] },
  });
  expect(labels).toEqual(['b']);
  expect(calls).toEqual([
    { fields: ['id', 'name'], ids: ['a', 'b', 'c'] },
    { fields: ['id', 'text'], ids: ['b'] },
  ]);
});

test('a zero-size window applies only to resolveMany', async () => {
  const { calls, feeds, registry, selectionArgs, source } = fixture();
  const plan = createSourcePlan(
    { registry, select: ['posts.title'], selectionArgs, source },
    { direction: 'forward', take: 1 },
  );
  expect(await plan.resolveMany(feeds)).toEqual([{ id: 'visible' }, { id: 'hidden' }]);
  expect(calls).toHaveLength(0);
  expect(await plan.resolve(feeds[0])).toMatchObject({ id: 'visible' });
});

test('built-in tRPC pagination resolves just the visible page', async () => {
  const { names, registry, selectionArgs, source } = fixture();
  const t = initTRPC.create();
  const procedures = createSourceProcedures({
    createConnectionProcedure: withConnection(t.procedure),
    list: true,
    procedure: t.procedure,
    registry,
    source,
  });
  const caller = t.router(procedures).createCaller({});
  const page = await caller.list({ args: { first: 1 }, select: ['posts.title'], selectionArgs });
  expect(page).toMatchObject({
    items: [{ node: { id: 'visible' } }],
    pagination: { hasNext: true },
  });
  expect(names).toEqual(['a', 'b', 'c']);
});

test('a custom tRPC query receives the full array and can wrap the built-in procedure', async () => {
  const { names, registry, selectionArgs, source } = fixture();
  const t = initTRPC.create();
  const connection = withConnection(t.procedure);
  const seen = vi.fn();
  const procedures = createSourceProcedures({
    createConnectionProcedure: (options) =>
      connection({
        ...options,
        query: async (args) => {
          const rows = await options.query(args);
          seen(rows);
          return rows;
        },
      }),
    list: true,
    procedure: t.procedure,
    registry,
    source,
  });
  const caller = t.router(procedures).createCaller({});
  expect(await caller.list({ args: { first: 1 }, select: ['id'] })).toMatchObject({
    items: [{ node: { id: 'visible' } }],
    pagination: { hasNext: true },
  });
  expect(seen).toHaveBeenCalledExactlyOnceWith([{ id: 'visible' }, { id: 'hidden' }]);
  await caller.list({ args: { first: 1 }, select: ['posts.author.name'], selectionArgs });
  expect(names).toEqual(['a', 'b', 'c']);
});

test('nested cursors keep the outer byline and inner author name on the same reference', async () => {
  const author = dataView<{ id: string; label: string; name: string }>('Author')({
    id: true,
    label: true,
    name: true,
  });
  const articles = ['a', 'b', 'c'].map((id) => ({
    id,
    stories: ['z', id].map((authorId) => ({ authorId, id: 'raw-' + authorId })),
  }));
  type Article = (typeof articles)[number];
  const story = dataView<Article['stories'][number]>('Story')({
    author: reference(author, { from: 'authorId' }),
    byline: memo({
      resolve: (_, { author }: { author: { label: string } | null }) => author?.label,
      select: { author: { label: true } },
    }),
    id: memo({
      resolve: (_, { author }: { author: { name: string } | null }) => author?.name,
      select: { author: { name: true } },
    }),
  });
  const article = dataView<Article>('Article')({
    id: memo({
      resolve: (_, { stories }) => stories[0].byline,
      select: { stories: { byline: true } },
    }),
    stories: list(story),
  });
  const view = dataView<{ articles: typeof articles; id: string }>('Feed')({
    articles: list(article),
    id: true,
  });
  const plan = createSourcePlan({
    registry: createSourceRegistry([
      [
        { id: 'id', view: author },
        { byIds: async ({ ids }) => ids.map((id) => ({ id, label: id.toUpperCase(), name: id })) },
      ],
    ]),
    select: ['articles.id', 'articles.stories.byline'],
    selectionArgs: {
      articles: { after: 'A', first: 1 },
      'articles.stories': { after: 'z', first: 1 },
    },
    source: { id: 'id', view },
  });
  const result = await plan.resolve({ articles, id: 'feed' });
  expect(result.articles).toMatchObject({
    items: [
      {
        cursor: 'B',
        node: { id: 'B', stories: { items: [{ cursor: 'b', node: { byline: 'B' } }] } },
      },
    ],
  });
});

test('a cursor based on a nested page keeps its visible items when selected', async () => {
  const labels: Array<string> = [];
  const club = dataView<{ id: string }>('Club')({
    id: true,
    label: resolver({
      resolve: ({ id }) => {
        labels.push(id);
        return 'label' + id;
      },
    }),
    name: resolver({ resolve: ({ id }) => 'num' + id }),
  });
  type Team = { clubId: string; id: string };
  const team = dataView<Team>('Team')({
    club: reference(club, { from: 'clubId' }),
    id: memo({
      resolve: (_, { club }: { club: { name: string } | null }) => club?.name,
      select: { club: { name: true } },
    }),
    name: memo({
      resolve: (_, { club }: { club: { label: string } | null }) => club?.label,
      select: { club: { label: true } },
    }),
  });
  const author = dataView<{ id: string; label: string; team: Array<Team> }>('Author')({
    handle: memo({
      resolve: (_, { team }) => String(team[0].name),
      select: { team: { name: true } },
    }),
    id: true,
    label: true,
    team: list(team),
  });
  const posts = ['a', 'b', 'c'].map((id) => ({ authorId: id, id }));
  const post = dataView<(typeof posts)[number]>('Post')({
    author: reference(author, { from: 'authorId' }),
    id: memo({
      resolve: (_, { author }: { author: { handle: string | undefined } | null }) => author?.handle,
      select: { author: { handle: true } },
    }),
  });
  const view = dataView<{ id: string; posts: typeof posts }>('Feed')({
    id: true,
    posts: list(post),
  });
  const registry = createSourceRegistry([
    [{ id: 'id', view: club }, { byIds: async ({ ids }) => ids.map((id) => ({ id })) }],
    [
      { id: 'id', view: author },
      {
        byIds: async ({ ids }) =>
          ids.map((id) => ({
            id,
            label: 'l' + id,
            team: [
              { clubId: 'z', id: 'z' },
              { clubId: id, id },
            ],
          })),
      },
    ],
  ]);
  const plan = createSourcePlan({
    registry,
    select: ['posts.author.team.name', 'posts.author.label'],
    selectionArgs: {
      posts: { after: 'labela', first: 1 },
      'posts.author.team': { after: 'numz', first: 1 },
    },
    source: { id: 'id', view },
  });
  expect(await plan.resolve({ id: 'f', posts })).toMatchObject({
    posts: {
      items: [
        {
          cursor: 'labelb',
          node: {
            author: {
              label: 'lb',
              team: {
                items: [{ cursor: 'numb', node: { name: 'labelb' } }],
                pagination: { hasNext: false, hasPrevious: true },
              },
            },
          },
        },
      ],
    },
  });
  expect(labels).toEqual(['a', 'b', 'c']);
});

test.each([{ after: '0', first: 2 }, { before: '3', last: 2 }, { first: 2 }])(
  'nested pages match prepared rows by computed ID with %j',
  async (args) => {
    const positioned = !('before' in args || 'after' in args);
    type Team = { id: string; name: string; score: number; slug: string };
    const team = dataView<Team>('Team')({
      id: resolver({ resolve: ({ slug }) => slug, select: { slug: true } }),
      name: true,
      score: true,
    });
    const author = dataView<{ id: string; team: Array<Team> }>('Author')({
      handle: memo({ resolve: (_, { team }) => team[0].name, select: { team: { name: true } } }),
      id: true,
      team: list(team),
    });
    const posts = ['a', 'b'].map((id) => ({ authorId: id, id }));
    const post = dataView<(typeof posts)[number]>('Post')({
      author: reference(author, { from: 'authorId' }),
      id: memo({
        resolve: (_, { author }: { author: { handle: string } | null }) => author?.handle,
        select: { author: { handle: true } },
      }),
    });
    const view = dataView<{ id: string; posts: typeof posts }>('Feed')({
      id: true,
      posts: list(post),
    });
    const registry = createSourceRegistry([
      [
        { id: 'id', view: author },
        {
          byIds: async ({ ids }) =>
            ids.map((id) => ({
              id,
              // Each visible row's stored ID is the other row's logical ID.
              team: ['0', '2', '1', '3']
                .map((raw, score) => ({
                  id: raw,
                  name: id + score,
                  score,
                  slug: String(score),
                }))
                .slice(positioned ? 1 : 0),
            })),
        },
      ],
    ]);
    const plan = createSourcePlan({
      registry,
      select: ['posts.author.team.id', 'posts.author.team.name', 'posts.author.team.score'],
      selectionArgs: { posts: { after: 'a1', first: 1 }, 'posts.author.team': args },
      source: { id: 'id', view },
    });
    const result = await plan.resolve({ id: 'feed', posts });
    expect(result.posts).toMatchObject({
      items: [
        {
          node: {
            author: {
              team: {
                items: [1, 2].map((score) => ({
                  cursor: String(score),
                  node: { id: String(score), name: 'b' + score, score },
                })),
                pagination: { nextCursor: '2', previousCursor: positioned ? undefined : '1' },
              },
            },
          },
        },
      ],
    });
  },
);

test('a page of five over 100 candidates resolves only the visible labels in one batch', async () => {
  const { calls, labels, names, registry, source } = fixture();
  const posts = Array.from({ length: 100 }, (_, index) => ({
    authorId: String(index),
    id: String(index),
  }));
  const plan = createSourcePlan({
    registry,
    select: ['posts.author.label'],
    selectionArgs: { posts: { after: 'public-40', first: 5 } },
    source,
  });
  const { posts: page } = await plan.resolve({ id: 'feed', posts });
  const visible = ['41', '42', '43', '44', '45'];
  expect(names).toEqual(posts.map(({ authorId }) => authorId));
  expect(labels).toEqual(visible);
  expect(calls).toEqual([
    { fields: ['id', 'key'], ids: names },
    { fields: ['id', 'text'], ids: visible },
  ]);
  expect(page).toMatchObject({
    items: visible.map((id) => ({
      cursor: 'public-' + id,
      node: { author: { label: 'label ' + id } },
    })),
    pagination: { hasNext: true, hasPrevious: true },
  });
});

test('a pre-paged relation fetches its visible fields together', async () => {
  const { calls, feeds, registry, selectionArgs, source } = fixture();
  const plan = createSourcePlan({
    registry,
    select: ['posts.author.label'],
    selectionArgs,
    source,
  });
  const posts = {
    items: [{ cursor: 'opaque', node: feeds[0].posts[1] }],
    pagination: { hasNext: true, hasPrevious: true, nextCursor: 'resume' },
  };
  const [result] = await plan.resolveMany([{ id: 'feed', posts }]);
  expect(result.posts).toMatchObject({
    items: [{ cursor: 'opaque', node: { author: { label: 'label b' } } }],
    pagination: posts.pagination,
  });
  expect(calls).toEqual([{ fields: ['id', 'key', 'text'], ids: ['b'] }]);
});

test.each([
  { args: { first: 1 }, expected: 'a', next: true, previous: false },
  { args: { last: 1 }, expected: 'c', next: false, previous: true },
  { args: { after: 'public-a', first: 1 }, expected: 'b', next: true, previous: true },
  { args: { before: 'public-c', last: 1 }, expected: 'b', next: true, previous: true },
])(
  'computed IDs do not run visible fields on off-page rows for $args',
  async ({ args, expected, next, previous }) => {
    const posts = ['a', 'b', 'c'].map((id) => ({
      id,
      slug: id,
      get text() {
        if (id !== expected) {
          throw new Error('off-page stored field');
        }
        return id;
      },
    }));
    const title = vi.fn(({ id }: { id: string }) => {
      if (id !== expected) {
        throw new Error('off-page field');
      }
      return id;
    });
    const article = dataView<{ id: string; slug: string; text: string }>('Article')({
      id: memo({
        authorize: { check: () => true, select: { slug: true } },
        resolve: (_, { slug }) => 'public-' + slug,
        select: { slug: true },
      }),
      slug: true,
      text: true,
      title: resolver({ resolve: title }),
    });
    const view = dataView<{ id: string; posts: typeof posts }>('Feed')({
      id: true,
      posts: list(article),
    });
    const input = { select: ['posts.text', 'posts.title'], selectionArgs: { posts: args } };
    const cursor = 'public-' + expected;
    for (const plan of [
      createSourcePlan({ ...input, source: { id: 'id', view } }),
      createResolver({ ...input, view }),
    ]) {
      title.mockClear();
      expect(await plan.resolve({ id: 'feed', posts })).toMatchObject({
        posts: {
          items: [{ cursor, node: { text: expected, title: expected } }],
          pagination: { hasNext: next, hasPrevious: previous, nextCursor: cursor },
        },
      });
      expect(title).toHaveBeenCalledOnce();
    }
  },
);

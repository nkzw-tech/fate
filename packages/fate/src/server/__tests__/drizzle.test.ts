import { DatabaseSync } from 'node:sqlite';
import { eq, relations } from 'drizzle-orm';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';
import { sqliteTable, text as sqliteText } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { expect, test } from 'vite-plus/test';
import { count, dataView, list, memo, resolver } from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';
import { createSourcePlan } from '../source.ts';

test('Drizzle runtime can resolve the database from request context', async () => {
  const userTable = pgTable('User', {
    id: text('id').notNull(),
    name: text('name').notNull(),
  });
  const userView = dataView<{ id: string; name: string }>('User')({
    id: true,
    name: true,
  });
  const ctx = { tenant: 'tenant-1' };
  const contexts: Array<typeof ctx> = [];
  const db = (currentContext: typeof ctx) => {
    contexts.push(currentContext);

    return {
      select: () => ({
        from: () => {
          const builder = {
            orderBy: () => [
              {
                id: currentContext.tenant,
                name: 'Ada',
              },
            ],
            where: () => builder,
          };

          return builder;
        },
      }),
    };
  };
  const adapter = createDrizzleSourceAdapter({
    db,
    views: [
      {
        table: userTable,
        view: userView,
      },
    ],
  });
  const plan = createSourcePlan({
    ctx,
    select: ['name'],
    source: adapter.getSource(userView),
  });

  const items = await adapter.fetchByIds({
    ctx,
    ids: ['tenant-1'],
    plan,
  });

  expect(contexts).toEqual([ctx]);
  expect(await plan.resolveMany(items)).toEqual([
    {
      id: 'tenant-1',
      name: 'Ada',
    },
  ]);
});

test('Drizzle many-to-many relations infer join columns from source through keys', async () => {
  const postTable = pgTable('Post', {
    id: text('id').notNull(),
  });
  const tagTable = pgTable('Tag', {
    id: text('id').notNull(),
    name: text('name').notNull(),
  });
  const postToTagTable = pgTable('_PostTags', {
    postId: text('A').notNull(),
    tagId: text('B').notNull(),
  });

  const tagView = dataView<{ id: string; name: string }>('Tag')({
    id: true,
    name: true,
  });
  const postView = dataView<{ id: string; tags?: Array<{ id: string; name: string }> }>('Post')({
    id: true,
    tags: list(tagView),
  });

  const db = {
    select: () => ({
      from: (table: unknown) => {
        const builder = {
          innerJoin: () => builder,
          orderBy: () =>
            table === postTable
              ? [{ id: 'post-1' }]
              : [
                  {
                    id: 'tag-1',
                    name: 'TypeScript',
                    parentKey: 'post-1',
                  },
                ],
          where: () => builder,
        };

        return builder;
      },
    }),
  };

  const adapter = createDrizzleSourceAdapter({
    db,
    views: [
      {
        manyToMany: {
          tags: postToTagTable,
        },
        relations: {
          tags: {
            foreignKey: 'id',
            localKey: 'id',
            through: {
              foreignKey: 'tagId',
              localKey: 'postId',
            },
          },
        },
        table: postTable,
        view: postView,
      },
      {
        table: tagTable,
        view: tagView,
      },
    ],
  });
  const plan = createSourcePlan({
    select: ['tags.name'],
    source: adapter.getSource(postView),
  });

  const items = await adapter.fetchByIds({
    ids: ['post-1'],
    plan,
  });

  expect(await plan.resolveMany(items)).toEqual([
    {
      id: 'post-1',
      tags: {
        items: [
          {
            cursor: 'tag-1',
            node: {
              id: 'tag-1',
              name: 'TypeScript',
            },
          },
        ],
        pagination: {
          hasNext: false,
          hasPrevious: false,
          nextCursor: undefined,
          previousCursor: undefined,
        },
      },
    },
  ]);
});

test('Drizzle many relations preserve falsy relation keys', async () => {
  const postTable = pgTable('Post', {
    id: text('id').notNull(),
  });
  const commentTable = pgTable('Comment', {
    content: text('content').notNull(),
    id: text('id').notNull(),
    postId: text('postId').notNull(),
  });

  const commentView = dataView<{ content: string; id: string; postId: string }>('Comment')({
    content: true,
    id: true,
  });
  const postView = dataView<{
    comments?: Array<{ content: string; id: string; postId: string }>;
    id: string;
  }>('Post')({
    comments: list(commentView),
    id: true,
  });
  const db = {
    select: () => ({
      from: (table: unknown) => {
        const builder = {
          orderBy: () =>
            table === postTable
              ? [{ id: '' }]
              : [
                  {
                    content: 'comment',
                    id: 'comment-1',
                    postId: '',
                  },
                ],
          where: () => builder,
        };

        return builder;
      },
    }),
  };
  const adapter = createDrizzleSourceAdapter({
    db,
    views: [
      {
        relations: {
          comments: {
            foreignKey: 'postId',
            localKey: 'id',
          },
        },
        table: postTable,
        view: postView,
      },
      {
        table: commentTable,
        view: commentView,
      },
    ],
  });
  const plan = createSourcePlan({
    select: ['comments.content'],
    source: adapter.getSource(postView),
  });

  const items = await adapter.fetchByIds({
    ids: [''],
    plan,
  });

  expect(await plan.resolveMany(items)).toEqual([
    {
      comments: {
        items: [
          {
            cursor: 'comment-1',
            node: {
              content: 'comment',
              id: 'comment-1',
            },
          },
        ],
        pagination: {
          hasNext: false,
          hasPrevious: false,
          nextCursor: undefined,
          previousCursor: undefined,
        },
      },
      id: '',
    },
  ]);
});

test('Drizzle nested paginated relations limit concurrent child queries', async () => {
  const postTable = pgTable('Post', {
    id: text('id').notNull(),
  });
  const commentTable = pgTable('Comment', {
    content: text('content').notNull(),
    id: text('id').notNull(),
    postId: text('postId').notNull(),
  });

  const commentView = dataView<{ content: string; id: string; postId: string }>('Comment')({
    content: true,
    id: true,
  });
  const postView = dataView<{
    comments?: Array<{ content: string; id: string; postId: string }>;
    id: string;
  }>('Post')({
    comments: list(commentView),
    id: true,
  });

  let activeChildQueries = 0;
  let maxActiveChildQueries = 0;
  const postRows = Array.from({ length: 20 }, (_, index) => ({ id: `post-${index}` }));
  const db = {
    select: () => ({
      from: (table: unknown) => {
        const builder = {
          limit: async () => {
            activeChildQueries += 1;
            maxActiveChildQueries = Math.max(maxActiveChildQueries, activeChildQueries);
            await new Promise((resolve) => setTimeout(resolve, 0));
            activeChildQueries -= 1;

            return [
              {
                content: 'comment',
                id: 'comment-1',
                postId: 'post-1',
              },
            ];
          },
          orderBy: () => (table === postTable ? postRows : builder),
          where: () => builder,
        };

        return builder;
      },
    }),
  };
  const adapter = createDrizzleSourceAdapter({
    db,
    views: [
      {
        relations: {
          comments: {
            foreignKey: 'postId',
            localKey: 'id',
          },
        },
        table: postTable,
        view: postView,
      },
      {
        table: commentTable,
        view: commentView,
      },
    ],
  });
  const plan = createSourcePlan({
    select: ['comments.content'],
    selectionArgs: {
      comments: {
        first: 1,
      },
    },
    source: adapter.getSource(postView),
  });

  await adapter.fetchByIds({
    ids: postRows.map((post) => post.id),
    plan,
  });

  expect(maxActiveChildQueries).toBeLessThanOrEqual(10);
});

test('Drizzle relations and counts can join on an unselected unique column', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE User (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT);
    CREATE TABLE Post (id TEXT PRIMARY KEY, authorEmail TEXT);
    INSERT INTO User VALUES ('user', 'ada@example.com', 'Ada');
    INSERT INTO Post VALUES ('post', 'ada@example.com');
  `);
  try {
    const db = drizzle(async (sql, params) => {
      const statement = sqlite.prepare(sql);
      statement.setReturnArrays(true);
      return { rows: statement.all(...params) };
    });
    const users = sqliteTable('User', {
      email: sqliteText('email').unique(),
      id: sqliteText('id').primaryKey(),
      name: sqliteText('name'),
    });
    const posts = sqliteTable('Post', {
      authorEmail: sqliteText('authorEmail'),
      id: sqliteText('id').primaryKey(),
    });
    type User = { email: string; id: string; name: string };
    const userView = dataView<User>('User')({
      id: true,
      name: true,
      postCount: memo({ resolve: (_, { total }) => total, select: { total: count('posts') } }),
    });
    const postView = dataView<{ author: User; authorEmail: string; id: string }>('Post')({
      author: userView,
      id: true,
    });
    const adapter = createDrizzleSourceAdapter({
      db,
      schema: {
        postRelations: relations(posts, ({ one }) => ({
          author: one(users, { fields: [posts.authorEmail], references: [users.email] }),
        })),
        posts,
        userRelations: relations(users, ({ many }) => ({ posts: many(posts) })),
        users,
      },
      views: [
        { table: users, view: userView },
        {
          relations: { author: { foreignKey: 'email', localKey: 'authorEmail' } },
          table: posts,
          view: postView,
        },
      ],
    });

    expect(
      await adapter.resolveById({
        ctx: {},
        id: 'post',
        input: { select: ['author.name'] },
        view: postView,
      }),
    ).toEqual({ author: { id: 'user', name: 'Ada' }, id: 'post' });
    expect(
      await adapter.resolveById({
        ctx: {},
        id: 'user',
        input: { select: ['postCount'] },
        view: userView,
      }),
    ).toEqual({ id: 'user', postCount: 1 });
  } finally {
    sqlite.close();
  }
});

test('Drizzle one relations preserve falsy relation keys', async () => {
  const commentTable = pgTable('Comment', {
    authorId: text('authorId').notNull(),
    id: text('id').notNull(),
  });
  const userTable = pgTable('User', {
    id: text('id').notNull(),
    name: text('name').notNull(),
  });

  const userView = dataView<{ id: string; name: string }>('User')({
    id: true,
    name: true,
  });
  const commentView = dataView<{
    author?: { id: string; name: string } | null;
    authorId: string;
    id: string;
  }>('Comment')({
    author: userView,
    id: true,
  });
  const db = {
    select: () => ({
      from: (table: unknown) => {
        const builder = {
          orderBy: () =>
            table === commentTable
              ? [{ authorId: '', id: 'comment-1' }]
              : [
                  {
                    id: '',
                    name: 'Anonymous',
                  },
                ],
          where: () => builder,
        };

        return builder;
      },
    }),
  };
  const adapter = createDrizzleSourceAdapter({
    db,
    views: [
      {
        relations: {
          author: {
            foreignKey: 'id',
            localKey: 'authorId',
          },
        },
        table: commentTable,
        view: commentView,
      },
      {
        table: userTable,
        view: userView,
      },
    ],
  });
  const plan = createSourcePlan({
    select: ['author.name'],
    source: adapter.getSource(commentView),
  });

  const items = await adapter.fetchByIds({
    ids: ['comment-1'],
    plan,
  });

  expect(await plan.resolveMany(items)).toEqual([
    {
      author: {
        id: '',
        name: 'Anonymous',
      },
      id: 'comment-1',
    },
  ]);
});

test('Drizzle many-to-many relations support nested pagination', async () => {
  const postTable = pgTable('Post', {
    id: text('id').notNull(),
  });
  const tagTable = pgTable('Tag', {
    id: text('id').notNull(),
    name: text('name').notNull(),
  });
  const postToTagTable = pgTable('_PostTags', {
    postId: text('postId').notNull(),
    rank: integer('rank').notNull(),
    tagId: text('tagId').notNull(),
  });

  const tagView = dataView<{ id: string; name: string }>('Tag')({
    id: true,
    name: true,
  });
  const postView = dataView<{ id: string; tags?: Array<{ id: string; name: string }> }>('Post')({
    id: true,
    tags: list(tagView),
  });
  const limits: Array<number> = [];
  const db = {
    select: () => ({
      from: (table: unknown) => {
        const builder = {
          innerJoin: () => builder,
          limit: (take: number) => {
            limits.push(take);
            return table === postTable
              ? [{ id: 'post-1' }]
              : [
                  {
                    id: 'tag-1',
                    name: 'TypeScript',
                    parentKey: 'post-1',
                  },
                  {
                    id: 'tag-2',
                    name: 'Databases',
                    parentKey: 'post-1',
                  },
                ].slice(0, take);
          },
          orderBy: () => (table === postTable ? [{ id: 'post-1' }] : builder),
          where: () => builder,
        };

        return builder;
      },
    }),
  };
  const adapter = createDrizzleSourceAdapter({
    db,
    views: [
      {
        manyToMany: {
          tags: postToTagTable,
        },
        relations: {
          tags: {
            foreignKey: 'id',
            localKey: 'id',
            through: {
              foreignKey: 'tagId',
              localKey: 'postId',
            },
          },
        },
        table: postTable,
        view: postView,
      },
      {
        table: tagTable,
        view: tagView,
      },
    ],
  });
  const plan = createSourcePlan({
    select: ['tags.name'],
    selectionArgs: {
      tags: {
        first: 1,
      },
    },
    source: adapter.getSource(postView),
  });

  const items = await adapter.fetchByIds({
    ids: ['post-1'],
    plan,
  });

  expect(limits).toContain(2);
  expect(await plan.resolveMany(items)).toEqual([
    {
      id: 'post-1',
      tags: {
        items: [
          {
            cursor: 'tag-1',
            node: {
              id: 'tag-1',
              name: 'TypeScript',
            },
          },
        ],
        pagination: {
          hasNext: true,
          hasPrevious: false,
          nextCursor: 'tag-1',
          previousCursor: undefined,
        },
      },
    },
  ]);
});

test('Drizzle computed counts can use hidden schema relations', async () => {
  const postTable = pgTable('Post', {
    id: text('id').notNull(),
  });
  const commentTable = pgTable('Comment', {
    id: text('id').notNull(),
    postId: text('postId').notNull(),
  });
  const postRelations = relations(postTable, ({ many }) => ({
    comments: many(commentTable),
  }));
  const commentRelations = relations(commentTable, ({ one }) => ({
    post: one(postTable, {
      fields: [commentTable.postId],
      references: [postTable.id],
    }),
  }));

  const postSummaryView = dataView<{ commentCount?: number; id: string }>('Post')({
    commentCount: memo<{ commentCount?: number; id: string }, number>({
      resolve: (_item, deps) => (deps.count as number) ?? 0,
      select: {
        count: count('comments'),
      },
    }),
    id: true,
  });
  const commentView = dataView<{
    id: string;
    post?: { commentCount?: number; id: string } | null;
    postId: string;
  }>('Comment')({
    id: true,
    post: postSummaryView,
  });
  const db = {
    select: (selection?: Record<string, unknown>) => ({
      from: (table: unknown) => {
        const builder = {
          groupBy: () => [{ count: 2, parentKey: 'post-1' }],
          orderBy: () =>
            table === commentTable ? [{ id: 'comment-1', postId: 'post-1' }] : [{ id: 'post-1' }],
          where: () => builder,
        };

        return selection?.count ? { ...builder, orderBy: () => [] } : builder;
      },
    }),
  };
  const adapter = createDrizzleSourceAdapter({
    db,
    schema: {
      comment: commentTable,
      commentRelations,
      post: postTable,
      postRelations,
    },
    views: [commentView, postSummaryView],
  });
  const plan = createSourcePlan({
    select: ['post.commentCount'],
    source: adapter.getSource(commentView),
  });

  const items = await adapter.fetchByIds({
    ids: ['comment-1'],
    plan,
  });

  expect(await plan.resolveMany(items)).toEqual([
    {
      id: 'comment-1',
      post: {
        commentCount: 2,
        id: 'post-1',
      },
    },
  ]);
});

test('Drizzle computed counts support many-to-many relations', async () => {
  const postTable = pgTable('Post', {
    id: text('id').notNull(),
  });
  const tagTable = pgTable('Tag', {
    id: text('id').notNull(),
    name: text('name').notNull(),
  });
  const postToTagTable = pgTable('_PostTags', {
    postId: text('postId').notNull(),
    tagId: text('tagId').notNull(),
  });

  const tagView = dataView<{ id: string; name: string }>('Tag')({
    id: true,
    name: true,
  });
  let countWhereColumns: Record<string, unknown> | undefined;
  const postView = dataView<{ id: string; tagCount?: number }>('Post')({
    id: true,
    tagCount: memo<{ id: string; tagCount?: number }, number>({
      resolve: (_item, deps) => (deps.count as number) ?? 0,
      select: {
        count: count('tags', {
          where: (columns) => {
            countWhereColumns = columns;
            return eq(columns.name, 'TypeScript');
          },
        }),
      },
    }),
    tags: list(tagView),
  });

  const db = {
    select: () => ({
      from: (table: unknown) => {
        const builder = {
          groupBy: () => [{ count: 2, parentKey: 'post-1' }],
          innerJoin: () => builder,
          orderBy: () => (table === postTable ? [{ id: 'post-1' }] : builder),
          where: () => builder,
        };

        return builder;
      },
    }),
  };

  const adapter = createDrizzleSourceAdapter({
    db,
    views: [
      {
        manyToMany: {
          tags: postToTagTable,
        },
        relations: {
          tags: {
            foreignKey: 'id',
            localKey: 'id',
            through: {
              foreignKey: 'tagId',
              localKey: 'postId',
            },
          },
        },
        table: postTable,
        view: postView,
      },
      {
        table: tagTable,
        view: tagView,
      },
    ],
  });
  const plan = createSourcePlan({
    select: ['tagCount'],
    source: adapter.getSource(postView),
  });

  const items = await adapter.fetchByIds({
    ids: ['post-1'],
    plan,
  });

  expect(countWhereColumns).toEqual(expect.objectContaining({ name: tagTable.name }));
  expect(await plan.resolveMany(items)).toEqual([
    {
      id: 'post-1',
      tagCount: 2,
    },
  ]);
});

test('Drizzle fetches stored memo inputs without requesting virtual sibling columns', async () => {
  const table = pgTable('User', { id: text('id').notNull(), name: text('name').notNull() });
  const view = dataView<{ id: string; name: string }>('User')({
    greeting: memo({
      resolve: (_, { name, prefix }) => `${prefix} ${name}`,
      select: { name: true, prefix: true },
    }),
    id: true,
    name: resolver({ resolve: ({ name }) => name, select: { name: true } }),
    prefix: resolver({ resolve: () => 'Hello' }),
    title: memo({ resolve: (_, { greeting }) => greeting, select: { greeting: true } }),
  });
  const db = {
    select: (fields: Record<string, unknown> = {}) => {
      expect(Object.keys(fields).sort()).toEqual(['id', 'name']);
      return { from: () => ({ where: () => ({ orderBy: () => [{ id: '1', name: 'Ada' }] }) }) };
    },
  };
  const adapter = createDrizzleSourceAdapter({ db, views: [{ table, view }] });
  const plan = createSourcePlan({
    select: ['title', 'greeting', 'name', 'prefix'],
    source: adapter.getSource(view),
  });
  const items = await adapter.fetchByIds({ ids: ['1'], plan });
  expect(await plan.resolveMany(items)).toMatchObject([{ title: 'Hello Ada' }]);
});

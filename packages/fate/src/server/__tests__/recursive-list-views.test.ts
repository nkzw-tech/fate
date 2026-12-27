import { DatabaseSync } from 'node:sqlite';
import { relations } from 'drizzle-orm';
import { type AnySQLiteColumn, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { expect, test } from 'vite-plus/test';
import { createClientSource } from '../../codegen/client.ts';
import type { AnyRecord } from '../../types.ts';
import { dataView, list, type DataView, type DefinedDataView } from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';
import { createFateServer } from '../http.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';

type Category = { children?: Array<Category>; id: string; name: string };
type CategoryView = DefinedDataView<Category, { id: true }>;

const inGetter = () => {
  const category = dataView<Category>('Category')({
    get children(): CategoryView {
      return list(category);
    },
    id: true,
    name: true,
  });
  return category;
};

// One list object, created outside the getter.
const shared = () => {
  const category = dataView<Category>('Category')({
    get children(): CategoryView {
      return children;
    },
    id: true,
    name: true,
  });
  const children = list(category);
  return category;
};

const postsAndTags = () => {
  const post: DataView<AnyRecord> = dataView<AnyRecord>('Post')({
    id: true,
    get tags() {
      return list(tag);
    },
  });
  const tag: DataView<AnyRecord> = dataView<AnyRecord>('Tag')({
    id: true,
    get posts() {
      return list(post);
    },
  });
  return { posts: list(post), tags: list(tag) };
};

const unusedSources = {
  getSource: (view: unknown) => ({ id: 'id', view }) as never,
  registry: new Map(),
};

const generate = (Root: Record<string, DataView<AnyRecord>>) =>
  createClientSource({
    moduleExports: { fate: createFateServer({ roots: Root, sources: unusedSources }), Root },
    moduleName: './server.ts',
    transport: 'native',
  });

const readChildren = async (
  view: DataView<Category>,
  sources: Parameters<typeof createFateServer>[0]['sources'],
) => {
  const server = createFateServer({ roots: { categories: list(view) }, sources });
  const response = await server.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({
        operations: [
          {
            id: '1',
            ids: ['books'],
            kind: 'byId',
            select: ['children.children.name', 'children.name'],
            type: 'Category',
          },
        ],
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  return response.json();
};

const readFromPrisma = (view: DataView<Category>) => {
  const novels = { children: [], id: 'novels', name: 'Novels' };
  const fiction = { children: [novels], id: 'fiction', name: 'Fiction' };
  const findMany = async () => [{ children: [fiction], id: 'books' }];
  return readChildren(
    view,
    createPrismaSourceAdapter({
      prisma: () => ({ category: { findMany } }),
      views: { categories: list(view) },
    }),
  );
};

const readFromDrizzle = async (view: DataView<Category>) => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(`
      CREATE TABLE Category (id TEXT PRIMARY KEY, name TEXT, parentId TEXT);
      INSERT INTO Category VALUES
        ('books', 'Books', NULL), ('fiction', 'Fiction', 'books'), ('novels', 'Novels', 'fiction');
    `);
    const db = drizzle(async (sql, params) => {
      const statement = sqlite.prepare(sql);
      statement.setReturnArrays(true);
      return { rows: statement.all(...params) };
    });
    const category = sqliteTable('Category', {
      id: text('id').primaryKey(),
      name: text('name'),
      parentId: text('parentId').references((): AnySQLiteColumn => category.id),
    });
    const categoryRelations = relations(category, ({ many, one }) => ({
      children: many(category, { relationName: 'tree' }),
      parent: one(category, {
        fields: [category.parentId],
        references: [category.id],
        relationName: 'tree',
      }),
    }));
    const sources = createDrizzleSourceAdapter({
      db,
      schema: { category, categoryRelations },
      views: { categories: list(view) },
    });
    return await readChildren(view, sources);
  } finally {
    sqlite.close();
  }
};

const nested = {
  results: [
    {
      data: [
        {
          children: {
            items: [
              { node: { children: { items: [{ node: { name: 'Novels' } }] }, name: 'Fiction' } },
            ],
          },
        },
      ],
      ok: true,
    },
  ],
};

test('a server accepts views that list each other in getters', () => {
  const roots = { ...postsAndTags(), categories: list(inGetter()) };
  expect(createFateServer({ roots, sources: unusedSources }).manifest.types).toEqual({
    Category: true,
    Post: true,
    Tag: true,
  });
});

test('a getter can return a list created outside it', async () => {
  expect(generate({ categories: list(shared()) })).toContain("children: { listOf: 'Category' }");
  expect(await readFromPrisma(shared())).toMatchObject(nested);
  expect(await readFromDrizzle(shared())).toMatchObject(nested);
});

test.fails('a client can be generated when a view lists itself in a getter', () => {
  expect(generate({ categories: list(inGetter()) })).toContain("children: { listOf: 'Category' }");
});

test.fails('a client can be generated when two views list each other in getters', () => {
  const source = generate(postsAndTags());
  expect(source).toContain("posts: { listOf: 'Post' }");
  expect(source).toContain("tags: { listOf: 'Tag' }");
});

test.fails('the Prisma adapter reads a view that lists itself in a getter', async () => {
  expect(await readFromPrisma(inGetter())).toMatchObject(nested);
});

test.fails('the Drizzle adapter reads a view that lists itself in a getter', async () => {
  expect(await readFromDrizzle(inGetter())).toMatchObject(nested);
});

test.fails('the Prisma adapter accepts two views that list each other in getters', () => {
  createPrismaSourceAdapter({ prisma: () => ({}), views: postsAndTags() });
});

import { DatabaseSync } from 'node:sqlite';
import { relations } from 'drizzle-orm';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { createSchema } from '../../codegen/schema.ts';
import { dataView, list, type DataView, type DefinedDataView, type Entity } from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';
import { collectDataViewConfigs } from '../source.ts';

type CategoryItem = {
  children?: Array<CategoryItem>;
  id: string;
  name: string;
  parent?: CategoryItem | null;
};
type CategoryView = DefinedDataView<CategoryItem, { id: true }>;

const category = dataView<CategoryItem>('Category')({
  get children(): CategoryView {
    return list(category, { orderBy: { name: 'asc' } });
  },
  id: true,
  name: true,
  get parent(): CategoryView {
    return category;
  },
});
const views = { categories: list(category, { orderBy: { name: 'desc' } }) };

test('a recursive view keeps both its single and list relations', () => {
  type Category = Entity<
    typeof category,
    'Category',
    { children: Array<Category>; parent: Category | null }
  >;
  expectTypeOf<keyof Category>().toEqualTypeOf<
    '__typename' | 'children' | 'id' | 'name' | 'parent'
  >();
  expectTypeOf<Category['children'][number]['name']>().toEqualTypeOf<string>();
  expect(createSchema([], views).types).toEqual([
    {
      fields: { children: { listOf: 'Category' }, parent: { type: 'Category' } },
      type: 'Category',
    },
  ]);
});

test('codegen recognizes recursive lists from another module instance for each type', () => {
  const fields = {
    get children(): DataView<CategoryItem> {
      // Only the public fields are shared when Vite loads a separate copy of fate.
      return { fields, kind: 'list', typeName: 'Category' };
    },
    id: true as const,
  };
  const categories = dataView<CategoryItem>('Category')(fields);
  const folders = dataView<CategoryItem>('Folder')(fields);
  expect(createSchema([categories, folders], {}).types).toEqual([
    { fields: { children: { listOf: 'Category' } }, type: 'Category' },
    { fields: { children: { listOf: 'Category' } }, type: 'Folder' },
  ]);
});

test('a recursive list only shares its order with matching lists', () => {
  const matching = list(category, { orderBy: { name: 'asc' } });
  const [config] = collectDataViewConfigs({ matching });
  expect(config.orderBy).toEqual([{ direction: 'asc', field: 'name' }]);
  for (const root of [views.categories, list(category)]) {
    const configs = collectDataViewConfigs({ root });
    expect(configs).toHaveLength(1);
    expect(configs[0].view).toBe(category);
    expect(configs[0].orderBy).toBeUndefined();
  }
});

test('two views can list each other through getters', () => {
  type Item = { id: string };
  const post = dataView<Item>('Post')({
    id: true,
    get tags(): DefinedDataView<Item, { id: true }> {
      return list(tag);
    },
  });
  const tag = dataView<Item>('Tag')({
    id: true,
    get posts(): DefinedDataView<Item, { id: true }> {
      return list(post);
    },
  });
  const roots = { posts: list(post) };
  expect(createSchema([], roots).types).toEqual(
    expect.arrayContaining([
      { fields: { posts: { listOf: 'Post' } }, type: 'Tag' },
      { fields: { tags: { listOf: 'Tag' } }, type: 'Post' },
    ]),
  );
  expect(collectDataViewConfigs(roots).map(({ view }) => view.typeName)).toEqual(['Post', 'Tag']);
});

const read = { ctx: {}, id: 'a', input: { select: ['children.children.name'] }, view: category };
const nested = {
  children: { items: [{ node: { children: { items: [{ node: { name: 'Jazz' } }] } } }] },
};

test('Prisma resolves a finite selection through a recursive list', async () => {
  const findMany = vi.fn(async () => [
    { children: [{ children: [{ id: 'c', name: 'Jazz' }], id: 'b', name: 'Music' }], id: 'a' },
  ]);
  const source = createPrismaSourceAdapter({ prisma: () => ({ category: { findMany } }), views });
  expect(await source.resolveById(read)).toMatchObject(nested);
  expect(findMany.mock.calls[0]).toMatchObject([
    { select: { children: { orderBy: [{ name: 'asc' }, { id: 'asc' }] } } },
  ]);
});

test('Drizzle resolves a finite selection through a recursive list', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(`
      CREATE TABLE Category (id TEXT PRIMARY KEY, name TEXT, parentId TEXT);
      INSERT INTO Category VALUES ('a', 'Arts', NULL), ('b', 'Music', 'a'), ('c', 'Jazz', 'b');
    `);
    const db = drizzle(async (sql, params) => {
      const statement = sqlite.prepare(sql);
      statement.setReturnArrays(true);
      return { rows: statement.all(...params) };
    });
    const table = sqliteTable('Category', {
      id: text('id').primaryKey(),
      name: text('name'),
      parentId: text('parentId'),
    });
    const links = relations(table, ({ many, one }) => ({
      children: many(table, { relationName: 'tree' }),
      parent: one(table, {
        fields: [table.parentId],
        references: [table.id],
        relationName: 'tree',
      }),
    }));
    const source = createDrizzleSourceAdapter({ db, schema: { links, table }, views });
    expect(await source.resolveById(read)).toMatchObject(nested);
  } finally {
    sqlite.close();
  }
});

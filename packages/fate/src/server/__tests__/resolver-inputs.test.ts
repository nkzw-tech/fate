import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { expect, test, vi } from 'vite-plus/test';
import { dataView, resolver } from '../dataView.ts';
import { createDrizzleSourceAdapter } from '../drizzle.ts';
import { createSourcePlan } from '../source.ts';

type User = { id: string; ownerId?: string | null };
const table = sqliteTable('User', { id: text().primaryKey(), ownerId: text() });
const db = {
  select: vi.fn(() => {
    throw new Error('unexpected query');
  }),
};
const relation = { team: { select: { ownerId: true } } };
const createView = (select: Record<string, unknown> | (() => Record<string, unknown>)) =>
  dataView<User>('User')({
    id: true,
    visible: resolver({ resolve: () => true, select }),
  });

test.each([relation, { missing: true }])(
  'Drizzle rejects unsupported static resolver inputs at setup',
  (select) => {
    const view = createView(select);
    expect(() => createDrizzleSourceAdapter({ db, views: [{ table, view }] })).toThrow(
      /Drizzle.*User.visible/,
    );
  },
);

test('Drizzle rejects a dynamic nested resolver selection before querying', async () => {
  const view = createView(() => relation);
  const adapter = createDrizzleSourceAdapter({ db, views: [{ table, view }] });
  const plan = createSourcePlan({ select: ['visible'], source: adapter.getSource(view) });
  await expect(adapter.fetchByIds({ ctx: {}, ids: ['1'], plan })).rejects.toThrow(
    /Drizzle.*User.visible.*team/,
  );
  expect(db.select).not.toHaveBeenCalled();
});

test('a required resolver column must be present before authorization but may be null', async () => {
  const authorize = vi.fn(() => true);
  const view = dataView<User>('User')({
    id: true,
    visible: resolver({
      authorize,
      resolve: () => true,
      select: ({ args }) => ({ ownerId: args?.check === true }),
    }),
  });
  const source = { id: 'id', view };
  const plan = createSourcePlan({
    select: ['visible'],
    selectionArgs: { visible: { check: true } },
    source,
  });
  expect(plan.root.selectedFields).toEqual(new Set(['id', 'ownerId']));
  await expect(plan.resolve({ id: '1' })).rejects.toThrow(/User.visible.*ownerId/);
  expect(authorize).not.toHaveBeenCalled();
  await expect(plan.resolve({ id: '1', ownerId: null })).resolves.toEqual({
    id: '1',
    visible: true,
  });
  const unchecked = createSourcePlan({ select: ['visible'], source });
  await expect(unchecked.resolve({ id: '1' })).resolves.toEqual({ id: '1', visible: true });
});

test('a custom source must fulfill nested resolver inputs on every returned child', async () => {
  const view = createView(relation);
  const plan = createSourcePlan({ select: ['visible'], source: { id: 'id', view } });
  await expect(plan.resolveMany([{ id: '1', team: [{ ownerId: '1' }, {}] }])).rejects.toThrow(
    /User.visible.*ownerId/,
  );
  await expect(
    plan.resolveMany([
      { id: '1', team: null },
      { id: '2', team: [] },
    ]),
  ).resolves.toEqual([
    { id: '1', visible: true },
    { id: '2', visible: true },
  ]);
});

test('Drizzle checks authorization columns when registering a view', () => {
  const view = dataView<User & { teamId: string }>('User')({
    id: true,
    visible: resolver({
      authorize: { check: () => true, select: { teamId: true } },
      resolve: () => true,
    }),
  });
  expect(() => createDrizzleSourceAdapter({ db, views: [{ table, view }] })).toThrow(
    /Drizzle.*User.visible.*teamId/,
  );
});

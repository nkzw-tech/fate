import { expect, test, vi } from 'vite-plus/test';
import {
  attachComputedState,
  count,
  createResolver,
  dataView,
  field,
  list,
  memo,
  resolver,
} from '../dataView.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';
import { toPrismaSelect } from '../prismaSelect.ts';
import { createSourcePlan } from '../source.ts';

type Team = { id: string };
const users = list(dataView<{ id: string }>('User')({ id: true }));
const requires = (select: Record<string, unknown>) => resolver({ resolve: () => true, select });
const byStatus = (status: string) =>
  requires({ team: { select: { users: { select: { id: true }, where: { status } } } } });
const options = [
  { where: { member: true } },
  { take: 3 },
  { skip: 2 },
  { cursor: { id: 'a' } },
  { distinct: ['status'] },
  { orderBy: { name: 'asc' } },
];

test.each(options)('rejects incompatible Prisma requirements in either order with %o', (option) => {
  const view = dataView<Team>('Team')({
    all: requires({ users: { select: { id: true } } }),
    id: true,
    some: requires({ users: { ...option, select: { name: true } } }),
  });
  for (const select of [
    ['all', 'some'],
    ['some', 'all'],
  ]) {
    expect(() => createResolver({ select, view })).toThrow(/conflicting.*users/i);
  }
});

test('a displayed page cannot replace an independent requirement', () => {
  const view = dataView<Team>('Team')({
    all: requires({ users: { select: { name: true } } }),
    id: true,
    users,
  });
  expect(() =>
    createResolver({
      select: ['all', 'users.id'],
      selectionArgs: { users: { first: 2 } },
      view,
    }),
  ).toThrow(/conflicting.*users/i);
  expect(createResolver({ select: ['users.id', 'all'], view }).select.users).toEqual({
    select: { id: true, name: true },
  });
});

test('the Prisma adapter can add columns to a list with implicit ID ordering', async () => {
  const view = dataView<Team>('Team')({
    all: requires({ users: { select: { name: true } } }),
    id: true,
    sorted: requires({ users: { orderBy: { name: 'asc' }, select: { name: true } } }),
    users,
  });
  const findMany = vi.fn(async () => [{ id: 't', users: [{ id: '1', name: 'Ada' }] }]);
  const adapter = createPrismaSourceAdapter({
    views: [{ delegate: () => ({ findMany }), view }, users],
  });
  const read = (field: string, first?: number) =>
    adapter.resolveById({
      ctx: {},
      id: 't',
      input: {
        select: ['users.id', field],
        selectionArgs: first ? { users: { first } } : undefined,
      },
      view,
    });

  await expect(read('all')).resolves.toMatchObject({
    all: true,
    users: { items: [{ node: { id: '1' } }] },
  });
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      select: { id: true, users: { orderBy: [{ id: 'asc' }], select: { id: true, name: true } } },
    }),
  );
  await expect(read('sorted')).rejects.toThrow(/conflicting.*users/i);
  await expect(read('all', 1)).rejects.toThrow(/conflicting.*users/i);
  expect(findMany).toHaveBeenCalledTimes(1);
});

test('shared options permit combining nested columns without changing later selections', () => {
  const where = { member: true };
  const by = (key: string) =>
    requires({ team: { select: { users: { select: { [key]: true }, where } } } });
  const view = dataView<Team>('Team')({ ids: by('id'), names: by('name') });
  const users = (select: Array<string>) => createResolver({ select, view }).select.team;
  expect(users(['ids', 'names'])).toEqual({
    select: { users: { select: { id: true, name: true }, where } },
  });
  expect(users(['ids'])).toEqual({ select: { users: { select: { id: true }, where } } });
});

test('a nested list keeps its configured ordering separate from resolver inputs', () => {
  const team = dataView<Team>('Team')({ id: true, users });
  const view = dataView<Team>('Project')({
    all: requires({ team: { select: { users: { select: { name: true } } } } }),
    id: true,
    team,
  });
  const select = (ordered: boolean) => {
    const adapter = createPrismaSourceAdapter({
      views: [
        view,
        team,
        {
          delegate: () => ({}),
          orderBy: ordered ? [{ direction: 'desc', field: 'name' }] : undefined,
          view: users,
        },
      ],
    });
    return toPrismaSelect(
      createSourcePlan({
        select: ['all', 'team.users.id'],
        source: adapter.getSource(view),
      }),
    );
  };
  expect(select(false)).toMatchObject({
    team: { select: { users: { orderBy: [{ id: 'asc' }], select: { id: true, name: true } } } },
  });
  expect(() => select(true)).toThrow(/conflicting.*team.users/i);
});

test('a resolver count cannot change a computed count predicate', () => {
  const view = dataView<Team>('Team')({
    id: true,
    members: memo({
      resolve: () => 1,
      select: { total: count('users', { where: { member: true } }) },
    }),
    total: requires({ _count: { select: { users: true } } }),
  });
  expect(() => createResolver({ select: ['members', 'total'], view })).toThrow(
    /conflicting.*_count.users/i,
  );
});

test('nested conflicts fail before invoking the Prisma delegate', async () => {
  const findMany = vi.fn(async () => []);
  const view = dataView<Team>('Team')({
    first: byStatus('member'),
    id: true,
    second: byStatus('guest'),
  });
  const adapter = createPrismaSourceAdapter({ views: [{ delegate: () => ({ findMany }), view }] });
  const plan = createSourcePlan({ select: ['first', 'second'], source: adapter.getSource(view) });
  await expect(adapter.fetchByIds({ ctx: {}, ids: ['1'], plan })).rejects.toThrow(
    /conflicting.*team.users/i,
  );
  expect(findMany).not.toHaveBeenCalled();
});

test('conflicting counts require their own values even when a resolver requests a total', async () => {
  const members = (active: boolean) =>
    memo<Team, number>({
      resolve: (_, deps) => deps.total as number,
      select: { total: count('users', { where: { active } }) },
    });
  const view = dataView<Team>('Team')({
    active: members(true),
    id: true,
    inactive: members(false),
    total: requires({ _count: { select: { users: true } } }),
  });
  const select = ['active', 'inactive'];
  const { resolve } = createResolver({ select: [...select, 'total'], view });
  await expect(createResolver({ select, view }).resolve({ id: '1' })).rejects.toThrow(/users/);
  const row = { _count: { users: 4 }, id: '1' };
  await expect(resolve(row)).rejects.toThrow(/users/);

  const plan = createSourcePlan({ select, source: { id: 'id', view } });
  expect(toPrismaSelect(plan)).toEqual({ id: true });
  await expect(plan.resolve(row)).rejects.toThrow(/users/);

  attachComputedState(row, 'active', { total: 4 });
  await expect(resolve(row)).rejects.toThrow(/users/);
  attachComputedState(row, 'inactive', { total: 0 });
  await expect(resolve(row)).resolves.toEqual({ active: 4, id: '1', inactive: 0, total: true });
  await expect(plan.resolve(row)).resolves.toEqual({ active: 4, id: '1', inactive: 0 });
});

test('a raw count dependency cannot be replaced by a filtered count', () => {
  const total = memo<Team, number>({ resolve: () => 1, select: { total: field('_count.users') } });
  const view = dataView<Team>('Team')({
    active: memo({ resolve: () => 1, select: { n: count('users', { where: { active: true } }) } }),
    all: memo({ resolve: () => 1, select: { n: count('users') } }),
    id: true,
    total,
  });
  for (const select of [
    ['active', 'total'],
    ['total', 'active'],
  ]) {
    expect(() => createResolver({ select, view })).toThrow(/conflicting.*_count.users/i);
  }
  expect(createResolver({ select: ['total', 'all'], view }).select._count).toEqual({
    select: { users: true },
  });
});

test('grouped Prisma counts use the configured parent key without returning it', async () => {
  const by = (active: boolean) =>
    memo<Team, number>({
      resolve: (_, deps) => deps.n as number,
      select: { n: count('users', { where: { active } }) },
    });
  const view = dataView<Team>('Team')({
    active: by(true),
    id: true,
    inactive: by(false),
    users,
  });
  const findMany = vi.fn(async ({ select }: { select: { code?: boolean } }) => [
    { id: '1', ...(select.code && { code: 'A' }) },
  ]);
  const groupBy = vi.fn(
    async ({ where }: { where: { active: boolean; teamCode: { in: Array<string> } } }) =>
      where.active && where.teamCode.in.includes('A')
        ? [{ _count: { _all: 2 }, teamCode: 'A' }]
        : [],
  );
  const adapter = createPrismaSourceAdapter({
    views: [
      {
        delegate: () => ({ findMany }),
        relations: { users: { foreignKey: 'teamCode', localKey: 'code' } },
        view,
      },
      { delegate: () => ({ groupBy }), view: users },
    ],
  });
  await expect(
    adapter.resolveById({
      ctx: {},
      id: '1',
      input: { select: ['id', 'active', 'inactive'] },
      view,
    }),
  ).resolves.toEqual({
    active: 2,
    id: '1',
    inactive: 0,
  });
  expect(groupBy).toHaveBeenCalledTimes(2);
});

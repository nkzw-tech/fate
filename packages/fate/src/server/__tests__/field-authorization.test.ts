import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { createFateServerTypes } from '../context.ts';
import {
  createResolver,
  createViewPlan,
  dataView,
  list,
  memo,
  resolver,
  type DataViewResult,
} from '../dataView.ts';

type Row = { id: string; ownerId: string | null; title: string };
const row: Row = { id: '1', ownerId: 'ada', title: 'Hello' };

test('checks only declared stored columns, independent of resolved siblings and field order', async () => {
  const check = vi.fn((input: Pick<Row, 'id' | 'ownerId'>) => input.ownerId === 'ada');
  const view = dataView<Row>('Post')({
    id: true,
    ownerId: resolver({ resolve: () => 'masked' }),
    title: memo({
      authorize: { check, select: { ownerId: true } },
      resolve: (_: Row, { title }) => title,
      select: { title: true },
    }),
  });
  for (const select of [['title'], ['title', 'ownerId'], ['ownerId', 'title']]) {
    const plan = createResolver({ select, view });
    expect(plan.select).toEqual({ id: true, ownerId: true, title: true });
    expect(await plan.resolve(row)).toEqual({
      id: '1',
      ...(select.includes('ownerId') && { ownerId: 'masked' }),
      title: 'Hello',
    });
    expect(check).toHaveBeenLastCalledWith({ id: '1', ownerId: 'ada' }, undefined, undefined);
  }
});

test('checks all required columns before calling the policy and distinguishes null from missing', async () => {
  const check = vi.fn(async () => false);
  const resolve = vi.fn(() => true);
  const view = dataView<Row>('Post')({
    id: true,
    private: resolver({ authorize: { check, select: { ownerId: true } }, resolve }),
  });
  const plan = createViewPlan({ select: ['private'], view });
  for (const item of [
    { id: '1' },
    { id: '1', ownerId: undefined },
    { ownerId: 'ada' },
    { id: null, ownerId: 'ada' },
    { id: '1', ownerId: { id: 'ada' } },
  ]) {
    await expect(plan.resolveMany([item])).rejects.toThrow(/Post.private.*(ownerId|id)/);
  }
  expect(check).not.toHaveBeenCalled();
  expect(await plan.resolve({ ...row, ownerId: null })).toEqual({ id: '1', private: null });
  expect(check).toHaveBeenCalledWith({ id: '1', ownerId: null }, undefined, undefined);
  expect(resolve).not.toHaveBeenCalled();
});

test('mixed views keep policy-only columns out of legacy callbacks and resolved output', async () => {
  const view = dataView<Row>('Post')({
    id: true,
    legacy: resolver({
      authorize: (item: Row) => !Object.hasOwn(item, 'ownerId'),
      resolve: ({ title }: Row) => title,
      select: { title: true },
    }),
    mine: resolver({
      authorize: { check: ({ ownerId }) => ownerId === 'ada', select: { ownerId: true } },
      resolve: () => true,
    }),
    ownerId: true,
  });
  const plan = createViewPlan({ select: ['mine', 'legacy'], view });
  expect(plan.root.selectedFields).toEqual(new Set(['id', 'ownerId', 'title']));
  expect(await plan.resolve(row)).toEqual({ id: '1', legacy: 'Hello', mine: true });
  const parent = dataView<{ id: string; posts: Array<Row> }>('Page')({
    id: true,
    posts: list(view),
    visible: resolver({ resolve: ({ posts }) => !Object.hasOwn(posts[0], 'ownerId') }),
  });
  const page = createViewPlan({ select: ['posts.mine', 'visible'], view: parent });
  expect(await page.resolve({ id: 'p', posts: [row] })).toMatchObject({ visible: true });
  expect(row.ownerId).toBe('ada');
});

test('a column requested separately stays available to existing resolvers in either order', async () => {
  const view = dataView<Row>('Post')({
    id: true,
    legacy: resolver({ resolve: (item: Row) => item.ownerId, select: { ownerId: true } }),
    mine: memo({
      authorize: { check: () => true, select: { ownerId: true } },
      resolve: () => true,
    }),
  });
  for (const select of [
    ['mine', 'legacy'],
    ['legacy', 'mine'],
  ]) {
    expect(await createViewPlan({ select, view }).resolve(row)).toEqual({
      id: '1',
      legacy: 'ada',
      mine: true,
    });
  }
});

test('bound checks infer selected keys, require context and receive only field arguments', async () => {
  const server = createFateServerTypes<{ viewerId: string }>();
  const checkId = (input: Pick<Row, 'id'>) => {
    expect(input).toEqual({ id: '1' });
    return true;
  };
  const view = server.dataView<Row>('Post')({
    id: true,
    mine: server.resolver({
      authorize: {
        check: (input, ctx, args) => {
          expectTypeOf(input).toEqualTypeOf<Pick<Row, 'id' | 'ownerId'>>();
          expectTypeOf(ctx).toEqualTypeOf<{ viewerId: string }>();
          expect(args).toEqual({ mode: 'own' });
          return ctx.viewerId === input.ownerId;
        },
        select: { ownerId: true },
      },
      resolve: (_: Row) => true,
    }),
    visible: server.memo({
      authorize: { check: checkId },
      resolve: (_: Row) => true,
    }),
  });
  expectTypeOf<DataViewResult<typeof view>['mine']>().toEqualTypeOf<boolean | null>();
  const config = {
    args: { root: true },
    select: ['mine', 'visible'],
    selectionArgs: { mine: { mode: 'own' } },
    view,
  };
  await expect(createViewPlan(config).resolve(row)).rejects.toThrow(/requires a server context/);
  const plan = createViewPlan({ ...config, ctx: { viewerId: 'ada' } });
  expect(await plan.resolve(row)).toEqual({ id: '1', mine: true, visible: true });
});

test('policy inputs and result types follow the declaration', () => {
  const view = dataView<Row>('Post')({
    id: true,
    mine: memo({
      authorize: {
        check: (input) => {
          expectTypeOf(input).toEqualTypeOf<Pick<Row, 'id' | 'ownerId'>>();
          return input.ownerId === 'ada';
        },
        select: { ownerId: true },
      },
      resolve: (row: Row) => row.title,
    }),
    public: resolver({ resolve: (row: Row) => row.title }),
    visible: resolver<Row, boolean>({
      authorize: { check: ({ id }) => !!id },
      resolve: () => true,
    }),
  });
  type Result = DataViewResult<typeof view>;
  expectTypeOf<Result['mine']>().toEqualTypeOf<string | null>();
  expectTypeOf<Result['visible']>().toEqualTypeOf<boolean | null>();
  expectTypeOf<Result['public']>().toEqualTypeOf<string>();
  resolver({
    // @ts-expect-error A check cannot require a column without selecting it.
    authorize: { check: (input: Pick<Row, 'id' | 'ownerId'>) => !!input.ownerId },
    resolve: (_: Row) => true,
  });
  resolver<Row, boolean, unknown, 'ownerId'>({
    // @ts-expect-error Explicit policy keys must be backed by a selection.
    authorize: { check: () => true },
    resolve: () => true,
  });
});

test('a nested policy preserves columns required by a parent resolver', async () => {
  const child = dataView<Row>('Post')({
    id: true,
    mine: resolver({
      authorize: { check: ({ ownerId }) => ownerId === 'ada', select: { ownerId: true } },
      resolve: () => true,
    }),
  });
  const view = dataView<{ child: Row; id: string }>('Page')({
    child,
    id: true,
    report: resolver({
      resolve: ({ child }) => child.ownerId,
      select: () => ({ child: { select: { ownerId: true } } }),
    }),
  });
  for (const select of [
    ['report', 'child.mine'],
    ['child.mine', 'report'],
  ]) {
    const plan = createResolver({ select, view });
    expect(await plan.resolve({ child: row, id: 'p' })).toEqual({
      child: { id: '1', mine: true },
      id: 'p',
      report: 'ada',
    });
  }
});

test('policy inputs cannot depend on a relation projection', () => {
  const view = dataView<{ child: Row; id: string }>('Page')({
    child: dataView<Row>('Post')({ id: true }),
    id: true,
    visible: resolver({
      authorize: { check: () => true, select: { child: true } },
      resolve: () => true,
    }),
  });
  expect(() => createViewPlan({ select: ['visible'], view })).toThrow(/Page.visible.*child/);
});

test('development deprecation warnings skip lazy fields and run only at declaration', () => {
  vi.stubEnv('NODE_ENV', 'development');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const view = dataView<Row>('Post')({
      id: true,
      get lazy(): true {
        throw new Error('read a lazy field');
      },
      legacy: resolver({ authorize: () => true, resolve: () => true }),
      mine: memo({ authorize: { check: () => true }, resolve: () => true }),
    });
    createViewPlan({ select: ['legacy'], view });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Post.legacy.*deprecated/));
  } finally {
    warn.mockRestore();
    vi.unstubAllEnvs();
  }
});

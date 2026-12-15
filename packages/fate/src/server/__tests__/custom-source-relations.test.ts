import { expect, test, vi } from 'vite-plus/test';
import type { AnyRecord } from '../../types.ts';
import { dataView, reference, list, type DataView } from '../dataView.ts';
import { resolveSourceByIds, createSourceRegistry, type SourceByIdsHandler } from '../executor.ts';
import { createFateServer } from '../http.ts';
import type { SourceDefinition } from '../source.ts';

type Team = { id: string; name: string };
type User = { id: string; name: string; team: { id: string } };
type Post = { author: { id: string }; id: string; title: string };

const teamView = dataView<Team>('Team')({ id: true, name: true });
const userView = dataView<User>('User')({ id: true, name: true, team: reference(teamView) });
const postView = dataView<Post>('Post')({ author: reference(userView), id: true, title: true });

const teamSource: SourceDefinition<Team> = { id: 'id', view: teamView };
const userSource: SourceDefinition<User> = { id: 'id', view: userView };
const postSource: SourceDefinition<Post> = { id: 'id', view: postView };

const teams = [{ id: 't1', name: 'Core' }];

// Upstream rows hold refs, not nested records, the way an aggregated REST or
// key-value API returns them.
const users = [
  { id: 'u1', name: 'Ada', team: { id: 't1' } },
  { id: 'u2', name: 'Grace', team: { id: 't1' } },
];

const posts = [
  { author: { id: 'u1' }, id: 'p1', title: 'One' },
  { author: { id: 'u2' }, id: 'p2', title: 'Two' },
  { author: { id: 'u1' }, id: 'p3', title: 'Three' },
];

const pick = <Row extends { id: string }>(rows: Array<Row>, ids: Array<string>) =>
  rows.filter((row) => ids.includes(row.id));

const createServer = () => {
  const postByIds = vi.fn<SourceByIdsHandler<unknown>>(async ({ ids }) => pick(posts, ids));
  const userByIds = vi.fn<SourceByIdsHandler<unknown>>(async ({ ids }) => pick(users, ids));
  const teamByIds = vi.fn<SourceByIdsHandler<unknown>>(async ({ ids }) => pick(teams, ids));

  const sourcesByFields = new Map<DataView<AnyRecord>['fields'], SourceDefinition<AnyRecord>>([
    [postView.fields, postSource as SourceDefinition<AnyRecord>],
    [teamView.fields, teamSource as SourceDefinition<AnyRecord>],
    [userView.fields, userSource as SourceDefinition<AnyRecord>],
  ]);

  const fate = createFateServer({
    roots: { posts: list(postView) },
    sources: {
      getSource: <Item extends AnyRecord>(target: DataView<Item> | SourceDefinition<Item>) =>
        ('view' in target ? target : sourcesByFields.get(target.fields)!) as SourceDefinition<Item>,
      registry: createSourceRegistry([
        [
          postSource as SourceDefinition<AnyRecord>,
          {
            byIds: postByIds,
            connection: async ({ take }) => posts.slice(0, take),
          },
        ],
        [teamSource as SourceDefinition<AnyRecord>, { byIds: teamByIds }],
        [userSource as SourceDefinition<AnyRecord>, { byIds: userByIds }],
      ]),
    },
  });

  return { fate, postByIds, teamByIds, userByIds };
};

const request = async (fate: ReturnType<typeof createServer>['fate'], operations: unknown) => {
  const response = await fate.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({ operations, version: 1 }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  return response.json();
};

test('fills a ref returned by a custom source from the related source', async () => {
  const { fate, userByIds } = createServer();
  expect(fate.manifest.types).toEqual({ Post: true });

  const body = await request(fate, [
    { id: 'post', ids: ['p1'], kind: 'byId', select: ['title', 'author.name'], type: 'Post' },
  ]);

  expect(body).toMatchObject({
    results: [
      {
        data: [{ author: { id: 'u1', name: 'Ada' }, id: 'p1', title: 'One' }],
        id: 'post',
        ok: true,
      },
    ],
  });
  expect(userByIds).toHaveBeenCalledTimes(1);
  const [{ ids, plan }] = userByIds.mock.calls[0];
  expect(ids).toEqual(['u1']);
  // The related source sees the nested selection, so it can fetch only what the
  // client asked for.
  expect([...plan.selectedPaths]).toContain('name');
});

test('batches a relation level into one de-duplicated byIds call', async () => {
  const { fate, userByIds } = createServer();

  const body = await request(fate, [
    { args: { first: 3 }, id: 'posts', kind: 'list', name: 'posts', select: ['author.name'] },
  ]);

  expect(body).toMatchObject({
    results: [
      {
        data: {
          items: [
            { node: { author: { id: 'u1', name: 'Ada' }, id: 'p1' } },
            { node: { author: { id: 'u2', name: 'Grace' }, id: 'p2' } },
            { node: { author: { id: 'u1', name: 'Ada' }, id: 'p3' } },
          ],
        },
        id: 'posts',
        ok: true,
      },
    ],
  });
  // Three posts, two distinct authors: one call, each id once.
  expect(userByIds).toHaveBeenCalledTimes(1);
  expect(userByIds.mock.calls[0][0].ids.toSorted()).toEqual(['u1', 'u2']);
});

test('recurses into nested selections, batching each level', async () => {
  const { fate, teamByIds, userByIds } = createServer();

  const body = await request(fate, [
    {
      args: { first: 3 },
      id: 'posts',
      kind: 'list',
      name: 'posts',
      select: ['author.name', 'author.team.name'],
    },
  ]);

  const core = { id: 't1', name: 'Core' };
  expect(body).toMatchObject({
    results: [
      {
        data: {
          items: [
            { node: { author: { id: 'u1', name: 'Ada', team: core }, id: 'p1' } },
            { node: { author: { id: 'u2', name: 'Grace', team: core }, id: 'p2' } },
            { node: { author: { id: 'u1', name: 'Ada', team: core }, id: 'p3' } },
          ],
        },
        id: 'posts',
        ok: true,
      },
    ],
  });
  expect(userByIds).toHaveBeenCalledTimes(1);
  expect(userByIds.mock.calls[0][0].ids.toSorted()).toEqual(['u1', 'u2']);
  // Both authors are on the same team, so the second level is one call for one id.
  expect(teamByIds).toHaveBeenCalledTimes(1);
  expect(teamByIds.mock.calls[0][0].ids).toEqual(['t1']);
});

test('foreign keys belong to the source, preserve input, and require visible targets even for id-only reads', async () => {
  const view = dataView<{ authorId: number | null; id: string }>('Blog')({
    author: reference(userView, { from: 'authorId' }),
    id: true,
  });
  const source = { id: 'id', view };
  const rows = [
    { authorId: 0, id: 'a' },
    { authorId: 1, id: 'b' },
    { authorId: null, id: 'c' },
    { authorId: 3, id: 'd' },
  ].map((row) => Object.freeze(row));
  const byIds = vi.fn(async () => [
    { id: 3, name: 'private' },
    { id: 0, name: 'private' },
  ]);
  const registry = createSourceRegistry([
    [source, { byIds: async () => rows }],
    [userSource, { byIds }],
  ]);
  const read = (select: Array<string>) =>
    resolveSourceByIds({
      ctx: {},
      ids: rows.map((row) => row.id),
      input: { select },
      registry,
      source,
    });
  await read(['id']);
  expect(byIds).not.toHaveBeenCalled();
  expect(await read(['author.id'])).toEqual([
    { author: { id: 0 }, id: 'a' },
    { author: null, id: 'b' },
    { author: null, id: 'c' },
    { author: { id: 3 }, id: 'd' },
  ]);
  expect(byIds).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ids: ['0', '1', '3'] }));
  registry.set(userSource, { byId: async () => null });
  await expect(read(['author.name'])).rejects.toThrow(/byIds.*User/);
  registry.set({ ...userSource }, { byIds });
  await expect(read(['author.name'])).rejects.toThrow(/Multiple sources/);
});

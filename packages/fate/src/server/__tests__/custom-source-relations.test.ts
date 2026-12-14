import { expect, test, vi } from 'vite-plus/test';
import type { AnyRecord } from '../../types.ts';
import { dataView, list, type DataView } from '../dataView.ts';
import { createSourceRegistry, type SourceByIdsHandler } from '../executor.ts';
import { createFateServer } from '../http.ts';
import type { SourceDefinition } from '../source.ts';

// Proposal: a custom (non-ORM) source can return a relation as a ref (`{ id }`)
// and fate fills the client's nested selection from the related source's
// `byIds`. Each level is batched across all parents and de-duplicated per
// request. Today fate only resolves relation data the parent already holds, so
// every custom `byIds` handler has to walk the selection and fill nested
// records itself.

type Team = { __typename: 'Team'; id: string; name: string };
type User = { __typename: 'User'; id: string; name: string; team: Team };
type Post = { __typename: 'Post'; author: User; id: string; title: string };

const teamView = dataView<Team>('Team')({ id: true, name: true });
const userView = dataView<User>('User')({ id: true, name: true, team: teamView });
const postView = dataView<Post>('Post')({ author: userView, id: true, title: true });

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

test.fails('fills a ref returned by a custom source from the related source', async () => {
  const { fate, userByIds } = createServer();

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

test.fails('batches a relation level into one de-duplicated byIds call', async () => {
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

test.fails('recurses into nested selections, batching each level', async () => {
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

test.fails('de-duplicates related records across operations in one request', async () => {
  const { fate, userByIds } = createServer();

  const body = await request(fate, [
    { id: 'first', ids: ['p1'], kind: 'byId', select: ['author.name'], type: 'Post' },
    { id: 'second', ids: ['p3'], kind: 'byId', select: ['author.name'], type: 'Post' },
  ]);

  expect(body).toMatchObject({
    results: [
      { data: [{ author: { id: 'u1', name: 'Ada' }, id: 'p1' }], id: 'first', ok: true },
      { data: [{ author: { id: 'u1', name: 'Ada' }, id: 'p3' }], id: 'second', ok: true },
    ],
  });
  // p1 and p3 share an author, so the request fetches u1 once.
  expect(userByIds).toHaveBeenCalledTimes(1);
  expect(userByIds.mock.calls[0][0].ids).toEqual(['u1']);
});

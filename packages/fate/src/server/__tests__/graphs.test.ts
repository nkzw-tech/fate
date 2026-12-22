import { expect, expectTypeOf, test } from 'vite-plus/test';
import { createClientSource } from '../../codegen.ts';
import {
  createHTTPTransport,
  errorBoundary,
  view,
  createClient,
  clientRoot,
  type ViewRef,
} from '../../index.ts';
import { createConnectionReader } from '../../list.ts';
import {
  createFateServer,
  dataView,
  reference,
  list,
  type Entity,
  defineGraph,
  type InferFateAPI,
  FateFieldError,
  resolver,
  memo,
  type SourceDefinition,
  type SourceRegistry,
} from '../../server.ts';
import { ConnectionTag } from '../../types.ts';
import { resolveSourceByIds, createSourceRegistry } from '../executor.ts';

type Ticket = { __typename: 'Ticket'; id: string; title: string };
type Person = {
  __typename: 'Person';
  id: string;
  label: string;
  summary: string;
  tickets: Array<Ticket>;
};
type Team = { __typename: 'Team'; id: string; name: string };
const directory = defineGraph<{ Person: Person; Team: Team; Ticket: Ticket }>('directory', 1, {
  Person: {
    fields: { id: true, label: true, summary: true, tickets: { listOf: 'Ticket' } },
    inputs: { summary: ['label'] },
  },
  Team: { fields: { id: true, name: true } },
  Ticket: { fields: { id: true, title: true } },
});
const thread = dataView<{ id: string; ownerId: string; subject: string; teamId: string }>('Thread')(
  {
    byline: memo({
      resolve: (_, { owner }: { owner: { label: string } | null }) => owner?.label,
      select: { owner: { label: true } },
    }),
    id: true,
    owner: reference(directory.Person, { from: 'ownerId' }),
    subject: true,
    team: reference(directory.Team, { from: 'teamId' }),
  },
);
type Thread = Entity<typeof thread, 'Thread'>;
const ticketView = view<Ticket>()({ id: true, title: true });
const personView = view<Person>()({
  id: true,
  label: { args: { locale: 'en' } },
  tickets: {
    args: { first: 2 },
    items: { cursor: true, node: ticketView },
    pagination: { hasNext: true, nextCursor: true },
  },
});
const threadView = view<Thread>()({
  owner: errorBoundary(personView),
  subject: true,
  team: { name: true },
});
const makeSources = <C>(registry: SourceRegistry<C>) => ({
  getSource: (view: SourceDefinition['view']) =>
    [...registry.keys()].find((s) => s.view.fields === view.fields)!,
  registry,
});
const post = (operations: Array<unknown>) =>
  new Request('http://inbox/fate', {
    body: JSON.stringify({ operations, version: 4 }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
const operation = (ids: Array<string>, select: Array<string>) => ({
  id: '1',
  ids,
  kind: 'byId',
  select,
  type: 'Thread',
});
const setup = ({
  bad,
  down,
  intercept,
  invalid,
  limit,
  malformed,
}: {
  bad?: string;
  down?: boolean;
  intercept?: (req: Request) => Promise<Response>;
  invalid?: boolean;
  limit?: number;
  malformed?: unknown;
} = {}) => {
  const calls: Array<Array<{ ids: Array<string>; selectionArgs?: unknown; type: string }>> = [];
  const ticket = dataView<{ id: string; title: string }>('Ticket')({
    id: true,
    title: resolver({
      resolve: ({ id, title }) => {
        if (id === bad) {
          throw new FateFieldError('TITLE', 'Hidden title');
        }
        return title;
      },
      select: { title: true },
    }),
  });
  const team = dataView<{ id: string; name: string }>('Team')({ id: true, name: true });
  const person = dataView<{ id: string; tickets: Array<{ id: string; title: string }> }>('Person')({
    id: true,
    label: resolver<{ id: string }, string, string>({
      resolve: ({ id }, ctx, args) => {
        if (id === bad) {
          throw new FateFieldError('LABEL', 'No label');
        }
        return id + '-' + ctx + '-' + args?.locale;
      },
    }),
    summary: memo({ resolve: (_, { label }: { label: string }) => label, select: { label: true } }),
    tickets: list(ticket),
  });
  const owner = createFateServer({
    context: ({ request }) => request.headers.get('viewer')!,
    fieldErrors: true,
    roots: { people: list(person), teams: list(team) },
    sources: makeSources<string>(
      createSourceRegistry([
        [
          { id: 'id', view: person },
          {
            byIds: async ({ ids }) =>
              ids
                .filter((id) => id !== 'missing')
                .reverse()
                .map((id) => ({
                  id,
                  tickets: Array.from({ length: 4 }, (_, i) => ({ id: id + i, title: String(i) })),
                })),
          },
        ],
        [
          { id: 'id', view: team },
          { byIds: async ({ ids }) => ids.map((id) => ({ id, name: 'team' })) },
        ],
        [{ id: 'id', view: ticket }, { byIds: async () => [] }],
      ]),
    ),
  });
  const local = makeSources<{ viewer: string }>(
    createSourceRegistry([
      [
        { id: 'id', view: thread },
        {
          byIds: async ({ ids }) =>
            ids.map((id) => ({
              id,
              ownerId: id === '0' ? 'missing' : 'p' + (Number(id) % 2),
              subject: 'hello',
              teamId: 'g',
            })),
        },
      ],
    ]),
  );
  const fate = createFateServer({
    context: ({ request }) => ({ viewer: request.headers.get('viewer') ?? 'ada' }),
    fieldErrors: true,
    graphs: [
      {
        byId: ['Person', 'Team', 'Ticket'],
        fetch: async (req, ctx) => {
          calls.push(
            ((await req.clone().json()) as { operations: (typeof calls)[number] }).operations,
          );
          if (intercept) {
            return intercept(req);
          }
          if (down) {
            throw new Error('offline');
          }
          if (malformed) {
            return Response.json({
              results: [
                {
                  data: [
                    { id: 'p1', tickets: malformed },
                    { id: 'p0', tickets: null },
                  ],
                  id: '1',
                  ok: true,
                },
              ],
              version: 4,
            });
          }
          if (invalid) {
            return Response.json({
              results: [{ data: [{ id: 'extra' }], id: '1', ok: true }],
              version: 4,
            });
          }
          req.headers.set('viewer', ctx.viewer);
          return owner.handleRequest(req);
        },
        graph: directory,
      },
    ],
    idempotency: { execute: ({ resolve }) => resolve({ viewer: 'transaction' }) },
    maxPageSize: limit,
    mutations: {
      rename: {
        resolve: async ({ ctx, selection }) => {
          const [row] = await resolveSourceByIds({
            ctx,
            ids: ['1'],
            input: selection,
            registry: local.registry,
            source: local.getSource(thread),
          });
          return row;
        },
        type: 'Thread',
      },
    },
    queries: {
      read: {
        resolve: async ({ ctx, input }) => {
          const [row] = await resolveSourceByIds({
            ctx,
            ids: ['1'],
            input,
            registry: local.registry,
            source: local.getSource(thread),
          });
          return row;
        },
        type: 'Thread',
      },
    },
    roots: {
      feed: list(
        { Person: directory.Person, Team: directory.Team, Thread: thread },
        {
          query: async () => [
            { __typename: 'Person' as const, cursor: 'p', id: 'p1' },
            { __typename: 'Thread' as const, cursor: 't', id: '1' },
            { __typename: 'Team' as const, cursor: 'g', id: 'g' },
          ],
          typeName: 'FeedItem',
        },
      ),
      threads: list(thread),
    },
    sources: local,
  });
  const types: Array<Omit<import('../../types.ts').TypeConfig, 'getId'>> = [
    { fields: { owner: { type: 'Person' }, team: { type: 'Team' } }, type: 'Thread' },
    { fields: { tickets: { listOf: 'Ticket' } }, type: 'Person' },
    { type: 'Ticket' },
    { type: 'Team' },
  ];
  const client = createClient({
    roots: { thread: clientRoot<Thread, 'Thread'>('Thread') },
    transport: createHTTPTransport({
      fetch: (url, init) => fate.handleRequest(new Request(url, init)),
      live: false,
      url: 'http://inbox/fate',
    }),
    types,
  });
  const send = async (...ops: Array<unknown>) =>
    (
      (await (
        await fate.handleRequest(post(ops))
      ).json()) as import('../../protocol.ts').FateProtocolResponse
    ).results;
  return { calls, client, fate, local, send };
};

test('delegates one subtree per group and refetches the next page by its foreign owner', async () => {
  const { calls, client, fate } = setup();
  expectTypeOf<InferFateAPI<typeof fate>['graphTypes']['Person']>().toEqualTypeOf<Person>();
  const result = await client.request({ thread: { id: '1', view: threadView } });
  const { owner } = (await client.readView(threadView, result.thread!)).data;
  expect.assert(owner.ok && owner.value);
  const ref: ViewRef<'Person'> = owner.value;
  expect(ref.id).toBe('p1');
  const data = (await client.readView(personView, owner.value)).data;
  expect(data.label).toBe('p1-ada-en');
  expect(calls).toHaveLength(1);
  expect(calls[0].map((o) => o.type)).toEqual(['Person', 'Team']);
  const connection: unknown = data.tickets;
  const reader = createConnectionReader(
    client,
    (connection as { [ConnectionTag]: import('../../types.ts').ConnectionMetadata })[ConnectionTag],
  );
  await reader.load(ticketView, 'forward');
  expect(reader.getSnapshot()?.ids).toEqual([
    'Ticket:p10',
    'Ticket:p11',
    'Ticket:p12',
    'Ticket:p13',
  ]);
  expect(calls[1][0]).toMatchObject({
    selectionArgs: { tickets: { after: 'p11', first: 2 } },
    type: 'Person',
  });
  const code = createClientSource({
    moduleExports: { fate, thread },
    moduleName: './inbox.ts',
    transport: 'native',
  });
  expect(code).toContain("FateAPI['graphTypes']['Person']");
  expect(code).not.toContain('import type { Person,');
});

test('matches IDs, preserves missing rows and places errors at all affected indices', async () => {
  const { calls, send } = setup({ bad: 'p1' });
  const [result] = await send(
    operation(['0', '1', '2', '3'], ['owner.label', 'subject', 'team.name']),
  );
  expect(result.data).toMatchObject([
    { owner: null },
    { owner: { label: null } },
    { owner: { label: 'p0-ada-undefined' } },
    { owner: { label: null } },
  ]);
  expect.assert(!result.ok);
  expect(result.fieldErrors).toEqual(
    [1, 3].map((i) => ({ code: 'LABEL', message: 'No label', path: [i, 'owner', 'label'] })),
  );
  expect(calls[0][0].ids).toEqual(['missing', 'p1', 'p0']);
});

test('a public field error is caught by the caller boundary', async () => {
  const { client } = setup({ bad: 'p1' });
  const { thread } = await client.request({ thread: { id: '1', view: threadView } });
  const { data } = await client.readView(threadView, thread!);
  expect(data.subject).toBe('hello');
  expect(data.owner).toMatchObject({ errors: [{ code: 'LABEL' }], ok: false });
});

test.each([{ down: true }, { invalid: true }])(
  'a failed owner preserves the local selection with %j',
  async (options) => {
    const { send } = setup(options);
    const [result] = await send(operation(['1', '3'], ['owner.label', 'subject']));
    expect(result).toMatchObject({
      data: [
        { owner: null, subject: 'hello' },
        { owner: null, subject: 'hello' },
      ],
      fieldErrors: [0, 1].map((i) => ({ code: 'UNAVAILABLE', path: [i, 'owner'] })),
      ok: false,
    });
  },
);

test('enforces host page sizes and rejects selections outside the imported shape', async () => {
  const { calls, send } = setup({ limit: 1 });
  const [response] = await send({
    ...operation(['1'], ['owner.tickets.title']),
    selectionArgs: { 'owner.tickets': { first: 8 } },
  });
  expect(response).toMatchObject({
    data: [
      { owner: { tickets: { items: [{ node: { title: '0' } }], pagination: { hasNext: true } } } },
    ],
    ok: true,
  });
  expect(calls[0][0].selectionArgs).toEqual({ tickets: { first: 1 } });
  const [unknown] = await send(operation(['2'], ['owner.internal']));
  expect(unknown).toMatchObject({ error: { code: 'BAD_REQUEST' }, ok: false });
  await send(operation(['2'], ['subject']));
  expect(calls).toHaveLength(1);
});

test('matching direct and referenced lookups share work within one viewer request', async () => {
  const { calls, fate } = setup();
  const ops = [
    operation(['1', '3'], ['owner.label']),
    { ...operation(['p1'], ['label']), id: '2', type: 'Person' },
  ];
  const read = async (viewer: string) => {
    const request = post(ops);
    request.headers.set('viewer', viewer);
    const { results } = (await (
      await fate.handleRequest(request)
    ).json()) as import('../../protocol.ts').FateProtocolResponse;
    const label = 'p1-' + viewer + '-undefined';
    expect(results).toMatchObject([
      { data: [{ owner: { label } }, { owner: { label } }] },
      { data: [{ label }] },
    ]);
  };
  await Promise.all([read('ada'), read('bob')]);
  expect(calls).toHaveLength(2);
  for (const batch of calls) {
    expect(batch).toMatchObject([{ ids: ['p1'] }]);
  }
});

test('requires an unambiguous, explicit binding for each reachable entity', () => {
  const { local } = setup();
  const options = { roots: { threads: list(thread) }, sources: local };
  const binding = {
    byId: ['Person', 'Team', 'Ticket'] as const,
    fetch: async () => Response.error(),
    graph: directory,
  };
  expect(() => createFateServer(options)).toThrow(/Missing graph lookup/);
  expect(() =>
    createFateServer({ ...options, graphs: [{ ...binding, byId: ['Person', 'Team'] }] }),
  ).toThrow(/Ticket/);
  expect(() => createFateServer({ ...options, graphs: [binding, binding] })).toThrow(
    /duplicate graph/,
  );
  expect(local.registry.size).toBe(1);
});

test('a custom query using the original adapter resolves graph references', async () => {
  const { send } = setup();
  const [response] = await send({ id: 'r', kind: 'query', name: 'read', select: ['owner.label'] });
  expect(response).toMatchObject({ data: { owner: { label: 'p1-ada-undefined' } }, ok: true });
});

test('a write in the batch disables sharing without resetting the graph hop budget', async () => {
  const { calls, fate } = setup();
  const request = post([
    operation(['1'], ['owner.label']),
    { id: 'w', kind: 'mutation', name: 'write', select: ['id'] },
  ]);
  request.headers.set('x-fate-hops', '8');
  const { results } = (await (
    await fate.handleRequest(request)
  ).json()) as import('../../protocol.ts').FateProtocolResponse;
  expect(results[0].ok).toBe(false);
  expect(calls).toHaveLength(0);
});

test('checks the graph selection even without IDs and supports the type discriminator', async () => {
  const { send } = setup();
  const [empty] = await send(operation([], ['owner.secret']));
  expect(empty).toMatchObject({ error: { code: 'BAD_REQUEST' } });
  const [args] = await send({
    ...operation([], ['owner.label']),
    selectionArgs: { owner: { locale: 'de' } },
  });
  expect(args).toMatchObject({ error: { code: 'BAD_REQUEST' } });
  const [typed] = await send(operation(['1'], ['owner.__typename', 'owner.label']));
  expect(typed).toMatchObject({
    data: [{ owner: { __typename: 'Person', label: 'p1-ada-undefined' } }],
  });
});

test.each([{ malformed: [] }, { malformed: { id: 'wrong' } }])(
  'isolates malformed connections to their own parent %j',
  async (options) => {
    const { send } = setup(options);
    const [result] = await send(operation(['1', '2'], ['subject', 'owner.tickets.title']));
    expect(result).toMatchObject({
      data: [
        { owner: null, subject: 'hello' },
        { owner: { id: 'p0' }, subject: 'hello' },
      ],
      fieldErrors: [{ path: [0, 'owner'] }],
    });
  },
);

test.each([false, true])(
  'a computed page cursor and visible fields require the same graph entity (changed: %s)',
  async (changed) => {
    const graph = defineGraph<{
      Person: Person & { team: Team };
      Team: Team & { abbr: string };
      Ticket: Ticket;
    }>('directory', 1, {
      Person: {
        fields: {
          id: true,
          label: true,
          summary: true,
          team: { type: 'Team' },
          tickets: { listOf: 'Ticket' },
        },
      },
      Team: { fields: { abbr: true, id: true, name: true } },
      Ticket: { fields: { id: true, title: true } },
    });
    const postView = dataView<{ id: string; ownerId: string }>('Post')({
      id: memo({
        resolve: (_, { owner }: { owner: { label: string; team: { name: string } } | null }) =>
          owner!.label + owner!.team.name,
        select: { owner: { label: true, team: { name: true } } },
      }),
      owner: reference(graph.Person, { from: 'ownerId' }),
    });
    const feed = dataView<{ id: string; posts: Array<{ id: string; ownerId: string }> }>('Feed')({
      id: true,
      posts: list(postView),
    });
    const sources = makeSources(
      createSourceRegistry([
        [
          { id: 'id', view: feed },
          {
            byIds: async () => [
              {
                id: 'f',
                posts: [
                  { id: '1', ownerId: 'a' },
                  { id: '2', ownerId: 'b' },
                ],
              },
            ],
          },
        ],
        [{ id: 'id', view: postView }, { byIds: async () => [] }],
      ]),
    );
    const calls: Array<Array<string>> = [];
    const server = createFateServer({
      graphs: [
        {
          byId: ['Person', 'Team', 'Ticket'],
          fetch: async (request) => {
            const {
              operations: [{ id, ids, select }],
            } = (await request.json()) as {
              operations: Array<{ id: string; ids: Array<string>; select: Array<string> }>;
            };
            calls.push(select);
            return Response.json({
              results: [
                {
                  data: ids.map((id) => ({
                    id,
                    label: id + calls.length,
                    team: {
                      abbr: 'GR',
                      id: changed ? 't' + calls.length : 't',
                      name: 'team' + calls.length,
                    },
                    tickets: null,
                  })),
                  id,
                  ok: true,
                },
              ],
              version: 4,
            });
          },
          graph,
        },
      ],
      roots: { feeds: list(feed) },
      sources,
    });
    const response = await server.handleRequest(
      post([
        {
          ...operation(
            ['f'],
            [
              'posts.owner.label',
              'posts.owner.team.name',
              'posts.owner.team.abbr',
              'posts.owner.tickets.title',
            ],
          ),
          selectionArgs: { posts: { after: 'a1team1', first: 1 } },
          type: 'Feed',
        },
      ]),
    );
    const { results } = (await response.json()) as { results: Array<unknown> };
    if (changed) {
      expect(results[0]).toMatchObject({ error: { code: 'INTERNAL_ERROR' }, ok: false });
    } else {
      const node = { owner: { label: 'b1', team: { abbr: 'GR', name: 'team1' } } };
      expect(results[0]).toMatchObject({
        data: [{ posts: { items: [{ cursor: 'b1team1', node }] } }],
      });
    }
    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toContain('label');
    expect(calls[1]).not.toContain('team.name');
  },
);

test('a mixed feed keeps memo arguments separate from aliases on both sides of a graph', async () => {
  const { calls, send } = setup();
  const [response] = await send({
    id: '1',
    kind: 'list',
    name: 'feed',
    select: ['english:label', 'summary', 'owner.english:label', 'byline'],
    selectionArgs: {
      'english:label': { locale: 'en' },
      label: { locale: 'fr' },
      'owner.english:label': { locale: 'en' },
      'owner.label': { locale: 'fr' },
    },
  });
  expect(response).toMatchObject({
    data: {
      items: [
        { node: { __typename: 'Person', 'english:label': 'p1-ada-en', summary: 'p1-ada-fr' } },
        {
          node: {
            __typename: 'Thread',
            byline: 'p1-ada-fr',
            owner: { 'english:label': 'p1-ada-en' },
          },
        },
        { node: { __typename: 'Team', id: 'g' } },
      ],
    },
    ok: true,
  });
  expect(calls.flat().find(({ type }) => type === 'Team')!.selectionArgs).toBeUndefined();
});

test('local writes can read their selected references without losing the committed result', async () => {
  const { send } = setup({ down: true });
  const [result] = await send({
    id: 'w',
    kind: 'mutation',
    name: 'rename',
    select: ['subject', 'owner.label'],
  });
  expect(result).toMatchObject({
    committed: true,
    data: { owner: null, subject: 'hello' },
    fieldErrors: [{ code: 'UNAVAILABLE', path: ['owner'] }],
    ok: false,
  });
});

test('isolates delegated reads inside a write transaction from sibling viewer reads', async () => {
  const { send } = setup();
  const results = await send(operation(['1'], ['owner.label']), {
    id: 'w',
    kind: 'mutation',
    mutation: { id: 'a', scope: 'b' },
    name: 'rename',
    select: ['owner.label'],
  });
  expect(results).toMatchObject([
    { data: [{ owner: { label: 'p1-ada-undefined' } }] },
    { data: { owner: { label: 'p1-transaction-undefined' } } },
  ]);
});

test('preserves an owner error on the same edge under each referencing record', async () => {
  const { send } = setup({ bad: 'p11' });
  const [response] = await send(operation(['1', '2', '3'], ['owner.tickets.title']));
  expect(response).toMatchObject({
    fieldErrors: [0, 2].map((i) => ({
      code: 'TITLE',
      path: [i, 'owner', 'tickets', 'items', 1, 'node', 'title'],
    })),
    ok: false,
  });
});

test('cancelling the host read aborts the upstream batch', async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const { fate } = setup({
    intercept: async ({ signal }) => {
      started.resolve(signal);
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    },
  });
  const controller = new AbortController();
  const response = fate.handleRequest(
    new Request(post([operation(['1'], ['owner.label', 'team.name'])]), {
      signal: controller.signal,
    }),
  );
  const signal = await started.promise;
  controller.abort();
  await response;
  expect(signal.aborted).toBe(true);
});

test('a stale graph field on a local mutation result cannot turn a write into a retry', async () => {
  const { calls, send } = setup();
  const [response] = await send({
    id: 'w',
    kind: 'mutation',
    name: 'rename',
    select: ['subject', 'owner.removed'],
  });
  expect(response).toMatchObject({
    committed: true,
    data: { owner: null, subject: 'hello' },
    fieldErrors: [{ path: ['owner'] }],
    ok: false,
  });
  expect(calls).toHaveLength(0);
});

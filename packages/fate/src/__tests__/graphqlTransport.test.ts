import { buildSchema, graphql, parse, validate } from 'graphql';
import { beforeEach, expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { alias } from '../alias.ts';
import { clientSchema, type EntityOf } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { createGraphQLArgumentSchema } from '../codegen/graphql.ts';
import { memo, dataView, field } from '../data-view.ts';
import type { GraphQLSelectedResult } from '../graphql-types.ts';
import { graphQLOutputRelations, isGraphQLEntity } from '../graphqlSchema.ts';
import { createGraphQLTransport, graphqlValueRoot } from '../graphqlTransport.ts';
import { mutation, valueMutation } from '../mutation.ts';
import { clientRoot, clientValueRoot } from '../root.ts';
import {
  ConnectionTag,
  type ConnectionMetadata,
  type ViewRef,
  type ViewSelection,
} from '../types.ts';
import { view } from '../view.ts';
import { viewFor } from '../viewFor.ts';

const graphQLSSE = vi.hoisted(() => ({
  createClient: vi.fn(),
  subscribe: vi.fn(),
}));

vi.mock('graphql-sse', () => ({
  createClient: graphQLSSE.createClient,
}));

const jsonResponse = (data: unknown) =>
  new Response(JSON.stringify(data), {
    headers: { 'content-type': 'application/json' },
  });

const getRequestBody = (fetch: ReturnType<typeof vi.fn>) => {
  const init = fetch.mock.calls[0]?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body ?? '{}')) as { query: string };
};

test('normalizes frozen responses without sharing mutable records or scalar arrays', async () => {
  const friend = Object.freeze({ __typename: 'User', id: 'User:2', name: 'Lin' });
  const tags = Object.freeze(['one']);
  const record = Object.freeze({ __typename: 'User', friend, id: 'User:1', label: 'Ada', tags });
  const transport = createGraphQLTransport({
    decodeNodeId: (_, id) => String(id).split(':')[1],
    fetch: async () =>
      Object.assign(new Response(), {
        json: async () => ({ data: { f1: record } }),
      }),
    live: false,
    roots: { viewer: { type: 'User' } },
    types: [{ fields: { friend: { type: 'User' } }, type: 'User' }],
    url: '/graphql',
  });
  const result = (await transport.fetchQuery!(
    'viewer',
    new Set(['id', 'label:name', 'tags', 'friend.id', 'friend.name']),
  )) as {
    friend: { id: string; name: string };
    id: string;
    'label:name': string;
    tags: Array<string>;
  };
  expect(result).toMatchObject({
    friend: { id: '2', name: 'Lin' },
    id: '1',
    'label:name': 'Ada',
    tags: ['one'],
  });
  result.friend.name = 'Changed';
  result.tags.push('two');
  expect(friend.name).toBe('Lin');
  expect(tags).toEqual(['one']);
  expect(record.label).toBe('Ada');
});

test('preserves JSON scalar fields containing connection-shaped data', async () => {
  const layout = {
    edges: [{ cursor: '1', node: { __typename: 'Note', id: 'Note-1' } }],
    pageInfo: { hasNextPage: false },
    viewport: { zoom: 2 },
  };
  const schema = buildSchema(
    'scalar JSON\n type Query { note: Note } type Note { id: ID!, layout: JSON! }',
  );
  const types = [{ fields: { layout: 'scalar' }, type: 'Note' }] as const;
  const transport = createGraphQLTransport({
    fetch: async (_url, init) =>
      jsonResponse(
        await graphql({
          rootValue: { note: { id: 'Note-1', layout } },
          schema,
          source: JSON.parse(String(init?.body)).query,
        }),
      ),
    live: false,
    roots: { note: { type: 'Note' } },
    types,
    url: '/graphql',
  });
  const client = createClient({
    roots: { note: clientRoot('Note') },
    transport,
    types,
  });
  const NoteView = view<{ __typename: 'Note'; id: string; layout: typeof layout | string }>()({
    layout: true,
  });
  const { note } = await client.request({ note: { view: NoteView } });
  expect((await client.readView(NoteView, note)).data).toMatchObject({ layout });
  await expect(transport.fetchQuery!('note', new Set(['layout']))).resolves.toMatchObject({
    layout,
  });
});

beforeEach(() => {
  graphQLSSE.createClient.mockReset();
  graphQLSSE.subscribe.mockReset();
  graphQLSSE.createClient.mockReturnValue({ dispose: vi.fn(), subscribe: graphQLSSE.subscribe });
  graphQLSSE.subscribe.mockReturnValue(vi.fn());
});

test('fetches and caches scalar query roots without entity identities', async () => {
  const fetch = vi.fn(async () => jsonResponse({ data: { f1: false, f2: '', f3: 0 } }));
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: {
      origin: { field: 'origin', type: 'Boolean' },
      replay: { field: 'fetchReplay', type: 'String' },
      stars: { field: 'stars', type: 'Int' },
    },
    types: [],
    url: '/graphql',
  });
  const roots = {
    origin: clientValueRoot<boolean>(),
    replay: clientValueRoot<string>(),
    stars: clientValueRoot<number>(),
  };
  const client = createClient({ roots, transport, types: [] });
  const request = {
    origin: { value: true },
    replay: { value: true },
    stars: { value: true },
  } as const;

  await expect(client.request(request)).resolves.toEqual({ origin: false, replay: '', stars: 0 });
  await expect(client.request(request)).resolves.toEqual({ origin: false, replay: '', stars: 0 });
  expect(fetch).toHaveBeenCalledTimes(1);
  const restored = createClient({ roots, transport, types: [] });
  restored.hydrate(client.dehydrate());
  await expect(restored.request(request)).resolves.toEqual({ origin: false, replay: '', stars: 0 });
  expect(fetch).toHaveBeenCalledTimes(1);
  const query = getRequestBody(fetch).query;
  expect(query).toContain('origin');
  expect(query).not.toContain('origin {');
  expect(query).not.toContain('stars {');
  expect(query).not.toContain('fetchReplay {');
});

test('fetches custom scalar roots declared in the GraphQL schema', async () => {
  const schema = buildSchema('scalar Date\n type Query { today: Date! }');
  const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    return jsonResponse(
      await graphql({ rootValue: { today: '2026-11-05' }, schema, source: query }),
    );
  });
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: { today: graphqlValueRoot<string>({ type: 'Date' }) },
    schema: createGraphQLArgumentSchema(schema),
    types: [],
    url: '/graphql',
  });
  const client = createClient({
    roots: { today: clientValueRoot<string>() },
    transport,
    types: [],
  });

  await expect(client.request({ today: { value: true } })).resolves.toEqual({
    today: '2026-11-05',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('delivers durable mutations on the GraphQL route with a stable operation and identity', async () => {
  const schema = buildSchema(`
    directive @fateDurable on MUTATION
    type Query { ok: Boolean }
    type Mutation { change(value: String!): String! }
  `);
  const requests: Array<{
    extensions?: { fateMutation: { id: string; replayOnly?: true; scope: string } };
    query: string;
    variables: Record<string, unknown>;
  }> = [];
  const change = vi.fn(({ value }: { value: string }) => value);
  const transport = createGraphQLTransport<{
    change: { input: { value: string }; output: string };
  }>({
    durableMutations: ['change'],
    fetch: async (url, init) => {
      expect(url).toBe('/graphql');
      const body = JSON.parse(String(init?.body));
      requests.push(body);
      return jsonResponse(
        await graphql({
          rootValue: { change },
          schema,
          source: body.query,
          variableValues: body.variables,
        }),
      );
    },
    live: false,
    mutations: { change: { entity: '__value__', field: 'change', inputArg: false } },
    schema: createGraphQLArgumentSchema(schema),
    types: [],
    url: '/graphql',
  });
  const identity = { id: 'receipt', scope: 'user' };
  const input = { value: 'saved' };
  await expect(
    Promise.all([
      transport.mutateDurably!('change', input, new Set(), identity),
      transport.mutate!('change', { value: 'immediate' }, new Set()),
    ]),
  ).resolves.toEqual(['saved', 'immediate']);
  await expect(
    transport.mutateDurably!('change', input, new Set(), { ...identity, replayOnly: true }),
  ).resolves.toBe('saved');
  expect(requests).toHaveLength(3);
  expect(requests[0].query).toContain('@fateDurable');
  expect(requests[0].extensions).toEqual({ fateMutation: identity });
  expect(requests[1].extensions).toBeUndefined();
  expect(requests[2]).toEqual({
    ...requests[0],
    extensions: { fateMutation: { ...identity, replayOnly: true } },
  });
});

test('returns scalar mutation results without requiring an entity record', async () => {
  const fetch = vi.fn(async () => jsonResponse({ data: { f1: false } }));
  const transport = createGraphQLTransport<{ endGame: { input: { id: string }; output: boolean } }>(
    {
      fetch,
      live: false,
      mutations: { endGame: { entity: '__value__', field: 'endGame', inputArg: false } },
      types: [],
      url: '/graphql',
    },
  );
  const mutations = { endGame: valueMutation<{ id: string }, boolean>() };
  const roots = {};
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport,
    types: [],
  });

  await expect(client.mutations.endGame({ input: { id: 'Game-1' } })).resolves.toEqual({
    error: undefined,
    result: false,
  });
  expect(getRequestBody(fetch).query).toContain('endGame(id: "Game-1")');
  expect(getRequestBody(fetch).query).not.toContain('endGame(id: "Game-1") {');
});

test('selects embedded objects without requesting entity identity fields', async () => {
  const schema = buildSchema(
    `type Query { viewer: User } type User { id: ID! character: CharacterImage } type CharacterImage { color: String! url: String! }`,
  );
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: {
          __typename: 'User',
          character: { color: 'blue', url: '/character.png' },
          id: 'User-1',
        },
      },
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: { viewer: { type: 'User' } },
    types: [
      { fields: { character: { embedded: 'CharacterImage' } }, type: 'User' },
      { type: 'CharacterImage' },
    ],
    url: '/graphql',
  });

  await expect(
    transport.fetchQuery?.('viewer', new Set(['character.color', 'character.url'])),
  ).resolves.toMatchObject({
    character: { color: 'blue', url: '/character.png' },
  });
  const query = getRequestBody(fetch).query;
  expect(validate(schema, parse(query))).toEqual([]);
  expect(query).toContain('character { color url }');
});

test('fetches and caches ID-less object query roots with nested selections', async () => {
  const schema = buildSchema(
    `type Query { prices(locale: String!): Price } type Price { amount: Int! currency: String! details: PriceDetails } type PriceDetails { label: String! }`,
  );
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: {
          amount: 42,
          currency: 'USD',
          details: { label: 'Standard' },
        },
      },
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: { prices: { embedded: true, type: 'Price' } },
    schema: createGraphQLArgumentSchema(schema),
    types: [
      { fields: { details: { embedded: 'PriceDetails' } }, type: 'Price' },
      { type: 'PriceDetails' },
    ],
    url: '/graphql',
  });
  const roots = {
    prices: clientValueRoot<
      GraphQLSelectedResult<{
        __typename: 'Price';
        amount: number;
        currency: string;
        details: { __typename: 'PriceDetails'; label: string };
      }>,
      { locale: string }
    >(),
  };
  const create = () =>
    createClient<[typeof roots, Record<never, never>]>({
      roots,
      transport,
      types: [],
    }).registerClientSchema(clientSchema({}));
  const client = create();
  const request = {
    prices: {
      args: { locale: 'en' },
      value: { amount: true, currency: true, details: { label: true } },
    },
  } as const;

  const result = await client.request(request);
  expectTypeOf(result.prices.details.label).toEqualTypeOf<string>();
  expect(result).toEqual({
    prices: {
      amount: 42,
      currency: 'USD',
      details: { label: 'Standard' },
    },
  });
  await client.request(request);
  expect(fetch).toHaveBeenCalledTimes(1);
  const query = getRequestBody(fetch).query;
  expect(validate(schema, parse(query))).toEqual([]);
  expect(query).toContain('details { label }');
  const restored = create();
  restored.hydrate(client.dehydrate());
  await expect(restored.request(request)).resolves.toEqual({
    prices: {
      amount: 42,
      currency: 'USD',
      details: { label: 'Standard' },
    },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('returns selected ID-less object mutation payloads', async () => {
  const schema = buildSchema(
    `type Query { origin: Boolean! } type Mutation { checkout(id: ID!): Checkout } type Checkout { approved: Boolean! receipt: Receipt } type Receipt { code: String! }`,
  );
  const fetch = vi.fn(async () =>
    jsonResponse({ data: { f1: { approved: true, receipt: { code: 'ok' } } } }),
  );
  const transport = createGraphQLTransport<{
    checkout: { input: { id: string }; output: { approved: boolean; receipt: { code: string } } };
  }>({
    fetch,
    live: false,
    mutations: {
      checkout: { entity: '__value__', field: 'checkout', inputArg: false, type: 'Checkout' },
    },
    schema: createGraphQLArgumentSchema(schema),
    types: [
      { fields: { receipt: { embedded: 'Receipt' } }, type: 'Checkout' },
      { type: 'Receipt' },
    ],
    url: '/graphql',
  });
  const roots = {};
  const mutations = {
    checkout: valueMutation<{ id: string }, { approved: boolean; receipt: { code: string } }>(),
  };
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport,
    types: [],
  });

  await expect(
    client.mutations.checkout({
      input: { id: '1' },
      select: { approved: true, receipt: { code: true } },
    }),
  ).resolves.toEqual({ error: undefined, result: { approved: true, receipt: { code: 'ok' } } });
  const query = getRequestBody(fetch).query;
  expect(validate(schema, parse(query))).toEqual([]);
  expect(query).toContain('receipt { code }');
});

test('selects ordinary entity arrays without a Relay connection wrapper', async () => {
  const schema = buildSchema(
    `type Query { game: Game } type Game { id: ID! messages: [Message!]! } type Message { id: ID! text: String! }`,
  );
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: {
          __typename: 'Game',
          id: 'Game-1',
          messages: [
            { __typename: 'Message', id: 'Message-2', text: 'Hello' },
            { __typename: 'Message', id: 'Message-1', text: 'World' },
          ],
        },
      },
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: { game: { type: 'Game' } },
    types: [
      { fields: { messages: { array: true, listOf: 'Message' } }, type: 'Game' },
      { type: 'Message' },
    ],
    url: '/graphql',
  });

  await expect(
    transport.fetchQuery?.('game', new Set(['messages.id', 'messages.text'])),
  ).resolves.toMatchObject({
    messages: [
      { id: '2', text: 'Hello' },
      { id: '1', text: 'World' },
    ],
  });
  const query = getRequestBody(fetch).query;
  expect(validate(schema, parse(query))).toEqual([]);
  expect(query).toContain('messages { __typename id text }');
  expect(query).not.toContain('messages { edges');
});

test('normalizes interface relations and arrays under their concrete GraphQL type', async () => {
  const schema = buildSchema(`
    interface Node { id: ID!, name: String! }
    type User implements Node { id: ID!, name: String!, friend: Node, friends: [Node!]! }
    type Query { node: Node, viewer: User }
  `);
  const metadata = createGraphQLArgumentSchema(schema);
  const types = graphQLOutputRelations(metadata);
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body));
    return jsonResponse(
      await graphql({
        rootValue: {
          node: () => ({ __typename: 'User', id: '2', name: 'Bob' }),
          viewer: () => ({
            friend: { __typename: 'User', id: '2', name: 'Bob' },
            friends: [{ __typename: 'User', id: '2', name: 'Bob' }],
            id: '1',
            name: 'Alice',
          }),
        },
        schema,
        source: query,
        variableValues: variables,
      }),
    );
  });
  const client = createClient({
    roots: { node: clientRoot('Node'), viewer: clientRoot('User') },
    transport: createGraphQLTransport({
      fetch,
      live: false,
      roots: { node: { type: 'Node' }, viewer: { type: 'User' } },
      schema: metadata,
      types,
      url: '/graphql',
    }),
    types,
  });
  const UserView = view<{
    __typename: 'User';
    friend: { __typename: 'User'; id: string; name: string };
    friends: Array<{ __typename: 'User'; id: string; name: string }>;
    id: string;
    name: string;
  }>()({ friend: { id: true, name: true }, friends: { id: true, name: true }, id: true });
  await client.request({ viewer: { view: UserView } });
  const result = await client.readView(UserView, client.ref('User', '1', UserView));
  expect(result.data).toMatchObject({ friend: { name: 'Bob' }, friends: [{ name: 'Bob' }] });
  expect(client.store.read('User:2')).toMatchObject({ name: 'Bob' });
  expect(client.store.read('Node:2')).toBeUndefined();
  expect(validate(schema, parse(getRequestBody(fetch).query))).toEqual([]);
  const FriendView = view<{
    __typename: 'User';
    friend: { __typename: 'User'; id: string; name: string } | null;
    id: string;
  }>()({ friend: { name: true } });
  const NodeView = view<{ __typename: 'User'; id: string; name: string }>()({
    ...viewFor('User', FriendView),
    name: true,
  });
  await client.request({ node: { view: NodeView } });
  const nodeQuery = JSON.parse(String(fetch.mock.lastCall?.[1]?.body)).query;
  expect(validate(schema, parse(nodeQuery))).toEqual([]);
  expect(nodeQuery).toContain('... on User');
  expect(client.store.read('Node:2')).toBeUndefined();
});

test('reads connections without node identity as embedded GraphQL fields', async () => {
  const schema = buildSchema(`
    type Query { post: Post! }
    type Post { id: ID!, title: String!, changes(first: Int): ChangeConnection! }
    type ChangeConnection { edges: [ChangeEdge!]!, pageInfo: PageInfo! }
    type ChangeEdge { cursor: String!, node: Change! }
    type Change { field: String! }
    type PageInfo { hasNextPage: Boolean! }
  `);
  const metadata = createGraphQLArgumentSchema(schema);
  const types = graphQLOutputRelations(metadata).filter(({ type }) =>
    isGraphQLEntity(metadata, type),
  );
  const changes = { edges: [{ node: { field: 'title' } }] };
  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: createGraphQLTransport({
      fetch: async (_url, init) => {
        const { query, variables } = JSON.parse(String(init?.body));
        return jsonResponse(
          await graphql({
            rootValue: { post: { changes, id: 'Post-1', title: 'Hello' } },
            schema,
            source: query,
            variableValues: variables,
          }),
        );
      },
      live: false,
      roots: { post: { type: 'Post' } },
      schema: metadata,
      types,
      url: '/graphql',
    }),
    types,
  });
  const postView = view<{ __typename: 'Post'; changes: typeof changes; title: string }>();
  const Title = postView({ title: true });
  const History = postView({ changes: { args: { first: 1 }, edges: { node: { field: true } } } });
  const { post } = await client.request({ post: { view: Title } });
  expect((await client.readView(Title, post)).data.title).toBe('Hello');
  const { post: updated } = await client.request({ post: { view: History } });
  expect((await client.readView(History, updated)).data.changes).toEqual(changes);
});

test('requests mixed GraphQL connection results with masked concrete views', async () => {
  const schema = buildSchema(`
    type User { id: ID!, name: String!, label(prefix: String!): String! }
    type Post { id: ID!, title: String!, label(prefix: String!): String! }
    type Tag { id: ID! }
    union Result = User | Post | Tag
    type ResultEdge { cursor: String!, node: Result! }
    type PageInfo { endCursor: String, hasNextPage: Boolean!, hasPreviousPage: Boolean!, startCursor: String }
    type ResultConnection { edges: [ResultEdge!]!, pageInfo: PageInfo! }
    type Feed { id: ID!, results: [Result!]! }
    type Query { feed: Feed!, search: ResultConnection! }
  `);
  const metadata = createGraphQLArgumentSchema(schema);
  const types = graphQLOutputRelations(metadata);
  const entries = [
    {
      __typename: 'User',
      id: '1',
      label: ({ prefix }: { prefix: string }) => prefix + 'Ada',
      name: 'Ada',
    },
    {
      __typename: 'Post',
      id: '1',
      label: ({ prefix }: { prefix: string }) => prefix + 'Hello',
      title: 'Hello',
    },
    { __typename: 'Tag', id: '1' },
  ];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body));
    return jsonResponse(
      await graphql({
        rootValue: {
          feed: { id: '1', results: entries },
          search: {
            edges: entries.map((node, index) => ({ cursor: String(index), node })),
            pageInfo: { hasNextPage: false, hasPreviousPage: false },
          },
        },
        schema,
        source: query,
        variableValues: variables,
      }),
    );
  });
  type User = { __typename: 'User'; id: string; label: string; name: string };
  type Post = { __typename: 'Post'; id: string; label: string; title: string };
  type Tag = { __typename: 'Tag'; id: string };
  type Result = User | Post | Tag;
  type Feed = { __typename: 'Feed'; id: string; results: Array<Result> };
  const roots = {
    feed: clientRoot<Feed, 'Feed'>('Feed'),
    search: clientRoot<{ items: Array<{ node: Result }> }, 'Result'>('Result'),
  };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: createGraphQLTransport({
      fetch,
      live: false,
      roots: { feed: { type: 'Feed' }, search: { type: 'Result' } },
      schema: metadata,
      types,
      url: '/graphql',
    }),
    types,
  });
  const UserView = view<User>()({
    label: { args: { prefix: '@' } },
    name: true,
  });
  const PostView = view<Post>()({
    label: { args: { prefix: '#' } },
    title: true,
  });
  const ResultView = view<Result>()({
    ...viewFor('User', UserView),
    ...viewFor('Post', PostView),
  });
  const FeedView = view<Feed>()({ results: ResultView });
  const request = {
    feed: { view: FeedView },
    search: { list: ResultView },
  };
  const { feed, search } = await client.request(request);
  expect(search.map(({ __typename, id }) => [__typename, id])).toEqual([
    ['User', '1'],
    ['Post', '1'],
    ['Tag', '1'],
  ]);

  const readResults = async (results: Array<ViewRef<Result['__typename']>>) =>
    Promise.all(
      results.map(async (result) => {
        switch (result.__typename) {
          case 'User':
            expectTypeOf(result).toEqualTypeOf<ViewRef<'User'>>();
            return (await client.readView(UserView, result)).data;
          case 'Post':
            expectTypeOf(result).toEqualTypeOf<ViewRef<'Post'>>();
            return (await client.readView(PostView, result)).data;
          case 'Tag':
            return result;
        }
      }),
    );

  const expected = [
    { __typename: 'User', label: '@Ada', name: 'Ada' },
    { __typename: 'Post', label: '#Hello', title: 'Hello' },
    { __typename: 'Tag', id: '1' },
  ];
  expectTypeOf(search).toEqualTypeOf<Array<ViewRef<'User'> | ViewRef<'Post'> | ViewRef<'Tag'>>>();
  expect(await readResults(search)).toMatchObject(expected);

  const nested = (
    await client.readView<Feed, ViewSelection<typeof FeedView>, typeof FeedView>(FeedView, feed)
  ).data;
  // A nested result carries the composed view and masks the concrete fields.
  const nodes = await Promise.all(
    nested.results.map(
      async (result) =>
        (
          await client.readView<Result, ViewSelection<typeof ResultView>, typeof ResultView>(
            ResultView,
            result,
          )
        ).data,
    ),
  );
  expect(await readResults(nodes)).toMatchObject(expected);
  const query = getRequestBody(fetch).query;
  expect(validate(schema, parse(query))).toEqual([]);
  expect(query).toContain('... on User');
  expect(query).toContain('... on Post');
  expect(query).toContain('... on Tag { id }');
  expect(client.store.hasCoverage('Post:1', 'name')).toBe(false);
  expect(client.store.hasCoverage('User:1', 'title')).toBe(false);
  const fetchCount = fetch.mock.calls.length;
  await client.request(request);
  expect(fetch).toHaveBeenCalledTimes(fetchCount);
  expect(fetchCount).toBe(1);
});

test('selects arrays of embedded objects without identity or connection fields', async () => {
  const schema = buildSchema(
    `type Query { rogueState: RogueState } type RogueState { ownedRelics: [Relic!]! } type Relic { name: String! bonus: Bonus } type Bonus { power: Int! }`,
  );
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: {
          ownedRelics: [
            { bonus: { power: 3 }, name: 'Ember' },
            { bonus: null, name: 'Ash' },
          ],
        },
      },
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: { rogueState: { embedded: true, type: 'RogueState' } },
    schema: createGraphQLArgumentSchema(schema),
    types: [],
    url: '/graphql',
  });

  await expect(
    transport.fetchQuery?.('rogueState', new Set(['ownedRelics.name', 'ownedRelics.bonus.power'])),
  ).resolves.toEqual({
    ownedRelics: [
      { bonus: { power: 3 }, name: 'Ember' },
      { bonus: null, name: 'Ash' },
    ],
  });
  const query = getRequestBody(fetch).query;
  expect(validate(schema, parse(query))).toEqual([]);
  expect(query).toContain('ownedRelics { bonus { power } name }');
  expect(query).not.toContain('ownedRelics { edges');
});

test('preserves nullable root connections through caching and hydration', async () => {
  type Post = { __typename: 'Post'; id: string; title: string };
  const fetch = vi.fn(async () => jsonResponse({ data: { f1: null } }));
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: { posts: { connection: 'relay', type: 'Post' } },
    types: [{ type: 'Post' }],
    url: '/graphql',
  });
  const roots = { posts: clientRoot<{ items: Array<{ node: Post }> } | null, 'Post'>('Post') };
  const client = createClient({ roots, transport, types: [{ type: 'Post' }] });
  const postView = view<Post>()({ id: true, title: true });
  const request = { posts: { list: { items: { node: postView } } } } as const;

  await expect(client.request(request)).resolves.toEqual({ posts: null });
  await expect(client.request(request)).resolves.toEqual({ posts: null });
  expect(fetch).toHaveBeenCalledTimes(1);
  const restored = createClient({ roots, transport, types: [{ type: 'Post' }] });
  restored.hydrate(client.dehydrate());
  await expect(restored.request(request)).resolves.toEqual({ posts: null });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('treats null Relay edges as an empty window with page information', async () => {
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: {
          edges: null,
          pageInfo: {
            endCursor: null,
            hasNextPage: false,
            hasPreviousPage: true,
            startCursor: 'before',
          },
        },
      },
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: { posts: { connection: 'relay', type: 'Post' } },
    types: [{ type: 'Post' }],
    url: '/graphql',
  });

  await expect(transport.fetchList?.('posts', new Set(['id']))).resolves.toEqual({
    items: [],
    pagination: {
      hasNext: false,
      hasPrevious: true,
      nextCursor: undefined,
      previousCursor: 'before',
    },
  });
});

test('skips nullable Relay edge nodes while preserving valid cursors and pagination', async () => {
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: {
          edges: [
            { cursor: 'missing', node: null },
            { cursor: 'valid', node: { __typename: 'Post', id: 'Post-1', title: 'Hello' } },
          ],
          pageInfo: {
            endCursor: 'valid',
            hasNextPage: false,
            hasPreviousPage: false,
            startCursor: 'missing',
          },
        },
      },
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: { posts: { connection: 'relay', type: 'Post' } },
    types: [{ type: 'Post' }],
    url: '/graphql',
  });

  await expect(transport.fetchList?.('posts', new Set(['id', 'title']))).resolves.toEqual({
    items: [{ cursor: 'valid', node: { __typename: 'Post', id: '1', title: 'Hello' } }],
    pagination: {
      hasNext: false,
      hasPrevious: false,
      nextCursor: 'valid',
      previousCursor: 'missing',
    },
  });
});

test('fetches nodes through the Relay nodes field and decodes global ids', async () => {
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: [
          {
            __typename: 'Post',
            author: { __typename: 'User', id: 'User-u1', name: 'Ada' },
            id: 'Post-p1',
            title: 'One',
          },
        ],
      },
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    types: [
      {
        fields: {
          author: { type: 'User' },
        },
        type: 'Post',
      },
      { type: 'User' },
    ],
    url: '/graphql',
  });

  await expect(
    transport.fetchById('Post', ['p1'], new Set(['id', 'title', 'author.id', 'author.name'])),
  ).resolves.toEqual([
    {
      __typename: 'Post',
      author: { __typename: 'User', id: 'u1', name: 'Ada' },
      id: 'p1',
      title: 'One',
    },
  ]);

  expect(fetch).toHaveBeenCalledTimes(1);
  const body = getRequestBody(fetch);
  expect(body.query).toContain('nodes(ids: ["Post-p1"])');
  expect(body.query).toContain('... on Post');
  expect(body.query).toContain('author { __typename id name }');
});

test('maps Relay connections to fate list payloads', async () => {
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: {
          edges: [
            {
              cursor: 'cursor-1',
              node: { __typename: 'Post', id: 'Post-p1', title: 'One' },
            },
          ],
          pageInfo: {
            endCursor: 'cursor-1',
            hasNextPage: true,
            hasPreviousPage: false,
            startCursor: 'cursor-1',
          },
        },
      },
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    roots: {
      posts: { type: 'Post' },
    },
    types: [{ type: 'Post' }],
    url: '/graphql',
  });

  await expect(
    transport.fetchList?.('posts', new Set(['id', 'title']), { first: 1 }),
  ).resolves.toEqual({
    items: [
      {
        cursor: 'cursor-1',
        node: { __typename: 'Post', id: 'p1', title: 'One' },
      },
    ],
    pagination: {
      hasNext: true,
      hasPrevious: false,
      nextCursor: 'cursor-1',
      previousCursor: 'cursor-1',
    },
  });

  const body = getRequestBody(fetch);
  expect(body.query).toContain('posts(first: 1)');
  expect(body.query).toContain('edges { cursor node');
  expect(body.query).toContain('pageInfo { endCursor hasNextPage hasPreviousPage startCursor }');
});

test('keeps nested selection args off root GraphQL fields', async () => {
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: {
          edges: [],
          pageInfo: {
            hasNextPage: false,
            hasPreviousPage: false,
          },
        },
      },
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    roots: {
      posts: { type: 'Post' },
    },
    types: [
      {
        fields: {
          comments: { listOf: 'Comment' },
        },
        type: 'Post',
      },
      { type: 'Comment' },
    ],
    url: '/graphql',
  });

  await transport.fetchList?.(
    'posts',
    new Set(['id', 'comments.id']),
    {
      first: 10,
    },
    { selectionArgs: { comments: { first: 3 } } },
  );

  const body = getRequestBody(fetch);
  expect(body.query).toContain('posts(first: 10)');
  expect(body.query).not.toContain('posts(first: 10, comments:');
  expect(body.query).toContain('comments(first: 3)');
});

test('omits empty GraphQL argument lists after filtering undefined values', async () => {
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: {
          edges: [],
          pageInfo: {
            hasNextPage: false,
            hasPreviousPage: false,
          },
        },
      },
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    roots: {
      posts: { type: 'Post' },
    },
    types: [
      {
        fields: {
          comments: { listOf: 'Comment' },
        },
        type: 'Post',
      },
      { type: 'Comment' },
    ],
    url: '/graphql',
  });

  await transport.fetchList?.(
    'posts',
    new Set(['id', 'comments.id']),
    {
      first: undefined,
    },
    { selectionArgs: { comments: { first: undefined } } },
  );

  const body = getRequestBody(fetch);
  expect(body.query).toContain('posts {');
  expect(body.query).toContain('comments {');
  expect(body.query).not.toContain('posts()');
  expect(body.query).not.toContain('comments()');
});

test('rejects only operations matching aliased GraphQL errors', async () => {
  const fetch = vi.fn(async () =>
    jsonResponse({
      data: {
        f1: { __typename: 'User', id: 'User-u1', name: 'Ada' },
        f2: null,
      },
      errors: [{ message: 'Viewer failed', path: ['f2'] }],
    }),
  );
  const transport = createGraphQLTransport({
    fetch,
    roots: {
      brokenViewer: { field: 'viewer', type: 'User' },
      viewer: { type: 'User' },
    },
    types: [{ type: 'User' }],
    url: '/graphql',
  });

  const viewer = transport.fetchQuery!('viewer', new Set(['id', 'name']));
  const brokenViewer = transport.fetchQuery!('brokenViewer', new Set(['id', 'name']));

  await expect(viewer).resolves.toEqual({ __typename: 'User', id: 'u1', name: 'Ada' });
  await expect(brokenViewer).rejects.toThrow('Viewer failed');

  expect(fetch).toHaveBeenCalledTimes(1);
});

test('multiplexes live GraphQL subscriptions over one SSE client', async () => {
  const sinks: Array<{
    next(result: { data?: Record<string, unknown> }): void;
  }> = [];
  const unsubscribeNode = vi.fn();
  const unsubscribeConnection = vi.fn();
  graphQLSSE.subscribe
    .mockImplementationOnce((_request, sink) => {
      sinks.push(sink);
      return unsubscribeNode;
    })
    .mockImplementationOnce((_request, sink) => {
      sinks.push(sink);
      return unsubscribeConnection;
    });

  const transport = createGraphQLTransport({
    types: [{ type: 'Post' }],
    url: 'http://local/graphql',
  });
  const onData = vi.fn();
  const onEvent = vi.fn();
  const selectionArgs = { 'author.label:name': { locale: 'ja' } };
  const unsubscribeNodeResult = transport.subscribeById?.(
    'Post',
    'p1',
    new Set(['id', 'title', 'author.label:name']),
    selectionArgs,
    {
      onData,
    },
  );
  const unsubscribeConnectionResult = transport.subscribeConnection?.(
    'posts',
    'Post',
    undefined,
    new Set(['id', 'title', 'author.label:name']),
    selectionArgs,
    {
      onEvent,
    },
  );

  await vi.waitFor(() => expect(graphQLSSE.subscribe).toHaveBeenCalledTimes(2));

  expect(graphQLSSE.createClient).toHaveBeenCalledTimes(1);
  expect(graphQLSSE.createClient).toHaveBeenCalledWith(
    expect.objectContaining({
      credentials: 'include',
      lazy: true,
      singleConnection: true,
      url: 'http://local/graphql/stream',
    }),
  );
  expect(graphQLSSE.subscribe.mock.calls[0]?.[0].query).toContain('subscription FateLiveNode');
  expect(graphQLSSE.subscribe.mock.calls[1]?.[0].query).toContain(
    'subscription FateLiveConnection',
  );

  for (const [operation] of graphQLSSE.subscribe.mock.calls) {
    expect(operation.variables).toEqual({ selectionArgs: { 'author.name': { locale: 'ja' } } });
    expect(() => parse(operation.query)).not.toThrow();
  }
  sinks[0]?.next({
    data: {
      fateLiveNode: {
        data: { __typename: 'Post', id: 'Post-p1', title: 'Updated' },
        select: ['title'],
      },
    },
  });

  expect(onData).toHaveBeenCalledWith({ __typename: 'Post', id: 'p1', title: 'Updated' }, [
    'title',
  ]);

  sinks[1]?.next({
    data: {
      fateLiveConnection: {
        cursor: 'cursor-2',
        node: { __typename: 'Post', id: 'Post-p2', title: 'Second' },
        nodeType: 'Post',
        type: 'appendEdge',
      },
    },
  });

  expect(onEvent).toHaveBeenCalledWith({
    edge: {
      cursor: 'cursor-2',
      node: { __typename: 'Post', id: 'p2', title: 'Second' },
    },
    nodeType: 'Post',
    targetCursor: undefined,
    type: 'appendEdge',
  });

  unsubscribeNodeResult?.();
  unsubscribeConnectionResult?.();
  expect(unsubscribeNode).toHaveBeenCalledTimes(1);
  expect(unsubscribeConnection).toHaveBeenCalledTimes(1);
});

test('subscribes to mixed GraphQL lists and refreshes their scoped selection on membership changes', async () => {
  const schema = buildSchema(`
    type Query { search(query: String!): SearchConnection }
    union SearchResult = Post | User
    type Post { id: ID!, title: String! }
    type User { id: ID!, name: String! }
    type SearchConnection { edges: [SearchEdge!]!, pageInfo: PageInfo! }
    type SearchEdge { cursor: String!, node: SearchResult! }
    type PageInfo {
      endCursor: String
      startCursor: String
      hasNextPage: Boolean!
      hasPreviousPage: Boolean!
    }
  `);
  const metadata = createGraphQLArgumentSchema(schema);
  let node: { __typename: string; id: string; name?: string; title?: string } | null = {
    __typename: 'Post',
    id: 'Post-p1',
    title: 'Original',
  };
  const scopedSearch = vi.fn(
    (_args: { query: string }) =>
      node && {
        edges: [{ cursor: node.id, node }],
        pageInfo: { hasNextPage: false, hasPreviousPage: false },
      },
  );
  const fetch = vi.fn(async (_url, init) => {
    const { query, variables } = JSON.parse(String(init?.body));
    return jsonResponse(
      await graphql({
        rootValue: { search: scopedSearch },
        schema,
        source: query,
        variableValues: variables,
      }),
    );
  });
  type Post = { __typename: 'Post'; title: string };
  type User = { __typename: 'User'; name: string };
  const roots = {
    search: clientRoot<{ items: Array<{ node: Post | User }> } | null, 'SearchResult'>(
      'SearchResult',
    ),
  };
  const transport = createGraphQLTransport({
    fetch,
    roots: { search: { type: 'SearchResult' } },
    schema: metadata,
    types: [],
    url: 'http://local/graphql',
  });
  const onLiveError = vi.fn();
  const client = createClient<[typeof roots, Record<never, never>]>({
    onLiveError,
    roots,
    transport,
    types: graphQLOutputRelations(metadata),
  });
  const PostView = view<Post>()({ title: true });
  const UserView = view<User>()({ name: true });
  const SearchView = view<Post | User>()({
    ...viewFor('Post', PostView),
    ...viewFor('User', UserView),
  });
  const request = { search: { args: { query: 'visible' }, list: SearchView } };
  const { search } = await client.request(request);
  expect(search).toMatchObject([{ __typename: 'Post', id: 'p1' }]);
  const connection = (
    search! as NonNullable<typeof search> & { [ConnectionTag]: ConnectionMetadata }
  )[ConnectionTag];

  const observed = client.observeRequestResult(request);
  const onChange = vi.fn(() => observed.getSnapshot().search);
  const unsubscribe = observed.subscribe(onChange);
  const dispose = client.subscribeLiveListView(SearchView, connection);
  try {
    await vi.waitFor(() => expect(graphQLSSE.subscribe).toHaveBeenCalledTimes(1));
    const [operation, sink] = graphQLSSE.subscribe.mock.calls[0]!;
    expect(operation.query).toContain('procedure: "search"');
    expect(operation.query).toContain('args: { query: "visible" }');
    expect(operation.query).toContain('select: []');

    node = { __typename: 'User', id: 'User-u1', name: 'Updated' };
    sink.next({
      data: {
        fateLiveConnection: {
          cursor: 'outside',
          node: { __typename: 'Post', id: 'Post-outside', title: 'Outside the scope' },
          nodeType: 'Post',
          type: 'appendEdge',
        },
      },
    });

    await vi.waitFor(() =>
      expect(client.getRequestResult(request).search).toMatchObject([
        { __typename: 'User', id: 'u1' },
      ]),
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(scopedSearch.mock.calls.map(([args]) => args.query)).toEqual(['visible', 'visible']);
    const [result] = client.getRequestResult(request).search!;
    if (result.__typename !== 'User') {
      throw new Error('Expected a user after refreshing the list');
    }
    expect((await client.readView(UserView, result)).data).toMatchObject({ name: 'Updated' });
    expect(client.store.read('Post:outside')).toBeUndefined();

    node = null;
    sink.next({ data: { fateLiveConnection: { type: 'invalidate' } } });
    await vi.waitFor(() => expect(onChange).toHaveLastReturnedWith(null));
    expect(client.store.getListState(connection.key)).toBeUndefined();

    node = { __typename: 'Post', id: 'Post-p2', title: 'Restored' };
    sink.next({ data: { fateLiveConnection: { type: 'invalidate' } } });
    await vi.waitFor(() =>
      expect(onChange).toHaveLastReturnedWith([expect.objectContaining({ id: 'p2' })]),
    );
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(onLiveError).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
    dispose();
  }
});

test('executes enum arguments as schema-typed variables', async () => {
  const schema = buildSchema(`
    enum Biome { Grassland Desert }
    type Map { id: ID!, name: String! }
    type Query { map(biome: Biome!): Map! }
  `);
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    return jsonResponse(
      await graphql({
        rootValue: { map: ({ biome }: { biome: string }) => ({ id: 'Map-1', name: biome }) },
        schema,
        source: body.query,
        variableValues: body.variables,
      }),
    );
  });
  const transport = createGraphQLTransport({
    fetch,
    roots: { map: { type: 'Map' } },
    schema: createGraphQLArgumentSchema(schema),
    types: [{ type: 'Map' }],
    url: '/graphql',
  });

  await expect(
    transport.fetchQuery?.('map', new Set(['name']), { biome: 'Grassland' }),
  ).resolves.toMatchObject({ id: '1', name: 'Grassland' });
  const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
  expect(body.query).toMatch(/\$\w+: Biome!/);
  expect(body.query).not.toContain('Grassland');
  expect(Object.values(body.variables)).toEqual(['Grassland']);
});

const argumentSDL = `
  enum Biome { Grassland Desert }
  input Filter { biome: Biome!, biomes: [Biome!], limit: Int! = 4, next: Filter }
  type Map implements Node { id: ID!, name: String!, related(biome: Biome!): Map!, state(biome: Biome!): String! }
  interface Node { id: ID! }
  type Edge { cursor: String!, node: Map! }
  type PageInfo { endCursor: String, startCursor: String, hasNextPage: Boolean!, hasPreviousPage: Boolean! }
  type Connection { edges: [Edge!]!, pageInfo: PageInfo! }
  type Query { maps(filter: Filter!, first: Int = 2): Connection!, map(biome: Biome!): Map!, nodes(ids: [ID!]!): [Node]! }
  type Mutation { update(input: Filter!): Map!, edit(biome: Biome!): Map! }
`;

const pageInfo = { hasNextPage: false, hasPreviousPage: false };

const resolveMap = ({ biome }: { biome: string }) => ({
  id: 'Map-1',
  name: biome,
  related: ({ biome }: { biome: string }) => resolveMap({ biome }),
  state: ({ biome }: { biome: string }) => biome,
});

const createArgumentTransport = () => {
  const schema = buildSchema(argumentSDL);
  const maps = vi.fn(({ filter }: { filter: { biome: string } }) => ({
    edges: [{ cursor: 'one', node: resolveMap(filter) }],
    pageInfo,
  }));
  const update = vi.fn(({ input }: { input: { biome: string } }) => resolveMap(input));
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body));
    return jsonResponse(
      await graphql({
        rootValue: { edit: resolveMap, map: resolveMap, maps, nodes: () => [], update },
        schema,
        source: query,
        variableValues: variables,
      }),
    );
  });
  const transport = createGraphQLTransport<{
    edit: { input: { args?: object; biome: string }; output: unknown };
    update: { input: { args?: object; biome: string }; output: unknown };
  }>({
    fetch,
    mutations: {
      edit: { entity: 'Map', field: 'edit', inputArg: false },
      update: { entity: 'Map', field: 'update' },
    },
    roots: { map: { type: 'Map' }, maps: { type: 'Map' } },
    schema: createGraphQLArgumentSchema(schema),
    types: [{ fields: { related: { type: 'Map' } }, type: 'Map' }],
    url: '/graphql',
  });
  return { fetch, maps, transport, update };
};

test('reuses query and mutation documents across batches with different variables', async () => {
  const { fetch, transport } = createArgumentTransport();
  const read = (biome: string) => transport.fetchQuery!('map', new Set(['name']), { biome });
  const edit = (biome: string) => transport.mutate!('edit', { biome }, new Set(['name']));

  await Promise.all([read('Grassland'), edit('Desert'), read('Desert'), edit('Grassland')]);
  const results = await Promise.all([read('Desert'), read('Grassland')]);
  expect(results).toMatchObject([{ name: 'Desert' }, { name: 'Grassland' }]);
  const queries = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).query);
  expect(queries).toEqual([queries[0], queries[1], queries[1], queries[0]]);
});

test('batches independent variables and preserves input defaults and explicit nulls', async () => {
  const { fetch, maps, transport } = createArgumentTransport();
  const [list, map] = await Promise.all([
    transport.fetchList?.(
      'maps',
      new Set(['name', 'state']),
      {
        filter: {
          biome: 'Grassland',
          biomes: ['Grassland', 'Desert'],
          limit: undefined,
          next: null,
        },
        first: undefined,
      },
      { selectionArgs: { state: { biome: 'Desert' } } },
    ),
    transport.fetchQuery?.('map', new Set(['name']), { biome: 'Desert' }),
  ]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(list?.items[0].node).toMatchObject({ name: 'Grassland', state: 'Desert' });
  expect(map).toMatchObject({ name: 'Desert' });
  expect(maps.mock.calls[0][0]).toMatchObject({
    filter: { biome: 'Grassland', biomes: ['Grassland', 'Desert'], limit: 4, next: null },
    first: 2,
  });
  const { query, variables } = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(query).toContain('Filter!');
  expect(query).not.toContain('Grassland');
  expect(Object.values(variables)).toContainEqual({
    biome: 'Grassland',
    biomes: ['Grassland', 'Desert'],
    next: null,
  });
});

test('keeps query and mutation variables separate from selection arguments', async () => {
  const { fetch, transport, update } = createArgumentTransport();
  const results = await Promise.all([
    transport.fetchQuery?.('map', new Set(['name']), { biome: 'Desert' }),
    transport.mutate?.('update', { biome: 'Grassland' }, new Set(['name', 'state']), {
      state: { biome: 'Desert' },
    }),
    transport.mutate?.('edit', { biome: 'Desert' }, new Set(['name'])),
  ]);
  expect(results).toMatchObject([
    { name: 'Desert' },
    { name: 'Grassland', state: 'Desert' },
    { name: 'Desert' },
  ]);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(update.mock.calls[0][0]).toEqual({ input: { biome: 'Grassland', limit: 4 } });
  const bodies = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(Object.keys(bodies[0].variables)).toHaveLength(1);
  expect(Object.keys(bodies[1].variables)).toHaveLength(2);
  expect(Object.keys(bodies[2].variables)).toHaveLength(1);
});

test('preserves a real mutation argument named args alongside selection arguments', async () => {
  type MapRecord = { __typename: 'Map'; id: string; state: string };
  const schema = buildSchema(`
    enum Biome { Desert Grassland }
    input SetArgs { text: String! }
    type Query { available: Boolean }
    type Map { id: ID!, state(biome: Biome!): String! }
    type Mutation { set(args: SetArgs!): Map! }
  `);
  const set = vi.fn(({ args }: { args: { text: string } }) => ({
    id: 'Map-1',
    state: ({ biome }: { biome: string }) => `${args.text}:${biome}`,
  }));
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body));
    return jsonResponse(
      await graphql({ rootValue: { set }, schema, source: query, variableValues: variables }),
    );
  });
  const transport = createGraphQLTransport<{
    set: { input: { args: { text: string } }; output: MapRecord };
  }>({
    fetch,
    live: false,
    mutations: { set: { entity: 'Map', field: 'set', inputArg: false } },
    schema: createGraphQLArgumentSchema(schema),
    types: [{ type: 'Map' }],
    url: '/graphql',
  });
  const mutations = { set: mutation<MapRecord, { args: { text: string } }, MapRecord>('Map') };
  const roots = {};
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport,
    types: [{ type: 'Map' }],
  });
  const MapView = view<MapRecord>()({ id: true, state: { args: { biome: 'Desert' } } });

  await expect(
    client.mutations.set({ input: { args: { text: 'hello' } }, view: MapView }),
  ).resolves.toMatchObject({
    error: undefined,
    result: { id: '1', state: 'hello:Desert' },
  });
  expect(set.mock.calls[0]?.[0]).toEqual({ args: { text: 'hello' } });
  const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
  expect(body.query).toMatch(/set\(args: \$\w+\)/);
  expect(body.query).toMatch(/state\(biome: \$\w+\)/);
  expect(Object.values(body.variables)).toEqual(['Desert', { text: 'hello' }]);
});

test.each([
  [{ filter: { biome: 'Lava' } }, /filter.biome/],
  [{ filter: { biome: 'Grassland', typo: true } }, /filter.typo/],
  [{ filter: { biome: 'Grassland', biomes: [null] } }, /biomes\[0\]/],
  [{ filter: { biome: 'Grassland', limit: null } }, /filter.limit/],
  [{ filter: { biome: 'Grassland', limit: 1.5 } }, /filter.limit/],
  [{ filter: { biome: 'Grassland', next: { biome: 'Lava' } } }, /next.biome/],
  [{}, /maps.filter/],
  [{ filter: null }, /maps.filter/],
  [{ filter: { biome: 'Grassland' }, typo: 1 }, /maps.typo/],
] as const)('rejects invalid schema arguments before sending a request: %j', (args, error) => {
  const { fetch, transport } = createArgumentTransport();
  expect(() => transport.fetchList?.('maps', new Set(['name']), args)).toThrow(error);
  expect(fetch).not.toHaveBeenCalled();
});

test('validates selected fields and required nested arguments', () => {
  const { fetch, transport } = createArgumentTransport();
  expect(() => transport.fetchQuery?.('map', new Set(['state']), { biome: 'Grassland' })).toThrow(
    /Map.state.biome/,
  );
  expect(() => transport.fetchQuery?.('map', new Set(['typo']), { biome: 'Grassland' })).toThrow(
    /Map.typo/,
  );
  expect(fetch).not.toHaveBeenCalled();
});

test('declares node IDs using the schema variable type', async () => {
  const { fetch, transport } = createArgumentTransport();
  await expect(transport.fetchById('Map', ['1'], new Set(['name']))).resolves.toEqual([]);
  const { query, variables } = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(query).toMatch(/\$\w+: \[ID!\]!/);
  expect(Object.values(variables)).toEqual([['Map-1']]);
});

test('separates arguments at every nested selection level', async () => {
  const { transport } = createArgumentTransport();
  await expect(
    transport.fetchQuery?.(
      'map',
      new Set(['related.name', 'related.state']),
      {
        biome: 'Grassland',
      },
      { selectionArgs: { related: { biome: 'Desert' }, 'related.state': { biome: 'Grassland' } } },
    ),
  ).resolves.toMatchObject({ related: { name: 'Desert', state: 'Grassland' } });
});

test('resolves response aliases independently at each level of a connection', async () => {
  const transport = createGraphQLTransport({
    fetch: async () =>
      jsonResponse({
        data: {
          f1: {
            __typename: 'User',
            id: 'User-1',
            name: 'Full name',
            posts: {
              edges: [
                {
                  cursor: 'first',
                  node: {
                    __typename: 'Post',
                    headline: 'First post',
                    id: 'Post-1',
                    owner: { __typename: 'User', handle: 'Maxima', id: 'User-2' },
                  },
                },
              ],
              pageInfo: { hasNextPage: false },
            },
            short: 'Short name',
            totals: { total: 42 },
          },
        },
      }),
    live: false,
    roots: { viewer: { type: 'User' } },
    types: [
      { fields: { posts: { listOf: 'Post' }, stats: { embedded: 'Stats' } }, type: 'User' },
      { fields: { owner: { type: 'User' } }, type: 'Post' },
      { type: 'Stats' },
    ],
    url: '/graphql',
  });
  await expect(
    transport.fetchQuery!('viewer', [
      'name',
      'short:name',
      'posts.headline:title',
      'posts.owner.handle:username',
      'totals:stats.total:score',
    ]),
  ).resolves.toMatchObject({
    id: '1',
    name: 'Full name',
    posts: {
      items: [
        {
          cursor: 'first',
          node: { 'headline:title': 'First post', id: '1', owner: { 'handle:username': 'Maxima' } },
        },
      ],
    },
    'short:name': 'Short name',
    'totals:stats': { 'total:score': 42 },
  });
});

test.each([null, [], [null, {}, { node: null }]])(
  'normalizes empty and sparse connection edges (%j)',
  async (edges) => {
    const transport = createGraphQLTransport({
      fetch: async () => jsonResponse({ data: { f1: { edges, pageInfo: null } } }),
      live: false,
      roots: { posts: { type: 'Post' } },
      types: [{ type: 'Post' }],
      url: '/graphql',
    });
    await expect(transport.fetchList!('posts', ['id'])).resolves.toEqual({
      items: [],
      pagination: {
        hasNext: false,
        hasPrevious: false,
        nextCursor: undefined,
        previousCursor: undefined,
      },
    });
  },
);

test('preserves connection order and cursor validation while skipping absent nodes', async () => {
  const transport = createGraphQLTransport({
    fetch: async () =>
      jsonResponse({
        data: {
          f1: {
            edges: [
              { node: null },
              { cursor: 'first', node: { __typename: 'Post', id: 'Post-2' } },
              null,
              { cursor: 3, node: { __typename: 'Post', id: 'Post-1' } },
            ],
            pageInfo: {
              endCursor: 'last',
              hasNextPage: true,
              hasPreviousPage: false,
              startCursor: 1,
            },
          },
        },
      }),
    live: false,
    roots: { posts: { type: 'Post' } },
    types: [{ type: 'Post' }],
    url: '/graphql',
  });
  await expect(transport.fetchList!('posts', ['id'])).resolves.toEqual({
    items: [
      { cursor: 'first', node: { __typename: 'Post', id: '2' } },
      { cursor: undefined, node: { __typename: 'Post', id: '1' } },
    ],
    pagination: {
      hasNext: true,
      hasPrevious: false,
      nextCursor: 'last',
      previousCursor: undefined,
    },
  });
});

test.each([false, true])(
  'ingests wire responses like canonical responses (custom identity: %s)',
  async (custom) => {
    const userType = {
      fields: {
        friend: { type: 'User' },
        friends: { listOf: 'User' },
        profile: { embedded: 'Profile' },
        tags: 'scalar' as const,
      },
      type: 'User',
    };
    const types = [
      custom
        ? {
            ...userType,
            getId: (record: unknown) => {
              const user = record as { friend?: { id: string }; id: string };
              if (user.friend) {
                expect(user.friend.id).toBe('2');
              }
              return String(user.id);
            },
          }
        : userType,
      { type: 'Profile' },
    ];
    const tags = ['one'];
    const friend = Object.freeze({ __typename: 'User', id: 'User:2', name: 'Lin' });
    let record: Record<string, unknown> = Object.freeze({
      __typename: 'User',
      friend,
      friends: {
        edges: [{ cursor: 1, node: friend }, { node: null }, null],
        pageInfo: { hasNextPage: false },
      },
      id: 'User:1',
      label: 'Ada',
      profile: { id: 'profile', rows: [{ label: 'one', stale: true }] },
      tags,
    });
    const clients = [false, true].map((canonical) => {
      const transport = createGraphQLTransport({
        decodeNodeId: (_, id) => String(id).split(':').at(-1)!,
        fetch: async (_url, init) => {
          const alias = JSON.parse(String(init?.body)).query.match(/(f\d+): viewer/)[1];
          return Object.assign(new Response(), {
            json: async () => ({ data: { [alias]: record } }),
          });
        },
        live: false,
        roots: { viewer: { type: 'User' } },
        types,
        url: '/graphql',
      });
      return createClient({
        roots: { viewer: clientRoot('User') },
        transport: canonical ? { ...transport } : transport,
        types,
      });
    });
    const UserView = view<{
      __typename: 'User';
      friend: { __typename: 'User'; id: string; name: string };
      friends: Array<{ __typename: 'User'; id: string; name: string }>;
      id: string;
      name: string;
      profile: {
        __typename: 'Profile';
        rows: Array<{ __typename: 'Row'; label: string }>;
        toString: string;
      };
      tags: Array<string>;
    }>()({
      friend: { id: true, name: true },
      friends: { id: true, name: true },
      id: true,
      label: alias('name', true),
      profile: { rows: { label: true }, toString: true },
      tags: true,
    });
    let settle: Array<() => void> = [];
    for (let index = 0; index < 2; index++) {
      const results = await Promise.all(
        clients.map((client) =>
          client.request({ viewer: { view: UserView } }, { mode: 'network-only' }),
        ),
      );
      expect(results[0]).toEqual(results[1]);
      expect(clients[0].store.dehydrate()).toEqual(clients[1].store.dehydrate());
      if (index === 0) {
        settle = clients.map((client) =>
          client.store.optimisticUpdate(() =>
            client.write('User', { id: '1', name: 'Optimistic' }, new Set(['name'])),
          ),
        );
        record = Object.freeze({
          ...record,
          friend: null,
          profile: { rows: [{ label: 'changed' }] },
        });
      }
    }
    settle.forEach((rollback) => rollback());
    expect(clients[0].store.dehydrate()).toEqual(clients[1].store.dehydrate());
    tags.push('later');
    expect(clients[0].store.read('User:1')?.tags).toEqual(['one']);
    expect(clients[1].store.read('User:1')?.tags).toEqual(['one']);
  },
);

test('ingests frozen root connection edges without retaining mutable response values', async () => {
  type Post = { __typename: 'Post'; id: string; tags: Array<string> };
  const tags = ['one'];
  const node = Object.freeze({ __typename: 'Post', id: 'Post:1', tags });
  const edges = Object.freeze([Object.freeze({ cursor: 'first', node })]);
  const transport = createGraphQLTransport({
    decodeNodeId: (_, id) => String(id).split(':')[1],
    fetch: async () =>
      Object.assign(new Response(), {
        json: async () => ({ data: { f1: { edges, pageInfo: {} } } }),
      }),
    live: false,
    roots: { posts: { type: 'Post' } },
    types: [{ type: 'Post' }],
    url: '/graphql',
  });
  const client = createClient({
    roots: { posts: clientRoot<{ items: Array<{ node: Post }> }, 'Post'>('Post') },
    transport,
    types: [{ type: 'Post' }],
  });
  await client.request({
    posts: { list: { items: { node: view<Post>()({ id: true, tags: true }) } } },
  });
  tags.push('later');
  expect(client.store.read('Post:1')?.tags).toEqual(['one']);
  expect(edges[0].node).toBe(node);
});

test.each([false, true])(
  'normalizes bulk ID results with one-shot selections (mapped: %s)',
  async (mapped) => {
    const rows = [
      { __typename: 'User', id: 'User-1', label: 'Ada' },
      { __typename: 'User', id: 'User-2', label: 'Lin' },
    ];
    const createTransport = () =>
      createGraphQLTransport({
        byId: mapped ? { User: { field: 'user' } } : undefined,
        fetch: async () =>
          jsonResponse({ data: mapped ? { f1: rows[0], f2: rows[1] } : { f1: rows } }),
        live: false,
        types: [{ type: 'User' }],
        url: '/graphql',
      });
    const select = (function* () {
      yield 'id';
      yield 'label:name';
    })();
    await expect(createTransport().fetchById('User', ['1', '2'], select)).resolves.toEqual([
      { __typename: 'User', id: '1', 'label:name': 'Ada' },
      { __typename: 'User', id: '2', 'label:name': 'Lin' },
    ]);
    const client = createClient({
      roots: { users: clientRoot('User') },
      transport: createTransport(),
      types: [{ type: 'User' }],
    });
    const UserView = view<{ __typename: 'User'; id: string; name: string }>()({
      id: true,
      label: alias('name', true),
    });
    await client.request({ users: { ids: ['1', '2'], view: UserView } });
    expect(client.store.read('User:1')).toMatchObject({ id: '1', name: 'Ada' });
    expect(client.store.read('User:2')).toMatchObject({ id: '2', name: 'Lin' });
  },
);

test('GraphQL previews and independently requested cursor pages keep separate windows', async () => {
  type Item = { __typename: 'Item'; id: string; name: string };
  const schema = buildSchema(`
    type Item { id: ID!, name: String! }
    type Edge { cursor: String!, node: Item! }
    type PageInfo { hasNextPage: Boolean!, hasPreviousPage: Boolean!, startCursor: String, endCursor: String }
    type Connection { edges: [Edge!]!, pageInfo: PageInfo! }
    type Query { items(first: Int, last: Int, after: String): Connection! }
  `);
  const metadata = createGraphQLArgumentSchema(schema);
  const types = graphQLOutputRelations(metadata);
  const fetch = vi.fn(async (_url, init) => {
    const { query, variables } = JSON.parse(String(init?.body));
    return jsonResponse(
      await graphql({
        rootValue: {
          items: ({ after, first, last }: { after?: string; first?: number; last?: number }) => {
            const start = after ? Number(after) : last == null ? 0 : Math.max(0, 6 - last);
            const nodes = Array.from(
              { length: Math.min(first ?? last ?? 6, 6 - start) },
              (_, index) => ({
                id: String(start + index + 1),
                name: String(start + index + 1),
              }),
            );
            return {
              edges: nodes.map((node) => ({ cursor: node.id, node })),
              pageInfo: {
                endCursor: nodes.at(-1)?.id,
                hasNextPage: start + nodes.length < 6,
                hasPreviousPage: start > 0,
                startCursor: nodes[0]?.id,
              },
            };
          },
        },
        schema,
        source: query,
        variableValues: variables,
      }),
    );
  });
  const roots = { items: clientRoot<Item, 'Item'>('Item') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: createGraphQLTransport({
      fetch,
      live: false,
      roots: { items: { connection: 'relay', type: 'Item' } },
      schema: metadata,
      types,
      url: '/graphql',
    }),
    types,
  });
  const ItemView = view<Item>()({ id: true, name: true });
  const Selection = {
    items: { node: ItemView },
    pagination: { hasNext: true, nextCursor: true },
  } as const;
  const preview = { items: { args: { first: 2 }, list: Selection } };
  await client.request({ items: { args: { first: 4 }, list: Selection } });
  expect((await client.request(preview)).items.items.map(({ node }) => node.id)).toEqual([
    '1',
    '2',
  ]);
  expect(fetch).toHaveBeenCalledTimes(1);
  const later = await client.request({
    items: { args: { after: '4', first: 2 }, list: Selection },
  });
  expect(later.items.items.map(({ node }) => node.id)).toEqual(['5', '6']);
  expect(client.getRequestResult(preview).items.items.map(({ node }) => node.id)).toEqual([
    '1',
    '2',
  ]);
  const tail = await client.request({ items: { args: { last: 2 }, list: Selection } });
  expect(tail.items.items.map(({ node }) => node.id)).toEqual(['5', '6']);
  expect(client.getRequestResult(preview).items.items.map(({ node }) => node.id)).toEqual([
    '1',
    '2',
  ]);
  await client.request(preview, { mode: 'network-only' });
  expect(
    client
      .getRequestResult({ items: { args: { first: 4 }, list: Selection } })
      .items.items.map(({ node }) => node.id),
  ).toEqual(['1', '2', '3', '4']);
});

test.each(['!', ''])(
  'selects shared union fields and ID aliases when the User fields use nullability suffix %j',
  async (required) => {
    const schema = buildSchema(`
    type Query { result: SearchResult! post(id: ID, slug: String): Post user(id: ID, slug: String): User }
    union SearchResult = Post | User
    type Post { id: ID!, label: String! slug: String! }
    type User { id: ID${required}, label: String${required} slug: String${required} }
  `);
    const metadata = createGraphQLArgumentSchema(schema);
    let result = {
      __typename: 'Post',
      id: 'Post-post',
      label: 'A post' as string | null,
      slug: 'post-slug',
    };
    const transport = createGraphQLTransport({
      fetch: async (_url, init) => {
        const { query, variables } = JSON.parse(String(init?.body));
        return jsonResponse(
          await graphql({
            rootValue: { result },
            schema,
            source: query,
            variableValues: variables,
          }),
        );
      },
      live: false,
      roots: { post: { type: 'Post' }, result: { type: 'SearchResult' }, user: { type: 'User' } },
      schema: metadata,
      types: ['Post', 'User'].map((type) => ({
        refetch: {
          args: { id: { field: 'id' }, slug: { field: 'slug' } },
          root: type.toLowerCase(),
        },
        type,
      })),
      url: '/graphql',
    });

    await expect(transport.fetchQuery!('result', ['identity:id', 'label'])).resolves.toMatchObject({
      __typename: 'Post',
      id: 'post',
      'identity:id': 'post',
      label: 'A post',
    });
    result = {
      __typename: 'User',
      id: 'User-user',
      label: required ? 'A user' : null,
      slug: 'user-slug',
    };
    await expect(transport.fetchQuery!('result', ['identity:id', 'label'])).resolves.toMatchObject({
      __typename: 'User',
      id: 'user',
      'identity:id': 'user',
      label: result.label,
      slug: 'user-slug',
    });

    const client = createClient({
      roots: { result: clientRoot('SearchResult') },
      transport,
      types: graphQLOutputRelations(metadata),
    });
    const ResultView = view<{ __typename: 'Post' | 'User'; label: string | null }>()({
      label: true,
    });
    await client.request({ result: { view: ResultView } });
    expect(client.store.read('User:user')).toMatchObject({ id: 'user', label: result.label });
  },
);

test('passes arguments to a shared union field without treating them as root arguments', async () => {
  const schema = buildSchema(`
    type Query { result(term: String!): SearchResult! }
    union SearchResult = Post | User
    type Post { id: ID!, label(prefix: String!): String! }
    type User { id: ID!, label(prefix: String!): String! }
  `);
  const metadata = createGraphQLArgumentSchema(schema);
  const transport = createGraphQLTransport({
    fetch: async (_url, init) => {
      const { query, variables } = JSON.parse(String(init?.body));
      return jsonResponse(
        await graphql({
          rootValue: {
            result: ({ term }: { term: string }) => ({
              __typename: term === 'post' ? 'Post' : 'User',
              id: term,
              label: ({ prefix }: { prefix: string }) => prefix + term,
            }),
          },
          schema,
          source: query,
          variableValues: variables,
        }),
      );
    },
    live: false,
    roots: { result: { type: 'SearchResult' } },
    schema: metadata,
    types: [],
    url: '/graphql',
  });
  const client = createClient({
    roots: { result: clientRoot('SearchResult') },
    transport,
    types: graphQLOutputRelations(metadata),
  });
  const ResultView = view<{ __typename: 'Post' | 'User'; label: string }>()({
    formatted: alias('label', { args: { prefix: '@' } }),
  });

  for (const term of ['post', 'user']) {
    const { result } = await client.request({ result: { args: { term }, view: ResultView } });
    expect((await client.readView(ResultView, result)).data).toMatchObject({
      formatted: `@${term}`,
    });
  }
});

test.each([false, true])(
  'client computed dependencies retain GraphQL union branches (arguments: %s)',
  async (parameterized) => {
    const schema = buildSchema(`
    type Query { result: Result! }
    union Result = Post | User
    type Post { id: ID!, title(locale: String): String! }
    type User { id: ID!, name: String! }
  `);
    const metadata = createGraphQLArgumentSchema(schema);
    const types = graphQLOutputRelations(metadata);
    type Post = { __typename: 'Post'; id: string; title: string };
    type User = { __typename: 'User'; id: string; name: string };
    let result: Post | User = { __typename: 'Post', id: 'p', title: 'Hello' };
    const fetch = vi.fn(async (_url, init) => {
      const current = result;
      const { query, variables } = JSON.parse(String(init?.body));
      return jsonResponse(
        await graphql({
          rootValue: {
            result:
              current.__typename === 'Post'
                ? {
                    ...current,
                    title: ({ locale }: { locale?: string }) => locale ?? current.title,
                  }
                : result,
          },
          schema,
          source: query,
          variableValues: variables,
        }),
      );
    });
    const client = createClient({
      roots: { result: clientRoot<Post | User, 'Result'>('Result') },
      transport: createGraphQLTransport({
        fetch,
        live: false,
        roots: { result: { type: 'Result' } },
        schema: metadata,
        types,
        url: '/graphql',
      }),
      types,
    }).registerClientSchema(
      clientSchema({
        typeExtensions: {
          Post: {
            defaults: () => ({}),
            view: dataView<{ title: string }>('Post')({
              displayTitle: memo<{ title: string }, string>({
                resolve: (_item, { title }) => `Title: ${title}`,
                select: {
                  title: field('title', parameterized ? { args: { locale: 'ja' } } : undefined),
                },
              }),
            }),
          },
        },
      }),
    );
    const PostView = view<EntityOf<typeof client, 'Post'>>()({
      displayTitle: { args: { format: 'summary' } },
    });
    const UserView = view<User>()({ name: true });
    const ResultView = view<EntityOf<typeof client, 'Post'> | User>()({
      ...viewFor('Post', PostView),
      ...viewFor('User', UserView),
    });
    const request = { result: { view: ResultView } };
    const first = await client.request(request);
    expect(first.result).toMatchObject({ __typename: 'Post', id: 'p' });
    expect((await client.readView(PostView, first.result)).data.displayTitle).toBe(
      parameterized ? 'Title: ja' : 'Title: Hello',
    );
    result = { __typename: 'User', id: 'u', name: 'Ada' };
    const second = await client.request(request, { mode: 'network-only' });
    expect(second.result).toMatchObject({ __typename: 'User', id: 'u' });
    expect((await client.readView(UserView, second.result)).data.name).toBe('Ada');
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

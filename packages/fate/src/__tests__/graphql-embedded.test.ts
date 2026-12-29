import { buildSchema, graphql } from 'graphql';
import { expect, test, vi } from 'vite-plus/test';
import { alias } from '../alias.ts';
import { clientSchema, type EntityOf } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { createGraphQLArgumentSchema } from '../codegen/graphql.ts';
import { dataView, memo } from '../data-view.ts';
import { graphQLOutputRelations, isGraphQLEntity } from '../graphqlSchema.ts';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { valueMutation } from '../mutation.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { viewFor } from '../viewFor.ts';
import { memoryStorage } from './persistenceStorage.ts';

type User = { __typename: 'User'; id: string; name: string };
type Byline = { __typename: 'Byline'; author: User; contributors: Array<User | null> };
type Credit = {
  __typename: 'Credit';
  author: { __typename: 'Writer'; color: string; name: string };
};
type Post = {
  __typename: 'Post';
  attribution: Byline | { __typename: 'Other'; author: User };
  byline: Byline;
  credits: Array<Byline>;
  id: string;
  likes: number;
  source: Byline | Credit;
};
type Payload = { __typename: 'LikePayload'; nodes: Array<User | Post>; post: Post };
type Locked = { __typename: 'Locked'; reason: string };

const schema = buildSchema(`
  interface Node { id: ID! }
  type User implements Node { id: ID! name: String! }
  type Byline { author: User contributors: [User]! }
  type Other { author: User! }
  union Attribution = Byline | Other
  type Writer { color: String! name: String! }
  type Credit { author: Writer! }
  union Source = Byline | Credit
  extend type Post { source: Source! }
  type Post implements Node { attribution: Attribution! id: ID! likes: Int! byline: Byline! credits: [Byline!]! }
  type LikePayload { nodes: [Node!]! post: Post! }
  type Locked { reason: String! }
  union Outcome = LikePayload | Locked
  type Query { nodes(ids: [ID!]!): [Node]! }
  type Mutation { like(input: ID!): LikePayload! tryLike(input: ID!): Outcome! }
`);
const metadata = createGraphQLArgumentSchema(schema);
const types = graphQLOutputRelations(metadata).filter(({ type }) =>
  isGraphQLEntity(metadata, type),
);
const roots = {
  post: clientRoot<Array<Post>, 'Post'>('Post'),
  user: clientRoot<Array<User>, 'User'>('User'),
};
const mutations = {
  like: valueMutation<string, Payload>(),
  tryLike: valueMutation<string, Payload | Locked>(),
};
const Likes = view<Post>()({ likes: true });
const Author = view<User>()({ name: true });
const By = view<Post>()({ byline: { author: { name: true } } });
const request = { post: { id: '1', view: By } };

function setup() {
  const user = {
    __typename: 'User',
    id: 'User-2',
    name: 'Ada' as string | (() => Promise<string>),
  };
  const byline = { __typename: 'Byline', author: user, contributors: [user, null] };
  const post = {
    __typename: 'Post',
    attribution: byline,
    byline,
    credits: [byline],
    id: 'Post-1',
    likes: 5,
    source: { __typename: 'Credit', author: { __typename: 'Writer', color: 'blue', name: 'Ada' } },
  };
  const like = () => {
    post.likes++;
    return { __typename: 'LikePayload', nodes: [{ ...user, id: 'User-1' }, post], post };
  };
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body));
    const response = await graphql({
      rootValue: {
        like,
        nodes: ({ ids }: { ids: Array<string> }) =>
          ids.map((id) => (id === 'Post-1' ? post : user)),
        tryLike: ({ input }: { input: string }) =>
          input === 'locked' ? { __typename: 'Locked', reason: 'closed' } : like(),
      },
      schema,
      source: query,
      variableValues: variables,
    });
    if (response.errors) {
      throw response.errors[0];
    }
    return Response.json(response);
  });
  const create = (storage?: ReturnType<typeof memoryStorage>) =>
    createClient<[typeof roots, typeof mutations]>({
      mutations,
      roots,
      types,
      ...(storage && {
        persistence: createPersistence({ key: 'embedded', online: () => true, storage }),
      }),
      transport: createGraphQLTransport<{
        like: { input: string; output: Payload };
        tryLike: { input: string; output: Payload | Locked };
      }>({
        fetch,
        live: false,
        mutations: {
          like: { entity: '__value__', field: 'like', type: 'LikePayload' },
          tryLike: { entity: '__value__', field: 'tryLike', type: 'Outcome' },
        },
        schema: metadata,
        types,
        url: '/graphql',
      }),
    });
  const client = create();
  const rename = async (c = client) => {
    user.name = 'Grace';
    await c.request({ user: { id: '2', view: Author } }, { mode: 'network-only' });
  };
  return { client, create, fetch, rename, user };
}

test('derives coverage below embedded fields from the current transport', async () => {
  const { client } = setup();
  // Same entity types, but this transport returns an inline author.
  const fetchById = vi.fn(async () => [{ byline: { author: { name: 'Ada' } }, id: '1' }]);
  const inline = createClient({ roots, transport: { fetchById }, types });
  await inline.request(request);
  await inline.request(request, { mode: 'network-only' });
  fetchById.mockClear();

  await client.request(request);
  expect(Object.fromEntries(client.store.dehydrate().coverage)['Post:1']).toEqual([
    'byline.author',
  ]);

  await inline.request(request, { mode: 'network-only' });
  expect(Object.fromEntries(inline.store.dehydrate().coverage)['Post:1']).toEqual([
    'byline.author.name',
  ]);
  const Identity = view<Post>()({ byline: { author: { id: true } } });
  await inline.request({ post: { id: '1', view: Identity } });
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('commits entities from value and union payloads without replacing the returned value', async () => {
  const { client, fetch } = setup();
  const { post } = await client.request({ post: { id: '1', view: Likes } });
  const observer = client.observeView(Likes, post);
  const stop = observer.subscribe(() => {});
  expect(observer.getSnapshot()).toMatchObject({ data: { likes: 5 } });
  const select = { post: { likes: true } } as const;
  const response = await client.mutations.like({ input: '1', select });
  expect(response.result).toEqual({ post: { __typename: 'Post', id: '1', likes: 6 } });
  expect(observer.getSnapshot()).toMatchObject({ data: { likes: 6 } });
  const selection = {
    __typename: true,
    ...viewFor('LikePayload', view<Payload>()(select)),
    ...viewFor('Locked', view<Locked>()({ reason: true })),
  } as const;
  const saved = await client.mutations.tryLike({ input: '1', select: selection });
  expect(saved.result).toEqual({
    __typename: 'LikePayload',
    post: { __typename: 'Post', id: '1', likes: 7 },
  });
  expect(observer.getSnapshot()).toMatchObject({ data: { likes: 7 } });
  const denied = await client.mutations.tryLike({ input: 'locked', select: selection });
  expect(denied.result).toEqual({ __typename: 'Locked', reason: 'closed' });
  expect(observer.getSnapshot()).toMatchObject({ data: { likes: 7 } });
  expect(fetch).toHaveBeenCalledTimes(4);
  stop();
});

test('merges mutation branches by concrete identity when local IDs overlap', async () => {
  const { client } = setup();
  const { result } = await client.mutations.like({
    input: '1',
    select: {
      nodes: { id: true },
      ...viewFor(
        'LikePayload',
        view<Payload>()({
          nodes: { ...viewFor('User', Author), ...viewFor('Post', Likes) },
        }),
      ),
    },
  });
  expect(result?.nodes).toEqual([
    { __typename: 'User', id: '1', name: 'Ada' },
    { __typename: 'Post', id: '1', likes: 6 },
  ]);
});

test('combines common fields and type branches in either selection order', async () => {
  const { client } = setup();
  const branch = viewFor(
    'LikePayload',
    view<Payload>()({ post: { byline: { author: { name: true } } } }),
  );
  const common = { post: { likes: true } } as const;
  for (const select of [
    { ...common, ...branch },
    { ...branch, ...common },
  ]) {
    const { result } = await client.mutations.like({ input: '1', select });
    expect(result).toMatchObject({
      post: { byline: { author: { name: 'Ada' } }, likes: expect.any(Number) },
    });
  }
});

test('reads the same entity through a composed view, an alias and arrays of wrappers', async () => {
  const { client, rename } = setup();
  const Composed = view<Post>()({ byline: { author: Author } });
  const Detail = view<Post>()({
    byline: { writer: alias('author', { name: true }) },
    credits: { contributors: { name: true } },
  });
  const { post } = await client.request({ post: { id: '1', view: Detail } });
  const observer = client.observeView(Detail, post);
  const notify = vi.fn();
  const stop = observer.subscribe(notify);
  const { post: ref } = await client.request(
    { post: { id: '1', view: Composed } },
    { mode: 'cache-first' },
  );
  const author = (await client.readView(Composed, ref)).data.byline.author;
  expect((await client.readView(Author, author)).data.name).toBe('Ada');
  await rename();
  expect(notify).toHaveBeenCalled();
  expect((await client.readView(Detail, post)).data).toMatchObject({
    byline: { writer: { name: 'Grace' } },
    credits: [{ contributors: [{ name: 'Grace' }, null] }],
  });
  client.deleteRecord('User', '2');
  expect((await client.readView(Detail, post)).data).toMatchObject({
    byline: { writer: null },
    credits: [{ contributors: [null] }],
  });
  stop();
});

test('retains a nested author and checks its coverage on cache-first requests', async () => {
  const { client, fetch, user } = setup();
  const handle = client.retain(request);
  const { post } = await client.request(request);
  client.gc();
  expect(client.store.read('User:2')).toMatchObject({ name: 'Ada' });
  const { user: ref } = await client.request(
    { user: { id: '2', view: Author } },
    { mode: 'cache-first' },
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  client.invalidate([ref]);
  user.name = 'Grace';
  await client.request(request, { mode: 'cache-first' });
  expect((await client.readView(By, post)).data.byline.author.name).toBe('Grace');
  expect(fetch).toHaveBeenCalledTimes(2);
  handle.dispose();
});

test('preserves a newer author when an older byline arrives last', async () => {
  const { client, rename, user } = setup();
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<string>();
  user.name = () => {
    started.resolve();
    return result.promise;
  };
  const pending = client.request(request);
  await started.promise;
  await rename();
  result.resolve('Ada');
  const { post } = await pending;
  expect((await client.readView(By, post)).data.byline.author.name).toBe('Grace');
});

test.each(['hydrate', 'persist'] as const)(
  'restores nested references through %s',
  async (mode) => {
    const { create, fetch, rename } = setup();
    const storage = mode === 'persist' ? memoryStorage() : undefined;
    const first = create(storage);
    await first.persistence?.ready;
    await first.request(request, { persist: { maxAge: 60_000 } });
    expect(Object.fromEntries(first.store.dehydrate().coverage)['Post:1']).toEqual([
      'byline.author',
    ]);
    await first.persistence?.flush();
    first.persistence?.dispose();
    const next = create(storage);
    await next.persistence?.ready;
    if (!storage) {
      next.hydrate(structuredClone(first.dehydrate()));
    }
    const { post } = await next.request(request, { mode: 'cache-first' });
    expect(fetch).toHaveBeenCalledTimes(1);
    await rename(next);
    expect((await next.readView(By, post)).data.byline.author.name).toBe('Grace');
    next.persistence?.dispose();
  },
);

test('indexes only the active branch of a wrapper union', async () => {
  const { client, fetch } = setup();
  const Detail = view<Post>()({
    attribution: {
      ...viewFor('Byline', view<Byline>()({ author: { name: true } })),
      ...viewFor(
        'Other',
        view<{ __typename: 'Other'; author: User }>()({ author: { name: true } }),
      ),
    },
  });
  const req = { post: { id: '1', view: Detail } };
  await client.request(req);
  expect(client.store.getPersistenceOwners('User:2').records).toEqual(['Post:1']);
  await client.request(req, { mode: 'cache-first' });
  expect(fetch).toHaveBeenCalledTimes(1);
  client.deleteRecord('User', '2');
  expect(client.store.read('Post:1')).toMatchObject({ attribution: { author: null } });
});

test('merges disjoint fields from concurrent reads of the same nested entity', async () => {
  const { client, user } = setup();
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<string>();
  user.name = () => {
    started.resolve();
    return result.promise;
  };
  const pending = client.request(request);
  await started.promise;
  const Identity = view<Post>()({ byline: { author: { id: true } } });
  await client.request({ post: { id: '1', view: Identity } }, { mode: 'network-only' });
  expect(Object.fromEntries(client.store.dehydrate().coverage)['Post:1']).toEqual([
    'byline.author.id',
  ]);
  result.resolve('Ada');
  await pending;
  expect(client.store.read('User:2')).toMatchObject({ name: 'Ada' });
});

test('does not require an entity cache for a manually configured value mutation', async () => {
  const { fetch } = setup();
  const defs = { like: mutations.like };
  const client = createClient<[Record<never, never>, typeof defs]>({
    mutations: defs,
    roots: {},
    transport: createGraphQLTransport<{ like: { input: string; output: Payload } }>({
      fetch,
      live: false,
      mutations: { like: { entity: '__value__', field: 'like', type: 'LikePayload' } },
      schema: metadata,
      types: [],
      url: '/graphql',
    }),
    types: [],
  });
  await expect(
    client.mutations.like({ input: '1', select: { post: { likes: true } } }),
  ).resolves.toMatchObject({ result: { post: { likes: 6 } } });
  expect(client.store.read('Post:1')).toBeUndefined();
});

test('expands client computations for a view below an embedded field', async () => {
  const { client } = setup();
  const extended = client.registerClientSchema(
    clientSchema({
      typeExtensions: {
        User: {
          defaults: () => ({}),
          view: dataView<{ name: string }>('User')({
            displayName: memo<{ name: string }, string>({
              resolve: (_item, { name }) => '@' + name,
              select: { name: true },
            }),
          }),
        },
      },
    }),
  );
  const Display = view<EntityOf<typeof extended, 'User'>>()({ displayName: true });
  const Detail = view<Post & { byline: { author: EntityOf<typeof extended, 'User'> } }>()({
    byline: { author: Display },
  });
  const { post } = await extended.request({ post: { id: '1', view: Detail } });
  const { data } = await extended.readView(Detail, post);
  expect((await extended.readView(Display, data.byline.author)).data.displayName).toBe('@Ada');
});

test('revalidates an entity selected on all branches of a wrapper union', async () => {
  const { client, user } = setup();
  const Shared = view<Post>()({ attribution: { author: { name: true } } });
  const req = { post: { id: '1', view: Shared } };
  const { post } = await client.request(req);
  const { user: ref } = await client.request(
    { user: { id: '2', view: Author } },
    { mode: 'cache-first' },
  );
  client.invalidate([ref]);
  user.name = 'Grace';
  await client.request(req, { mode: 'cache-first' });
  expect((await client.readView(Shared, post)).data.attribution.author.name).toBe('Grace');
});

test('adding a wrapper typename retains previously selected children', async () => {
  const { client, fetch } = setup();
  await client.request(request);
  const Tag = view<Post>()({ byline: { __typename: true } });
  await client.request({ post: { id: '1', view: Tag } }, { mode: 'network-only' });
  await client.request(request, { mode: 'cache-first' });
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('groups reordered links and keeps the original leaves for omitted wrappers', () => {
  const { client } = setup();
  const select = new Set([
    'byline.author.name',
    'byline.contributors.name',
    'byline.author.id',
    'byline.contributors.id',
  ]);
  const coverage = () => Object.fromEntries(client.store.dehydrate().coverage)['Post:1'];
  client.write('Post', { byline: { author: null, contributors: [] }, id: '1' }, select);
  expect(coverage()).toEqual(['byline.author', 'byline.contributors']);
  client.write('Post', { id: '1' }, select);
  expect(new Set(coverage())).toEqual(select);
  client.write('Post', { byline: undefined, id: '1' }, select);
  expect(new Set(coverage())).toEqual(select);
});

test.each([true, false])(
  'keeps inline fields separate from links on other branches (link first: %s)',
  async (linkFirst) => {
    const { client, fetch } = setup();
    const link = viewFor('Byline', view<Byline>()({ author: { name: true } }));
    const inline = viewFor('Credit', view<Credit>()({ author: { color: true } }));
    const first = view<Post>()({
      source: linkFirst ? { ...link, ...inline } : { ...inline, ...link },
    });
    const next = view<Post>()({
      source: { ...viewFor('Credit', view<Credit>()({ author: { name: true } })) },
    });
    await client.request({ post: { id: '1', view: first } });
    await client.request({ post: { id: '1', view: first } }, { mode: 'cache-first' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const { post } = await client.request(
      { post: { id: '1', view: next } },
      { mode: 'cache-first' },
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((await client.readView(next, post)).data.source).toMatchObject({
      author: { name: 'Ada' },
    });
  },
);

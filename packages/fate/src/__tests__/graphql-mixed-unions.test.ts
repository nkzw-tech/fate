import { buildSchema, graphql } from 'graphql';
import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createGraphQLArgumentSchema } from '../codegen/graphql.ts';
import { graphQLOutputRelations, isGraphQLEntity } from '../graphqlSchema.ts';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { valueMutation } from '../mutation.ts';
import { clientRoot } from '../root.ts';
import type { ViewRef } from '../types.ts';
import { view } from '../view.ts';
import { viewFor } from '../viewFor.ts';

type User = { __typename: 'User'; id: string; name: string };
type Guest = { __typename: 'Guest'; name: string; reason: string };
type Author = User | Guest;
type Post = {
  __typename: 'Post';
  author: Author;
  byline: { __typename: 'Byline'; author: Author };
  id: string;
  result: Author;
  results: Array<Author>;
  team: Array<Author>;
};

const schema = buildSchema(`
  interface Node { id: ID! }
  interface Named { name: String! }
  type User implements Node & Named { id: ID! name: String! }
  type Guest implements Named { name: String! reason: String! }
  union Author = User | Guest
  type Byline { author: Author! }
  extend type Post { result: Author! results: [Author!]! }
  type Post implements Node { author: Named! byline: Byline! id: ID! team: [Named!]! }
  type Query { nodes(ids: [ID!]!): [Node]! }
  type Mutation { rename(input: String!): Author! }
`);
const metadata = createGraphQLArgumentSchema(schema);
const types = graphQLOutputRelations(metadata).filter(({ type }) =>
  isGraphQLEntity(metadata, type),
);
const roots = {
  post: clientRoot<Array<Post>, 'Post'>('Post'),
  user: clientRoot<Array<User>, 'User'>('User'),
};
const mutations = { rename: valueMutation<string, Author>() };
const Name = view<User>()({ name: true });
const Detail = view<Post>()({ author: { __typename: true, name: true }, team: { name: true } });
const request = { post: { id: '1', view: Detail } };

function setup() {
  const user = { __typename: 'User', id: 'User-2', name: 'Ada' };
  const guest = { __typename: 'Guest', name: 'Visitor', reason: 'anonymous' };
  const post = {
    __typename: 'Post',
    author: user as typeof user | typeof guest,
    byline: { __typename: 'Byline', author: user },
    id: 'Post-1',
    result: user as typeof user | typeof guest,
    results: [user, guest],
    team: [user, guest],
  };
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body));
    const response = await graphql({
      rootValue: {
        nodes: ({ ids }: { ids: Array<string> }) =>
          ids.map((id) => (id === 'Post-1' ? post : user)),
        rename: ({ input }: { input: string }) => {
          if (input === 'guest') {
            return guest;
          }
          user.name = input;
          return user;
        },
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
  const create = () =>
    createClient<[typeof roots, typeof mutations]>({
      mutations,
      roots,
      transport: createGraphQLTransport<{ rename: { input: string; output: Author } }>({
        fetch,
        live: false,
        mutations: { rename: { entity: '__value__', field: 'rename', type: 'Author' } },
        schema: metadata,
        types,
        url: '/graphql',
      }),
      types,
    });
  const client = create();
  const rename = async (c = client) => {
    user.name = 'Grace';
    await c.request({ user: { id: '2', view: Name } }, { mode: 'network-only' });
  };
  return { client, create, fetch, guest, post, rename, user };
}

const branches = {
  ...viewFor('User', Name),
  ...viewFor('Guest', view<Guest>()({ reason: true })),
};

test('shares entities from a mixed interface and keeps other members inline', async () => {
  const { client, fetch, rename } = setup();
  const { post } = await client.request(request);
  const observer = client.observeView(Detail, post);
  const notify = vi.fn();
  const stop = observer.subscribe(notify);
  await client.request(request, { mode: 'cache-first' });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(client.store.getPersistenceOwners('User:2').records).toEqual(['Post:1']);
  await rename();
  expect(notify).toHaveBeenCalled();
  expect((await client.readView(Detail, post)).data).toMatchObject({
    author: { __typename: 'User', name: 'Grace' },
    team: [{ name: 'Grace' }, { name: 'Visitor' }],
  });
  client.deleteRecord('User', '2');
  expect((await client.readView(Detail, post)).data).toMatchObject({
    author: null,
    team: [{ name: 'Visitor' }],
  });
  stop();
});

test('reads entity branches as refs and branches without an ID inline', async () => {
  const { client, fetch, rename } = setup();
  const Branches = view<Post>()({ result: branches, results: branches });
  const req = { post: { id: '1', view: Branches } };
  const { post } = await client.request(req);
  await client.request(req, { mode: 'cache-first' });
  expect(fetch).toHaveBeenCalledTimes(1);
  await rename();
  const { result, results } = (await client.readView(Branches, post)).data;
  expectTypeOf<Extract<typeof result, { __typename: 'User' }>>().toExtend<ViewRef<'User'>>();
  expectTypeOf<Extract<typeof result, { __typename: 'Guest' }>['reason']>().toEqualTypeOf<string>();
  expect(results[1]).toEqual({ __typename: 'Guest', reason: 'anonymous' });
  for (const member of [result, results[0]]) {
    if (member.__typename !== 'User') {
      throw new Error('Expected a user.');
    }
    expect((await client.readView(Name, member)).data.name).toBe('Grace');
  }
});

test('replaces a member when the union switches between kinds', async () => {
  const { client, guest, post, user } = setup();
  const Author = view<Post>()({ author: { __typename: true, name: true } });
  const load = async (author: typeof post.author) => {
    post.author = author;
    const { post: ref } = await client.request(
      { post: { id: '1', view: Author } },
      { mode: 'network-only' },
    );
    return (await client.readView(Author, ref)).data.author;
  };
  expect(await load(guest)).toEqual({ __typename: 'Guest', name: 'Visitor' });
  expect(await load(user)).toEqual({ __typename: 'User', id: '2', name: 'Ada' });
  expect(await load(guest)).toEqual({ __typename: 'Guest', name: 'Visitor' });
});

test('refetches an invalidated entity below a mixed union and restores it from a snapshot', async () => {
  const { client, create, fetch, rename, user } = setup();
  const Nested = view<Post>()({ byline: { author: { name: true } } });
  const req = { post: { id: '1', view: Nested } };
  const { post } = await client.request(req);
  const restored = create();
  restored.hydrate(structuredClone(client.dehydrate()));
  const { post: copy } = await restored.request(req, { mode: 'cache-first' });
  expect(fetch).toHaveBeenCalledTimes(1);
  await rename(restored);
  expect((await restored.readView(Nested, copy)).data.byline.author.name).toBe('Grace');

  client.invalidate([client.ref<User>('User', '2', Name)]);
  user.name = 'Linus';
  await client.request(req, { mode: 'cache-first' });
  expect((await client.readView(Nested, post)).data.byline.author.name).toBe('Linus');
});

test('commits an entity returned directly by a mutation with a mixed union result', async () => {
  const { client } = setup();
  const { user } = await client.request({ user: { id: '2', view: Name } });
  const response = await client.mutations.rename({ input: 'Grace', select: { name: true } });
  expect(response.result).toEqual({ __typename: 'User', id: '2', name: 'Grace' });
  expect((await client.readView(Name, user)).data.name).toBe('Grace');
  await client.mutations.rename({ input: 'guest', select: { name: true } });
  expect((await client.readView(Name, user)).data.name).toBe('Grace');
});

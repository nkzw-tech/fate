import { buildSchema, graphql } from 'graphql';
import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { alias } from '../alias.ts';
import { createClient } from '../client.ts';
import { createGraphQLArgumentSchema } from '../codegen/graphql.ts';
import { defer } from '../defer.ts';
import { graphQLOutputRelations, isGraphQLEntity } from '../graphqlSchema.ts';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { valueMutation } from '../mutation.ts';
import { clientRoot } from '../root.ts';
import type { ViewRef } from '../types.ts';
import { view } from '../view.ts';
import { viewFor } from '../viewFor.ts';

type User = { __typename: 'User'; id: string; name: string };
type Guest = { __typename: 'Guest'; name: string; owner: User; reason: string };
type Preview = { __typename: 'Preview'; id: string | null; name: string };
type Author = User | Guest | Preview;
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
  type Scoped implements Named { id(scope: String!): ID! name: String! }
  type Guest implements Named { owner: User! name: String! reason: String! }
  type Preview { id: ID name: String! }
  union Author = User | Guest | Preview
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
  const guest = { __typename: 'Guest', name: 'Visitor', owner: user, reason: 'anonymous' };
  const preview: Preview = { __typename: 'Preview', id: null, name: 'Draft' };
  const post = {
    __typename: 'Post',
    author: user as typeof user | typeof guest | { __typename: 'Scoped'; name: string },
    byline: { __typename: 'Byline', author: user },
    id: 'Post-1',
    result: user as typeof user | typeof guest,
    results: [user, guest, preview],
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
  return { client, create, fetch, guest, post, preview, rename, user };
}

const Reason = view<Guest>()({ reason: true });
const GuestName = view<Guest>()({ name: true });
const branches = {
  ...viewFor('User', Name),
  ...viewFor('Guest', view<Guest>()({ ...Reason, ...GuestName })),
  ...viewFor('Preview', view<Preview>()({ id: true, name: true })),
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
  expectTypeOf<Extract<typeof result, { __typename: 'Guest' }>['name']>().toEqualTypeOf<string>();
  expect(results[1]).toEqual({ __typename: 'Guest', name: 'Visitor', reason: 'anonymous' });
  expect(results[2]).toEqual({ __typename: 'Preview', id: null, name: 'Draft' });
  for (const member of [result, results[0]]) {
    if (member.__typename !== 'User') {
      throw new Error('Expected a user.');
    }
    expect((await client.readView(Name, member)).data.name).toBe('Grace');
  }
});

test('named views on inline members have no parent ref', async () => {
  const { client } = setup();
  const GuestDetail = view<Guest>()({ detail: alias(Reason), label: alias('name', true) });
  const List = view<Post>()({ results: { ...viewFor('Guest', GuestDetail) } });
  const { post } = await client.request({ post: { id: '1', view: List } });
  const item = (await client.readView(List, post)).data.results[1];
  if (item.__typename !== 'Guest') {
    throw new Error('Expected a guest.');
  }
  expectTypeOf(item.detail.reason).toEqualTypeOf<string>();
  expect(item.detail).toEqual({ __typename: 'Guest', reason: 'anonymous' });
  expect(item.label).toBe('Visitor');
});

test('cannot defer an inline member field through its parent', async () => {
  const { client } = setup();
  const Detail = view<Guest>()({ reason: defer(true) });
  const List = view<Post>()({ results: { ...viewFor('Guest', Detail) } });
  const { post } = await client.request({ post: { id: '1', view: List } });
  expect(() => client.readView(List, post)).toThrow(/Cannot defer 'Guest.reason'/);
});

test('a nullable ID stays inline even when a later response supplies a value', async () => {
  const { client, preview } = setup();
  const List = view<Post>()({ results: branches });
  const req = { post: { id: '1', view: List } };
  const { post } = await client.request(req);
  preview.id = 'Preview-3';
  await client.request(req, { mode: 'network-only' });
  const item = (await client.readView(List, post)).data.results[2];
  if (item.__typename !== 'Preview') {
    throw new Error('Expected a preview.');
  }
  expectTypeOf(item.name).toEqualTypeOf<string>();
  expect(item.name).toBe('Draft');
  expect(client.store.read('Preview:3')).toBeUndefined();
});

test('refetches an inline entity from an older snapshot once', async () => {
  const { client, create, fetch, rename } = setup();
  const author = { __typename: 'User', name: 'Ada' };
  client.store.merge('Post:1', { __typename: 'Post', byline: { author }, id: '1' }, [
    'byline.author.name',
  ]);
  const restored = create();
  restored.hydrate(structuredClone(client.dehydrate()));
  const Nested = view<Post>()({ byline: { author: { name: true } } });
  const req = { post: { id: '1', view: Nested } };
  const { post } = await restored.request(req, { mode: 'cache-first' });
  await restored.request(req, { mode: 'cache-first' });
  expect(fetch).toHaveBeenCalledTimes(1);
  await rename(restored);
  expect((await restored.readView(Nested, post)).data.byline.author.name).toBe('Grace');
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

test('retains exact paths below a mixed union arm', async () => {
  const { client, fetch, rename } = setup();
  const Owners = view<Post>()({
    results: {
      ...viewFor('Guest', view<Guest>()({ owner: { name: true } })),
      ...viewFor('User', Name),
    },
  });
  const req = { post: { id: '1', view: Owners } };
  const { post } = await client.request(req);
  await client.request(req, { mode: 'cache-first' });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(client.store.dehydrate().coverage)['Post:1']).toContain(
    'results.owner.name',
  );
  await rename();
  expect((await client.readView(Owners, post)).data.results[1]).toMatchObject({
    owner: { name: 'Grace' },
  });
});

test('mixed leaf selections expose the same public identity for an object and an array', async () => {
  const { client, create } = setup();
  const Leaf = view<Post>()({ author: true, team: true });
  const { post } = await client.request({ post: { id: '1', view: Leaf } });
  const identity = { __typename: 'User', id: '2' };
  const check = async (reader = client) => {
    const { author, team } = (await reader.readView(Leaf, post)).data;
    expect(author).toEqual(identity);
    expect(team).toEqual([identity, { __typename: 'Guest' }]);
  };
  await check();
  await client.request(request, { mode: 'network-only' });
  const restored = create();
  restored.hydrate(client.dehydrate());
  await check(restored);
  await check();
});

test('keeps mixed members inline when their ID requires arguments', async () => {
  const { client, post } = setup();
  post.author = { __typename: 'Scoped', name: 'Restricted' };
  const { post: ref } = await client.request(request);
  expect((await client.readView(Detail, ref)).data.author).toEqual(post.author);
});

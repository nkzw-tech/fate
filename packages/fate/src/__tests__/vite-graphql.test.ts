import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildSchema, graphql } from 'graphql';
import { createServer } from 'vite';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { fate } from '../vite.ts';

test.each(['.fate/client.generated.ts', 'types/nested/client.ts'])(
  'bootstraps GraphQL schema types from %s on a clean checkout',
  async (generatedFile) => {
    const root = await mkdtemp(path.join(process.cwd(), 'node_modules/.fate-schema-'));
    let server: Awaited<ReturnType<typeof createServer>> | undefined;
    try {
      await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
      await writeFile(
        path.join(root, 'graphql.ts'),
        `
      import type { GraphQLEntities } from './${generatedFile}';
      export type User = GraphQLEntities['User'];
      export const userDataView = { typeName: 'User', fields: { id: true, username: true } };
      export const Root = { viewer: userDataView };
      export const fateGraphQL = { schema: 'type Query { viewer: User! } type User { id: ID!, username: String! }' };
    `,
      );
      server = await createServer({
        configFile: false,
        logLevel: 'silent',
        plugins: [fate({ generatedFile, module: './graphql.ts', transport: 'graphql' })],
        root,
        server: { middlewareMode: true },
      });
      const resolved = await server.pluginContainer.resolveId('@nkzw/fate/client');
      const loaded = await server.pluginContainer.load(resolved!.id);
      const code = typeof loaded === 'string' ? loaded : loaded?.code;
      const clientSource = await readFile(path.join(root, generatedFile), 'utf8');
      expect(clientSource).toContain('type User = GraphQLEntities["User"]');
      for (const name of [
        'GraphQLInputs',
        'GraphQLFieldArguments',
        'GraphQLTypes',
        'GraphQLEntities',
        'GraphQLResponses',
      ]) {
        expect(clientSource.match(new RegExp(`export type ${name} =`, 'g'))).toHaveLength(1);
      }
      expect(
        (await readdir(path.join(root, path.dirname(generatedFile)))).filter((file) =>
          file.endsWith('.ts'),
        ),
      ).toEqual([path.basename(generatedFile)]);
      expect(code).not.toContain('GraphQLEntities');
      expect(code).not.toContain('buildSchema');
    } finally {
      await server?.close();
      await rm(root, { force: true, recursive: true });
    }
  },
);

const generatedGraphQL = async (
  config: { [key: string]: unknown; schema: string },
  rootValue: Record<string, unknown>,
) => {
  const root = await mkdtemp(path.join(process.cwd(), 'node_modules/.fate-graphql-'));
  const schema = buildSchema(config.schema);
  const queries: Array<string> = [];
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await writeFile(
    path.join(root, 'graphql.ts'),
    `export const fateGraphQL = ${JSON.stringify(config)};`,
  );
  const server = await createServer({
    configFile: false,
    logLevel: 'silent',
    plugins: [fate({ module: './graphql.ts', transport: 'graphql' })],
    resolve: {
      alias: [
        { find: /^@nkzw\/fate$/, replacement: path.resolve(import.meta.dirname, '../index.ts') },
      ],
    },
    root,
    server: { middlewareMode: true },
  });
  onTestFinished(() => server.close());
  const runtime = await server.ssrLoadModule('@nkzw/fate');
  const generated = await server.ssrLoadModule('@nkzw/fate/client');
  const createClient = () =>
    generated.createFateClient({
      fetch: async (_url: string, init: RequestInit) => {
        const { query, variables } = JSON.parse(init.body as string);
        queries.push(query);
        return new Response(
          JSON.stringify(
            await graphql({
              rootValue,
              schema,
              source: query,
              variableValues: variables,
            }),
          ),
        );
      },
      live: false,
      url: '/graphql',
    });

  return { client: createClient(), createClient, queries, runtime };
};

test('generated GraphQL clients refetch by username through configured query roots', async () => {
  const user = { bio: 'Biography', id: 'User-1', username: 'cpojer' };
  const { client, queries, runtime } = await generatedGraphQL(
    {
      nodes: false,
      refetch: { User: { args: { username: { field: 'username' } }, root: 'user' } },
      roots: { user: { type: 'User' }, viewer: { type: 'User' } },
      schema:
        'type Query { viewer: User, user(username: String!): User } type User { id: ID!, username: String!, bio: String! }',
    },
    {
      user: ({ username }: { username: string }) => (username === user.username ? user : null),
      viewer: () => user,
    },
  );
  const Identity = runtime.view()({ id: true });
  const Profile = runtime.view()({ bio: true });
  await client.request({ viewer: { view: Identity } });
  expect(client.store.read('User:1')).toHaveProperty('username', 'cpojer');
  await client.request({ user: { id: '1', view: Profile } });
  expect(client.store.read('User:1')).toHaveProperty('bio', 'Biography');
  expect(queries).toHaveLength(2);
  expect(queries[1]).toContain('user(');
  expect(queries[1]).not.toContain('nodes(');
});

test('reads embedded GraphQL pages alongside normalized lists', async () => {
  const node = {
    id: 'Song-1',
    title: 'Gravity',
    unavailable() {
      throw new Error('Unavailable');
    },
  };
  const songs = vi.fn(({ first }: { first: number }) => ({
    edges: [
      { addedAt: 'Monday', cursor: 'a', node },
      { addedAt: 'Friday', cursor: 'b', node },
      null,
    ].slice(0, first),
    pageInfo: { hasNextPage: first < 3, hasPreviousPage: false },
    totalCount: 3,
  }));
  const { client, createClient, queries, runtime } = await generatedGraphQL(
    {
      roots: { playlist: {}, songStats: { embedded: true, field: 'songs' } },
      schema: `
      type Query { playlist: Playlist!, songs(first: Int!): SongConnection! }
      type Playlist { id: ID!, songs(first: Int!): SongConnection! }
      type SongConnection { totalCount: Int!, edges: [SongEdge], pageInfo: PageInfo! }
      type SongEdge { addedAt: String!, cursor: String!, node: Song }
      type Song { id: ID!, title: String, unavailable: String }
      type PageInfo { hasNextPage: Boolean!, hasPreviousPage: Boolean!, startCursor: String, endCursor: String }
    `,
      types: [{ fields: { songPage: { embedded: true, field: 'songs' } }, type: 'Playlist' }],
    },
    { playlist: { id: 'Playlist-1', songs }, songs },
  );
  const args = { first: 3 };
  const page = {
    args,
    edges: { addedAt: true, node: { title: true } },
    pageInfo: { hasNextPage: true },
  };
  const read = async (selection: Record<string, unknown>) => {
    const view = runtime.view()(selection);
    const { playlist } = await client.request({ playlist: { view } }, { mode: 'network-only' });
    return (await client.readView(view, playlist)).data;
  };
  expect((await read({ songPage: { args, totalCount: true } })).songPage).toEqual({
    totalCount: 3,
  });
  expect(queries[0]).not.toContain('edges');
  const snapshot = await read({ songPage: page });
  expect(snapshot.songPage.edges).toEqual([
    { addedAt: 'Monday', node: { title: 'Gravity' } },
    { addedAt: 'Friday', node: { title: 'Gravity' } },
    null,
  ]);
  expect(client.store.read('Song:1')).toBeUndefined();
  const restored = createClient();
  restored.hydrate(client.dehydrate());
  const view = runtime.view()({ songPage: page });
  const { playlist } = await restored.request({ playlist: { view } }, { mode: 'cache-first' });
  expect((await restored.readView(view, playlist)).data.songPage).toEqual(snapshot.songPage);
  expect(queries).toHaveLength(2);

  const both = await read({
    preview: runtime.alias('songPage', { ...page, args: { first: 1 } }),
    songPage: page,
    songs: { args: { first: 1 }, items: { node: { title: true } } },
  });
  expect(both.songs.items).toHaveLength(1);
  expect(both.preview.edges).toHaveLength(1);
  expect(both.songPage.edges).toHaveLength(3);
  expect(queries).toHaveLength(3);
  expect(songs).toHaveBeenCalledTimes(5);
  expect(await client.request({ songStats: { args, value: { totalCount: true } } })).toEqual({
    songStats: { totalCount: 3 },
  });
  await expect(
    read({ other: runtime.alias('songPage', { args, totalCount: true }), songPage: page }),
  ).rejects.toThrow(/Combine selections/);
  await expect(read({ songPage: { args: { first: 'bad' }, totalCount: true } })).rejects.toThrow(
    /Playlist.songs.first/,
  );
  const partial = await read({
    songPage: {
      args: { first: 1 },
      edges: { addedAt: true, node: { unavailable: runtime.errorBoundary(true) } },
    },
  });
  expect(partial.songPage.edges[0]).toMatchObject({
    addedAt: 'Monday',
    node: {
      unavailable: {
        errors: [{ path: ['songPage', 'edges', 0, 'node', 'unavailable'] }],
        ok: false,
      },
    },
  });
});

test('generates and executes the schema-driven GraphQL client template', async () => {
  const root = await mkdtemp(path.join(process.cwd(), 'node_modules/.fate-graphql-template-'));
  const template = path.resolve(
    import.meta.dirname,
    '../../../create-fate/templates/fate/graphql-client/src/fate',
  );
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
    await mkdir(path.join(root, 'src/fate'), { recursive: true });
    await cp(template, path.join(root, 'src/fate'), { recursive: true });
    const schema = buildSchema(await readFile(path.join(template, 'schema.graphql'), 'utf8'));
    server = await createServer({
      configFile: false,
      logLevel: 'silent',
      plugins: [fate({ module: './src/fate/graphql.ts', transport: 'graphql' })],
      resolve: {
        alias: [
          { find: /^@nkzw\/fate$/, replacement: path.resolve(import.meta.dirname, '../index.ts') },
        ],
      },
      root,
      server: { middlewareMode: true },
    });
    const runtime = await server.ssrLoadModule('@nkzw/fate');
    const generated = await server.ssrLoadModule('@nkzw/fate/client');
    const post = {
      author: { id: 'User-1', name: 'Ada', username: 'ada' },
      id: 'Post-1',
      title: 'First',
    };
    const client = generated.createFateClient({
      fetch: async (_url: string, init: RequestInit) => {
        const { query, variables } = JSON.parse(init.body as string);
        const result = await graphql({
          rootValue: {
            postLike: ({ input }: { input: { id: string } }) => {
              expect(input.id).toBe('Post-1');
              return { ...post, title: 'Liked' };
            },
            posts: ({ first }: { first: number }) => {
              expect(first).toBe(10);
              return {
                edges: [{ cursor: 'first', node: post }],
                pageInfo: {
                  endCursor: 'first',
                  hasNextPage: false,
                  hasPreviousPage: false,
                  startCursor: 'first',
                },
              };
            },
            viewer: () => post.author,
          },
          schema,
          source: query,
          variableValues: variables,
        });
        expect(result.errors).toBeUndefined();
        return new Response(JSON.stringify(result));
      },
      live: false,
      url: '/graphql',
    });
    const UserView = runtime.view()({ name: true });
    const PostView = runtime.view()({ author: UserView, title: true });
    const result = await client.request({
      posts: { args: { first: 10 }, list: PostView },
      viewer: { view: UserView },
    });
    expect(result.posts).toHaveLength(1);
    expect((await client.readView(PostView, result.posts[0])).data.title).toBe('First');
    const liked = await client.mutations.post.like({ input: { id: 'Post-1' }, view: PostView });
    expect(liked).toMatchObject({ error: undefined, result: { id: '1', title: 'Liked' } });
    expect((await client.readView(PostView, result.posts[0])).data.title).toBe('Liked');
    const source = await readFile(path.join(root, '.fate/client.generated.ts'), 'utf8');
    expect(source).not.toContain('readFileSync');
    expect(source).not.toMatch(/import[^;]*src\/fate\/graphql\.ts/);
    expect(source).toContain('GraphQLEntities');
  } finally {
    await server?.close();
    await rm(root, { force: true, recursive: true });
  }
});

test.each(['react-fate', 'vue-fate'] as const)(
  'executes generated value roots and mutations through %s exports',
  async (clientModule) => {
    const root = await mkdtemp(path.join(process.cwd(), 'node_modules/.fate-value-'));
    let server: Awaited<ReturnType<typeof createServer>> | undefined;
    try {
      await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
      await writeFile(
        path.join(root, 'graphql.ts'),
        `export const fateGraphQL = {
        schema: 'type Query { prices: Price! } type Price { amount: Int! } type Mutation { end: Boolean! }',
        roots: { prices: { embedded: true, type: 'Price' } },
        mutations: { end: { entity: '__value__', field: 'end', inputArg: false } },
      };`,
      );
      server = await createServer({
        configFile: false,
        logLevel: 'silent',
        plugins: [fate({ clientModule, module: './graphql.ts', transport: 'graphql' })],
        resolve: {
          alias: [
            {
              find: new RegExp(`^${clientModule}$`),
              replacement: path.resolve(
                import.meta.dirname,
                '../../../',
                clientModule,
                clientModule === 'react-fate' ? 'src/index.tsx' : 'src/index.ts',
              ),
            },
            {
              find: /^@nkzw\/fate$/,
              replacement: path.resolve(import.meta.dirname, '../index.ts'),
            },
          ],
        },
        root,
        server: { middlewareMode: true },
      });
      const generated = await server.ssrLoadModule(`${clientModule}/client`);
      const client = generated.createFateClient({
        fetch: async (_url: string, init: RequestInit) => {
          const mutation = JSON.parse(init.body as string).query.startsWith('mutation');
          return new Response(
            JSON.stringify({
              data: { f1: mutation ? false : { amount: 7 } },
            }),
          );
        },
        live: false,
        url: '/graphql',
      });
      expect(await client.request({ prices: { value: { amount: true } } })).toEqual({
        prices: { amount: 7 },
      });
      expect(await client.mutations.end({ input: {} })).toEqual({
        error: undefined,
        result: false,
      });
    } finally {
      await server?.close();
      await rm(root, { force: true, recursive: true });
    }
  },
);

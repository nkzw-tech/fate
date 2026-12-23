import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildSchema, graphql } from 'graphql';
import {
  build,
  createServer,
  resolveConfig,
  type Plugin,
  type RunnableDevEnvironment,
  type UserConfig,
} from 'vite';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { fate } from '../vite.ts';

const setExampleEnv = () => {
  process.env.BETTER_AUTH_SECRET ??= 'test-secret-with-enough-entropy-for-better-auth';
  process.env.BETTER_AUTH_URL ??= 'http://localhost:9020';
  process.env.CLIENT_DOMAIN ??= 'http://localhost:6001';
  process.env.DATABASE_URL ??= 'postgresql://fate:echo@localhost:5432/fate';
  process.env.VITE_SERVER_URL ??= 'http://localhost:9020';
};

const resolveId = (id: string, clientModule?: '@nkzw/fate' | 'react-fate') => {
  const plugin = fate({
    clientModule,
    module: './server.ts',
  });

  return (plugin.resolveId as (id: string) => string | undefined)(id);
};

const getSsrNoExternal = (clientModule?: '@nkzw/fate' | 'react-fate') => {
  const plugin = fate({
    clientModule,
    module: './server.ts',
  });

  return (plugin.config as (config: UserConfig) => UserConfig)({}).ssr?.noExternal;
};

test('resolves the core client entry to the generated Vite module', () => {
  expect(resolveId('@nkzw/fate/client')).toBe('\0@nkzw/fate/client.ts');
  expect(resolveId('react-fate/client')).toBeUndefined();
});

test('resolves the React client entry to the generated Vite module', () => {
  expect(resolveId('react-fate/client', 'react-fate')).toBe('\0@nkzw/fate/client.ts');
  expect(resolveId('@nkzw/fate/client', 'react-fate')).toBe('\0@nkzw/fate/client.ts');
});

test('runs before Vite resolves package exports', () => {
  expect(
    fate({
      clientModule: 'react-fate',
      module: './server.ts',
    }).enforce,
  ).toBe('pre');
});

test('keeps the generated client runtime inside Vite during SSR', () => {
  expect(getSsrNoExternal()).toEqual(['@nkzw/fate']);
  expect(getSsrNoExternal('react-fate')).toEqual(['@nkzw/fate', 'react-fate']);
});

test('pre-bundles the fate modules void-fate imports alongside fate', () => {
  type ConfigEnvironment = (
    name: string,
    environment: { consumer?: 'client' | 'server'; optimizeDeps?: { exclude?: Array<string> } },
  ) => { optimizeDeps?: { include?: Array<string> } } | undefined;
  const configEnvironment = (transport?: 'trpc' | 'void') =>
    fate({ clientModule: 'react-fate', module: './server.ts', transport })
      .configEnvironment as ConfigEnvironment;

  expect(configEnvironment('void')('client', {})?.optimizeDeps?.include).toEqual([
    'void-fate > @nkzw/fate/persistence',
    'void-fate > @nkzw/fate-indexeddb',
  ]);
  expect(configEnvironment('void')('void_worker', {})?.optimizeDeps?.include).toEqual([
    'void-fate > @nkzw/fate/persistence/server',
  ]);
  expect(
    configEnvironment('void')('void_worker', { optimizeDeps: { exclude: ['@nkzw/fate/server'] } }),
  ).toBeUndefined();
  expect(configEnvironment('trpc')('client', {})).toBeUndefined();
});

test('shares one copy of fate with void-fate in pre-bundled dependencies', async () => {
  setExampleEnv();

  const root = path.resolve(import.meta.dirname, '../../../../example/void');
  const cacheDir = await mkdtemp(path.join(tmpdir(), 'fate-vite-deps-'));
  const server = await createServer({
    cacheDir,
    configFile: false,
    environments: {
      void_worker: { consumer: 'server', optimizeDeps: { include: ['@nkzw/fate/server'] } },
    },
    logLevel: 'silent',
    optimizeDeps: {
      exclude: ['@nkzw/fate/client', 'react-fate/client', 'void-fate/react'],
      include: ['react-fate'],
    },
    plugins: [
      fate({
        clientModule: 'react-fate',
        generatedFile: false,
        module: './src/fate/server.ts',
        transport: 'void',
        tsconfigFile: false,
      }),
    ],
    root,
    server: { middlewareMode: true },
    ssr: { noExternal: ['void-fate'] },
  });

  const getChunkImports = async (directory: string, file: string) =>
    [
      ...(await readFile(path.join(cacheDir, directory, file), 'utf8')).matchAll(
        /from "\.\/([^"]+)"/g,
      ),
    ]
      .map(([, chunk]) => chunk)
      .sort();

  try {
    const importer = path.resolve(root, '../../packages/void-fate/src/react.tsx');
    const persistence = await server.environments.client.pluginContainer.resolveId(
      '@nkzw/fate/persistence',
      importer,
    );
    expect(persistence?.id).toContain(path.join(cacheDir, 'deps'));

    const worker = server.environments.void_worker!.depsOptimizer!;
    await worker.init();
    await worker.scanProcessing;
    await vi.waitFor(() => expect(Object.keys(worker.metadata.optimized)).toHaveLength(2), {
      timeout: 10_000,
    });

    // The server runtime and void-fate's receipts share fate's error classes.
    const serverChunks = await getChunkImports('deps_void_worker', '@nkzw_fate_server.js');
    expect(serverChunks.length).toBeGreaterThan(0);
    expect(
      await getChunkImports('deps_void_worker', 'void-fate_n_@nkzw_fate_persistence_server.js'),
    ).toEqual(expect.arrayContaining(serverChunks));
  } finally {
    await server.close();
    // The optimizer may still be finishing a write to deps_temp after close.
    await rm(cacheDir, { force: true, maxRetries: 3, recursive: true });
  }
});

test('serves the generated client as JavaScript', async () => {
  setExampleEnv();

  const server = await createServer({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      fate({
        clientModule: 'react-fate',
        generatedFile: false,
        module: '@nkzw/fate-server/src/trpc/router.ts',
        tsconfigFile: false,
      }),
    ],
    resolve: { conditions: ['@nkzw/source'] },
    root: path.resolve(import.meta.dirname, '../../../../example/client'),
    server: { middlewareMode: true },
  });

  try {
    const resolved = await server.pluginContainer.resolveId('react-fate/client');
    expect(resolved?.id).toBe('\0@nkzw/fate/client.ts');

    const loaded = await server.pluginContainer.load(resolved!.id);
    const code = typeof loaded === 'string' ? loaded : loaded?.code;

    expect(code).toContain('export const createFateClient');
    expect(code).not.toContain('import type');
    expect(code).not.toContain('declare module');
    expect(code).not.toContain('type RouterInputs');
  } finally {
    await server.close();
  }
});

test('serves the Void generated client with a root-resolved server runtime import', async () => {
  setExampleEnv();

  const server = await createServer({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      fate({
        clientModule: 'react-fate',
        generatedFile: false,
        module: './src/fate/server.ts',
        transport: 'void',
        tsconfigFile: false,
      }),
    ],
    resolve: { conditions: ['@nkzw/source'] },
    root: path.resolve(import.meta.dirname, '../../../../example/void'),
    server: { middlewareMode: true },
  });

  try {
    const resolved = await server.pluginContainer.resolveId('react-fate/client');
    expect(resolved?.id).toBe('\0@nkzw/fate/client.ts');

    const loaded = await server.pluginContainer.load(resolved!.id);
    const code = typeof loaded === 'string' ? loaded : loaded?.code;

    expect(code).toMatch(/import\(["']\/src\/fate\/server\.ts["']\)/);
    expect(code).not.toMatch(/import\(["']\.\/src\/fate\/server\.ts["']\)/);
  } finally {
    await server.close();
  }
});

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
              data: { [mutation ? 'f2' : 'f1']: mutation ? false : { amount: 7 } },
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

test('refreshes the generated client in every environment when the server module changes', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-hot-update-')));
  const serverModule = path.join(root, 'graphql.ts');
  const writeServerModule = (root: string) =>
    writeFile(
      serverModule,
      `export const fateGraphQL = {
        schema: 'type Query { ${root}: Price! } type Price { amount: Int! }',
        roots: { ${root}: { embedded: true, type: 'Price' } },
      };`,
    );
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
    await writeServerModule('prices');
    server = await createServer({
      configFile: false,
      // A custom environment, like the worker environments of `@cloudflare/vite-plugin`.
      environments: { worker: {} },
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
    const environments = ['ssr', 'worker'] as const;
    const runner = (name: (typeof environments)[number]) =>
      (server!.environments[name] as RunnableDevEnvironment).runner;
    const before = new Map<string, unknown>();
    for (const name of environments) {
      before.set(name, await runner(name).import('@nkzw/fate/client'));
    }

    for (const change of ['quotes', 'trades']) {
      await writeServerModule(change);
      server.watcher.emit('change', serverModule);

      for (const name of environments) {
        await vi.waitFor(async () => {
          const generated = await runner(name).import('@nkzw/fate/client');
          expect(generated).not.toBe(before.get(name));
          before.set(name, generated);
        });
        const code = (await server.environments[name].transformRequest('@nkzw/fate/client'))?.code;
        expect(code).toContain(change);
      }
    }
  } finally {
    await server?.close();
    await rm(root, { force: true, recursive: true });
  }
});

const virtualEnvModule = 'virtual:app-env';
const resolvedVirtualEnvModule = `\0${virtualEnvModule}`;
const virtualEnvPlugin: Plugin = {
  load: (id) => (id === resolvedVirtualEnvModule ? `export const env = { DB: 'db' };` : undefined),
  name: 'app-env',
  resolveId: (id) => (id === virtualEnvModule ? resolvedVirtualEnvModule : undefined),
};

const createVirtualImportApp = async (root: string, plugins: Array<Plugin>) => {
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await writeFile(
    path.join(root, 'graphql.ts'),
    `import { env } from '${virtualEnvModule}';
    export const getDatabase = () => env.DB;
    export const fateGraphQL = {
      schema: 'type Query { prices: Price! } type Price { amount: Int! }',
      roots: { prices: { embedded: true, type: 'Price' } },
    };`,
  );
  return createServer({
    configFile: false,
    environments: { worker: {} },
    logLevel: 'silent',
    plugins: [virtualEnvPlugin, ...plugins],
    resolve: {
      alias: [
        { find: /^@nkzw\/fate$/, replacement: path.resolve(import.meta.dirname, '../index.ts') },
      ],
    },
    root,
    server: { middlewareMode: true },
  });
};

test('loads a server module with plugin-resolved imports in the app environments', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-virtual-import-')));
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    server = await createVirtualImportApp(root, []);
    const worker = (server.environments.worker as RunnableDevEnvironment).runner;
    expect((await worker.import('/graphql.ts')).getDatabase()).toBe('db');
  } finally {
    await server?.close();
    await rm(root, { force: true, recursive: true });
  }
});

test('generates the client from a server module with plugin-resolved imports', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-virtual-import-')));
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    const declaration = path.join(root, '.fate/client.d.ts');
    await mkdir(path.dirname(declaration));
    await writeFile(declaration, 'export type AppId = string;');
    server = await createVirtualImportApp(root, [
      fate({ module: './graphql.ts', transport: 'graphql' }),
    ]);
    const worker = (server.environments.worker as RunnableDevEnvironment).runner;
    const generated = await worker.import('@nkzw/fate/client');
    expect(generated.createFateClient).toBeTypeOf('function');
    expect(await readFile(path.join(root, '.fate/client.generated.ts'), 'utf8')).toContain(
      'prices',
    );
    expect(await readFile(declaration, 'utf8')).toBe('export type AppId = string;');
  } finally {
    await server?.close();
    await rm(root, { force: true, recursive: true });
  }
});

test('build codegen uses the app plugin without restarting it', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-virtual-build-')));
  const start = vi.fn();
  const configured = vi.fn();
  try {
    await writeFile(path.join(root, 'entry.ts'), 'export const main = true;');
    await writeFile(
      path.join(root, 'graphql.ts'),
      `import { env } from 'virtual:app-env';
      export const fateGraphQL = {
        schema: 'type Query { ' + env.DB + ': Price! } type Price { amount: Int! }',
        roots: { [env.DB]: { embedded:true,type:'Price' } },
      };`,
    );
    await build({
      build: {
        lib: { entry: path.join(root, 'entry.ts'), fileName: 'app', formats: ['es'] },
        write: false,
      },
      configFile: false,
      logLevel: 'silent',
      plugins: [
        fate({ module: './graphql.ts', transport: 'graphql' }),
        {
          ...virtualEnvPlugin,
          applyToEnvironment: (environment) => environment.config.consumer === 'client',
          load: (id) =>
            id === resolvedVirtualEnvModule ? "throw new Error('client-only module')" : undefined,
          name: 'client-only-env',
        },
        [Promise.resolve({ ...virtualEnvPlugin, buildStart: start, configResolved: configured })],
      ],
      root,
    });
    expect(await readFile(path.join(root, '.fate/client.generated.ts'), 'utf8')).toContain('db');
    expect(start).toHaveBeenCalledOnce();
    expect(configured).toHaveBeenCalledOnce();
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

const generateWithImport = async (source: string, plugins: Array<Plugin> = []) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-platform-')));
  try {
    await writeFile(path.join(root, 'bindings.ts'), source);
    await writeFile(
      path.join(root, 'graphql.ts'),
      `
      export * from './bindings.ts';
      export const fateGraphQL = {
        schema: 'type Query { prices: Price! } type Price { amount: Int! }',
        roots: { prices: { embedded: true, type: 'Price' } },
      };`,
    );
    const plugin = fate({ module: './graphql.ts', transport: 'graphql' });
    // Like 'fate generate', load the plugin without starting a dev server.
    await resolveConfig(
      { configFile: false, logLevel: 'silent', plugins: [plugin, ...plugins], root },
      'serve',
    );
    const load = plugin.load as (id: string) => Promise<unknown>;
    await load('\0@nkzw/fate/client.ts');
    return await readFile(path.join(root, '.fate/client.generated.ts'), 'utf8');
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

test('codegen uses the module hooks returned for the SSR environment', async () => {
  const generated = await generateWithImport(
    `import { env } from 'virtual:app-env';
    if (env.DB !== 'db') throw new Error('Wrong environment');`,
    [
      {
        applyToEnvironment: (environment) => environment.name === 'ssr' && virtualEnvPlugin,
        name: 'app-environments',
      },
    ],
  );
  expect(generated).toContain('prices');
});

test('codegen allows static Workers imports used inside handlers', async () => {
  const generated = await generateWithImport(`
    import { env, waitUntil } from 'cloudflare:workers';
    export const handle = () => waitUntil(env.DB.exec('SELECT 1'));
  `);
  expect(generated).toContain('prices');
  expect(generated).not.toContain('cloudflare:workers');
});

test('codegen preserves the fallback for an optional Workers import', async () => {
  const generated = await generateWithImport(`
    const workers = await import('cloudflare:workers').catch(() => null);
    export const db = workers?.env.DB;
  `);
  expect(generated).toContain('prices');
});

test('codegen fails if module initialization needs a live binding', async () => {
  await expect(
    generateWithImport(`
    import { env } from 'cloudflare:workers';
    export const db = env.DB;
  `),
  ).rejects.toThrow(/cloudflare:workers.*request handler/);
});

test('codegen honors an app-provided Workers module', async () => {
  const generated = await generateWithImport(
    `
    import { env } from 'cloudflare:workers';
    if (env.DB !== 'db') throw new Error('Wrong module');
  `,
    [
      {
        ...virtualEnvPlugin,
        resolveId: (id) => (id === 'cloudflare:workers' ? resolvedVirtualEnvModule : undefined),
      },
    ],
  );
  expect(generated).toContain('prices');
});

test('codegen still rejects unresolved imports', async () => {
  await expect(generateWithImport("import 'virtual:typo';")).rejects.toThrow(/virtual:typo/);
});

// Like a localization compiler's Vite plugin (for example fbtee), an app plugin
// rewrites marker calls at build time. The runtime marker throws, so code that
// skipped the compiler fails as soon as it runs.
const compiledSource = `
  const compileMe = (text) => {
    throw new Error('Not compiled: ' + text);
  };
  export const label = compileMe('hello');
  if (label !== 'compiled:hello') throw new Error('Wrong label: ' + label);
`;
const compileMarkers = (code: string) =>
  code.includes('compileMe(')
    ? code.replaceAll(/compileMe\((['"])(.*?)\1\)/g, (_, _quote, text) =>
        JSON.stringify(`compiled:${text}`),
      )
    : undefined;

test('codegen applies app plugins that compile source in transform', async () => {
  const generated = await generateWithImport(compiledSource, [
    {
      applyToEnvironment: (environment) => environment.config.consumer === 'client',
      name: 'client-compiler',
      transform() {
        throw new Error('Unexpected client transform');
      },
    },
    {
      name: 'app-compiler',
      transform: { filter: { id: /bindings\.ts$/ }, handler: compileMarkers },
    },
  ]);
  expect(generated).toContain('prices');
});

test('codegen keeps the transform hook of app plugins that also resolve modules', async () => {
  // The compiler serves its own runtime, so codegen keeps the plugin for its
  // resolveId and load hooks. Only its transform compiles the marker.
  const runtimeModule = 'virtual:compiler-runtime';
  const generated = await generateWithImport(
    `import { compileMe } from '${runtimeModule}';
    export const label = compileMe('hello');
    if (label !== 'compiled:hello') throw new Error('Wrong label: ' + label);`,
    [
      {
        load: (id) =>
          id === `\0${runtimeModule}`
            ? `export const compileMe = (text) => {
                throw new Error('Not compiled: ' + text);
              };`
            : undefined,
        name: 'app-compiler',
        resolveId: (id) => (id === runtimeModule ? `\0${runtimeModule}` : undefined),
        transform: compileMarkers,
      },
    ],
  );
  expect(generated).toContain('prices');
});

test('codegen applies app plugins that compile source in load', async () => {
  const generated = await generateWithImport(compiledSource, [
    {
      load: async (id) =>
        id.endsWith('/bindings.ts') ? compileMarkers(await readFile(id, 'utf8')) : undefined,
      name: 'app-compiler',
    },
  ]);
  expect(generated).toContain('prices');
});

// A server module that imports a package installed as a copy in node_modules
// whose JavaScript entry loads TypeScript source, like a workspace package
// installed with `file:`. The app lists it in `ssr.noExternal`, using a RegExp,
// so its SSR transforms the package instead of handing it to Node.
const createNoExternalApp = async (root: string, plugins: Array<Plugin>) => {
  const sharedPackage = path.join(root, 'node_modules/@acme/shared');
  await mkdir(path.join(sharedPackage, 'src'), { recursive: true });
  await writeFile(
    path.join(sharedPackage, 'package.json'),
    JSON.stringify({ exports: './index.js', name: '@acme/shared', type: 'module' }),
  );
  await writeFile(path.join(sharedPackage, 'index.js'), `export * from './src/format.ts';`);
  await writeFile(
    path.join(sharedPackage, 'src/format.ts'),
    'export const formatPrice = (amount: number): string => `$${amount}`;',
  );
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await writeFile(
    path.join(root, 'graphql.ts'),
    `import { formatPrice } from '@acme/shared';
    export const format = formatPrice;
    export const fateGraphQL = {
      schema: 'type Query { prices: Price! } type Price { amount: Int! }',
      roots: { prices: { embedded: true, type: 'Price' } },
    };`,
  );
  return createServer({
    configFile: false,
    logLevel: 'silent',
    plugins,
    resolve: {
      alias: [
        { find: /^@nkzw\/fate$/, replacement: path.resolve(import.meta.dirname, '../index.ts') },
      ],
    },
    root,
    server: { middlewareMode: true },
    ssr: { noExternal: [/^@acme\//] },
  });
};

test('loads a server module with a noExternal TypeScript package in SSR', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-no-external-')));
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    server = await createNoExternalApp(root, []);
    const ssr = (server.environments.ssr as RunnableDevEnvironment).runner;
    expect((await ssr.import('/graphql.ts')).format(7)).toBe('$7');
  } finally {
    await server?.close();
    await rm(root, { force: true, recursive: true });
  }
});

// Without the SSR exclusion, Node refuses to strip types under node_modules.
test('generates the client from a server module with a noExternal TypeScript package', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-no-external-')));
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    server = await createNoExternalApp(root, [
      fate({ module: './graphql.ts', transport: 'graphql' }),
    ]);
    const ssr = (server.environments.ssr as RunnableDevEnvironment).runner;
    const generated = await ssr.import('@nkzw/fate/client');
    expect(generated.createFateClient).toBeTypeOf('function');
    expect(await readFile(path.join(root, '.fate/client.generated.ts'), 'utf8')).toContain(
      'prices',
    );
  } finally {
    await server?.close();
    await rm(root, { force: true, recursive: true });
  }
});

test('client generation keeps the app SSR rules when a test runner inlines all dependencies', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-no-external-')));
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    const dependency = path.join(root, 'node_modules/commonjs');
    await mkdir(dependency, { recursive: true });
    await writeFile(path.join(dependency, 'package.json'), '{"exports":"./index.cjs"}');
    await writeFile(path.join(dependency, 'index.cjs'), "require('node:path');");
    await writeFile(
      path.join(root, 'server.ts'),
      "import 'commonjs'; export * from './graphql.ts';",
    );
    server = await createNoExternalApp(root, [
      fate({ module: './server.ts', transport: 'graphql' }),
      {
        configEnvironment: {
          handler: (name) => (name === 'ssr' ? { resolve: { noExternal: true } } : undefined),
          order: 'post',
        },
        name: 'test-runner',
      },
    ]);
    expect(server.config.ssr.noExternal).toBe(true);
    expect(await readFile(path.join(root, '.fate/client.generated.ts'), 'utf8')).toContain(
      'prices',
    );
  } finally {
    await server?.close();
    await rm(root, { force: true, recursive: true });
  }
});

test('registers the page prefetch context only for React with the Void transport', () => {
  const module = './server.ts';
  const plugin = fate({ clientModule: 'react-fate', module, transport: 'void' });
  const root = path.resolve(import.meta.dirname, '../../../../example/void');
  (plugin.config as (options: { root: string }) => unknown)({ root });
  expect(plugin.api?.voidPrefetchContext).toBe('void-fate/prefetch-context');
  expect(fate({ clientModule: 'react-fate', module }).api?.voidPrefetchContext).toBeUndefined();
  expect(
    fate({ clientModule: 'vue-fate', module, transport: 'void' }).api?.voidPrefetchContext,
  ).toBeUndefined();
});

test('does not register a missing prefetch entry with an older void-fate adapter', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fate-old-adapter-'));
  try {
    const dir = path.join(root, 'node_modules/void-fate');
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ exports: { './react': './lib/react.mjs' }, name: 'void-fate' }),
    );
    const plugin = fate({ clientModule: 'react-fate', module: './server.ts', transport: 'void' });
    (plugin.config as (options: { root: string }) => unknown)({ root });
    expect(plugin.api?.voidPrefetchContext).toBeUndefined();
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer, type RunnableDevEnvironment, type UserConfig } from 'vite';
import { expect, test, vi } from 'vite-plus/test';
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
    server: { middlewareMode: true, watch: null },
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
    optimizeDeps: { exclude: ['@nkzw/fate'], noDiscovery: true },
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
    server: { middlewareMode: true, watch: null },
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
    optimizeDeps: { exclude: ['@nkzw/fate'], noDiscovery: true },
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
    server: { middlewareMode: true, watch: null },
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

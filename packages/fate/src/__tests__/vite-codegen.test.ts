import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build, createServer, resolveConfig, type Plugin, type RunnableDevEnvironment } from 'vite';
import { expect, test, vi } from 'vite-plus/test';
import { createGraphQLArgumentSchema } from '../codegen/graphql.ts';
import { createPersistence } from '../persistence.ts';
import { sortObjectKeys } from '../sortObjectKeys.ts';
import { fate } from '../vite.ts';
import { memoryStorage } from './persistenceStorage.ts';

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
      schema: 'type Query { prices: Price! } type Price { tax(rate: Int): Int amount: Int! toString: String }',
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

test('generated clients share hydration snapshots and keep the 3.8 persistence scope', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-scope-')));
  const moduleName = './graphql.ts';
  const server = await createVirtualImportApp(root, [
    fate({ module: moduleName, transport: 'graphql' }),
  ]);
  try {
    const worker = (server.environments.worker as RunnableDevEnvironment).runner;
    const { createFateClient } = await worker.import('@nkzw/fate/client');
    const { fateGraphQL } = await worker.import('/graphql.ts');
    const argumentSchema = createGraphQLArgumentSchema(fateGraphQL.schema);
    const legacy = JSON.stringify(
      sortObjectKeys({ moduleName, roots: { argumentSchema, roots: {} }, types: [] }),
    );
    const snapshot = createFateClient({ url: '/graphql' }).dehydrate();
    expect(snapshot.scope).toBe('sha256:' + createHash('sha256').update(legacy).digest('hex'));
    const client = createFateClient({
      persistence: createPersistence({ key: 'shop', storage: memoryStorage() }),
      url: '/graphql',
    });
    await client.persistence.ready;
    client.hydrate(snapshot);
    expect(client.getPersistenceScope()).toBe(legacy);
    client.persistence.dispose();
  } finally {
    await server.close();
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

test('Void loaders and the layout use the same typed client state on fresh clients', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-client-state-')));
  const repo = path.resolve(import.meta.dirname, '../../../..');
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    await symlink(
      path.join(repo, 'example/void/node_modules'),
      path.join(root, 'node_modules'),
      'junction',
    );
    await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
    await writeFile(
      path.join(root, 'server.ts'),
      `
      import { createFateServer } from '@nkzw/fate/server';
      export const Root = {};
      export const fate = createFateServer({
        roots: Root, sources: { registry: new Map(), getSource() { throw new Error(); } },
      });
    `,
    );
    await writeFile(
      path.join(root, 'state.ts'),
      `
      import { type ClientMutationBuilder, clientSchema, dataView } from 'react-fate';
      import type { ClientMutations, ClientRoots } from 'react-fate/client';
      const schema = clientSchema({
        roots: { draft: { id: 'main', type: 'Draft' } },
        types: { Draft: {
          defaults: (id) => ({ body: '', id }),
          view: dataView<{ body: string; id: string }>('Draft')({ body: true, id: true }),
        } },
      });
      type Builder = ClientMutationBuilder<ClientRoots, ClientMutations, typeof schema>;
      export const fateOptions = {
        clientSchema: schema,
        clientMutations: ({ mutation }: Builder) => ({
          save: mutation('Draft', { resolve: ({ store }) => store.update('Draft', 'main', { body: 'saved' }) }),
        }),
      };
    `,
    );
    await writeFile(
      path.join(root, 'loader.ts'),
      `
      import { createFateClient } from 'react-fate/client';
      import { prefetch, prefetchPage } from 'void-fate/server';
      import { fateOptions } from './state.ts';
      export const layout = createFateClient();
      export const load = () => prefetchPage({}, client => client.mutations.save());
      export const override = () => prefetch(client => client.mutations.save(), fateOptions);
      // @ts-expect-error A replacement must include the mutations used by the app.
      export const invalid = () => prefetch(client => client.mutations.save(), { clientSchema: fateOptions.clientSchema });
      // @ts-expect-error A loader should only see declared mutations.
      export const unknown = () => prefetch(client => client.mutations.remove());
    `,
    );
    server = await createServer({
      configFile: false,
      logLevel: 'silent',
      plugins: [
        fate({
          clientModule: 'react-fate',
          clientSchema: './state.ts',
          module: './server.ts',
          transport: 'void',
        }),
      ],
      root,
      server: { middlewareMode: true, watch: null },
      ssr: { noExternal: ['void-fate'] },
    });
    const { runner } = server.environments.ssr as RunnableDevEnvironment;
    const { layout, load, override } = await runner.import('/loader.ts');
    const { snapshot } = await load();
    expect(snapshot.scope).toContain('|client:');
    expect((await override()).snapshot.scope).toEqual(snapshot.scope);
    expect(layout.store.read('Draft:main')?.body).toBe('');
    layout.hydrate(snapshot);
    expect(layout.store.read('Draft:main')?.body).toBe('saved');
    execFileSync(
      process.execPath,
      [
        path.join(repo, 'node_modules/tsrs/bin/tsrs'),
        '--ignoreConfig',
        '--noEmit',
        '--strict',
        '--exactOptionalPropertyTypes',
        '--skipLibCheck',
        '--allowImportingTsExtensions',
        '--types',
        'vite/client',
        '--module',
        'esnext',
        '--moduleResolution',
        'bundler',
        'loader.ts',
        '.fate/client.generated.ts',
      ],
      { cwd: root, stdio: 'inherit' },
    );
  } finally {
    await server?.close();
    await rm(root, { force: true, recursive: true });
  }
});

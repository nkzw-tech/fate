import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { fate } from '../vite.ts';

const mapping = (root: string) => `export const fateGraphQL = {
  schema: 'type Query { ${root}: Price! } type Price { amount: Int! }',
  roots: { ${root}: { embedded: true, type: 'Price' } },
};`;

const importMapping = `export { fateGraphQL } from './mapping.ts';`;
const syntaxError = 'export const fateGraphQL = ;';

/** Starts a dev server whose generated client has a `prices` root. */
const createApp = async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-recovery-')));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await writeFile(path.join(root, 'server.ts'), mapping('prices'));

  const onUpdate = vi.fn();
  const server = await createServer({
    configFile: false,
    logLevel: 'silent',
    plugins: [fate({ module: './server.ts', transport: 'graphql' })],
    resolve: {
      alias: [
        { find: /^@nkzw\/fate$/, replacement: path.resolve(import.meta.dirname, '../index.ts') },
      ],
    },
    root,
    server: {
      // Vite calls this once every plugin has handled a file change.
      hotUpdateEnvironments: async (server, hmr) => {
        await Promise.all(Object.values(server.environments).map(hmr));
        onUpdate();
      },
      middlewareMode: true,
      watch: null,
    },
  });
  onTestFinished(() => server.close());

  const expectRoot = async (name: string) => {
    const client = await server.environments.ssr.transformRequest('@nkzw/fate/client');
    expect(client?.code).toContain(name);
    expect(await readFile(path.join(root, '.fate/client.generated.ts'), 'utf8')).toContain(name);
  };
  await expectRoot('prices');

  return {
    expectRoot,
    save: async (name: string, source: string, event: 'add' | 'change' = 'change') => {
      const file = path.join(root, name);
      await writeFile(file, source);
      onUpdate.mockClear();
      server.watcher.emit(event, file);
      await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledOnce(), 20_000);
    },
  };
};

test('refreshes the client after fixing an error in the server module', async () => {
  const { expectRoot, save } = await createApp();

  await save('server.ts', syntaxError);
  await expectRoot('prices');

  await save('server.ts', mapping('trades'));
  await vi.waitFor(() => expectRoot('trades'));
}, 30_000);

test.fails('refreshes the client after fixing an error in a newly imported file', async () => {
  const { expectRoot, save } = await createApp();

  await save('mapping.ts', syntaxError, 'add');
  await save('server.ts', importMapping);
  await expectRoot('prices');

  await save('mapping.ts', mapping('trades'));
  await vi.waitFor(() => expectRoot('trades'));
}, 30_000);

test.fails('refreshes the client after creating a file the server module already imports', async () => {
  const { expectRoot, save } = await createApp();

  await save('server.ts', importMapping);
  await expectRoot('prices');

  await save('mapping.ts', mapping('trades'), 'add');
  await vi.waitFor(() => expectRoot('trades'));
}, 30_000);

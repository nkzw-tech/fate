import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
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
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-recovery-')));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  const root = path.join(directory, 'app');
  await mkdir(root);
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await writeFile(path.join(root, 'server.ts'), mapping('prices'));

  const onUpdate = vi.fn();
  const server = await createServer({
    configFile: false,
    logLevel: 'silent',
    plugins: [fate({ module: './server.ts', transport: 'graphql' })],
    resolve: {
      alias: [
        { find: '@src', replacement: root },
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
    directory,
    expectRoot,
    save: async (name: string, source: string, event: 'add' | 'change' = 'change') => {
      const file = path.join(root, name);
      await writeFile(file, source);
      onUpdate.mockClear();
      server.watcher.emit(event, file);
      await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledOnce(), 20_000);
    },
    watch: vi.spyOn(server.watcher, 'add'),
  };
};

test('refreshes the client after fixing an error in the server module', async () => {
  const { expectRoot, save } = await createApp();

  await save('server.ts', syntaxError);
  await expectRoot('prices');

  await save('server.ts', mapping('trades'));
  await vi.waitFor(() => expectRoot('trades'));
}, 30_000);

test('refreshes the client after fixing an error in a newly imported file', async () => {
  const { expectRoot, save } = await createApp();

  await save('mapping.ts', syntaxError, 'add');
  await save('server.ts', importMapping);
  await expectRoot('prices');

  await save('mapping.ts', mapping('trades'));
  await vi.waitFor(() => expectRoot('trades'));
}, 30_000);

test('refreshes the client after creating a file the server module already imports', async () => {
  const { expectRoot, save } = await createApp();

  await save('server.ts', importMapping);
  await expectRoot('prices');

  await save('mapping.ts', mapping('trades'), 'add');
  await vi.waitFor(() => expectRoot('trades'));
}, 30_000);

test('watches missing imports outside the root only until the client recovers', async () => {
  const { directory, expectRoot, save, watch } = await createApp();
  await save('server.ts', "export * from '../mapping';");
  expect(watch).toHaveBeenCalledWith(expect.arrayContaining([path.join(directory, 'mapping.ts')]));
  expect(watch).not.toHaveBeenCalledWith(expect.arrayContaining([directory]));

  await save('../mapping.ts', mapping('trades'), 'add');
  await vi.waitFor(() => expectRoot('trades'));
  watch.mockClear();
  await save('../other.ts', syntaxError, 'add');
  expect(watch).not.toHaveBeenCalledWith(
    expect.arrayContaining([path.join(directory, 'mapping.ts')]),
  );
}, 30_000);

test('resolves missing root-relative imports inside the Vite project', async () => {
  const { directory, expectRoot, save, watch } = await createApp();
  await save('server.ts', "export * from '/mapping.ts';");
  expect(watch).toHaveBeenCalledWith(
    expect.arrayContaining([path.join(directory, 'app/mapping.ts')]),
  );
  expect(watch).not.toHaveBeenCalledWith(expect.arrayContaining(['/']));
  await save('mapping.ts', mapping('trades'), 'add');
  await vi.waitFor(() => expectRoot('trades'));
}, 30_000);

test.each([
  ['@src/mapping', 'mapping.ts'],
  ['./mapping.js', 'mapping.ts'],
  ['./mapping.graphql', 'mapping.graphql.ts'],
])(
  'recovers after creating the source for %s',
  async (specifier, file) => {
    const { expectRoot, save } = await createApp();
    await save('server.ts', `export * from '${specifier}';`);
    await save(file, mapping('trades'), 'add');
    await vi.waitFor(() => expectRoot('trades'));
  },
  30_000,
);

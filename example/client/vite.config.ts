import { join } from 'node:path';
import { fateDevtools } from '@nkzw/fate-devtools/vite';
import { voidReact } from '@void/react/plugin';
import dotenv from 'dotenv';
import { fate } from 'react-fate/vite';
import type { PluginOption } from 'vite-plus';
import { defineConfig, lazyPlugins } from 'vite-plus';
import { voidPlugin } from 'void';

const root = import.meta.dirname;
const isDevelopment = process.env.NODE_ENV === 'development' || process.env.DEV;

dotenv.config({
  path: join(root, '../server-prisma', isDevelopment ? '.env' : '.prod.env'),
  quiet: true,
});

if (!process.env.VITE_SERVER_URL) {
  throw new Error(`client-build, vite.config: 'VITE_SERVER_URL' is missing.`);
}

const lazyClientPlugins = (): Array<PluginOption> => [
  voidPlugin() as PluginOption,
  voidReact({ react: { compiler: true } }) as PluginOption,
];

export default defineConfig({
  build: { outDir: join(root, '../dist/client') },
  cacheDir: join(root, 'node_modules/.vite/default'),
  devtools: { apply: 'serve' },
  plugins: [
    ...(lazyPlugins(lazyClientPlugins) ?? []),
    fate({
      module: '@nkzw/fate-server/src/trpc/router.ts',
      transport: process.env.VITE_FATE_TRANSPORT === 'native' ? 'native' : 'trpc',
    }),
    fateDevtools(),
  ],
  resolve: { conditions: ['@nkzw/source'] },
  run: {
    tasks: {
      'prepare:void': {
        cache: {
          input: [{ auto: true }, '!.', '!.void', '!.void/**'],
          // Keep local databases and dev server state out of the task cache.
          output: ['.void/*.ts', '.void/*.json'],
        },
        command: 'void prepare',
      },
    },
  },
  server: { port: 6001 },
});

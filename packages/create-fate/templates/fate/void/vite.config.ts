import nkzw from '@nkzw/oxlint-config/vite-plus/with-sorting';
import fbtee from '@nkzw/vite-plugin-fbtee';
import react from '@vitejs/plugin-react';
import { voidReact } from '@void/react/plugin';
import { fate } from 'react-fate/vite';
import { defineConfig, lazyPlugins } from 'vite-plus';
import { voidPlugin } from 'void';

const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST;

export default defineConfig({
  environments: {
    void_worker: {
      optimizeDeps: {
        exclude: [
          '@nkzw/fate/client',
          // Keep the adapter and server on the same module instance for computed fields.
          '@nkzw/fate/server',
          '@nkzw/fate/server/drizzle',
          'react-fate/client',
          'void-fate/react',
          'void-fate/server',
        ],
      },
    },
  },
  fmt: {
    experimentalSortImports: {
      newlinesBetween: false,
    },
    experimentalSortPackageJson: {
      sortScripts: true,
    },
    ignorePatterns: [
      '**/.cloudflare/**',
      '.fate/',
      '.void/',
      '.void-wrangler.jsonc',
      'dist/',
      'node_modules/',
      'pnpm-lock.yaml',
    ],
    singleQuote: true,
  },
  lint: {
    extends: [nkzw],
    ignorePatterns: [
      '**/.cloudflare/**',
      '.fate',
      '.void',
      '.void-wrangler.jsonc',
      'dist',
      'node_modules',
      'vite.config.ts.timestamp-*',
    ],
    options: { typeCheck: true },
    overrides: [
      {
        files: ['db/seed.ts', 'src/fate/__tests__/**'],
        rules: {
          'no-console': 'off',
        },
      },
    ],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  optimizeDeps: {
    exclude: ['@nkzw/fate/client', 'react-fate/client', 'void-fate/react'],
  },
  plugins: [
    ...(lazyPlugins(() => [
      fbtee(),
      ...(isTest
        ? [react({ compiler: true })]
        : [voidPlugin(), voidReact({ react: { compiler: true } })]),
    ]) ?? []),
    fate({
      module: './src/fate/server.ts',
      transport: 'void',
    }),
  ],
  server: { port: 6001 },
  ssr: { noExternal: ['void-fate'] },
  staged: {
    '*': 'vp check --fix',
  },
});

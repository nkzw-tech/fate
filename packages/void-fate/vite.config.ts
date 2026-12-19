import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: { dts: { generator: 'tsrs' } },
  run: {
    tasks: {
      build: {
        cache: {
          // Ignore the package listing so deleting lib still allows cache restoration.
          input: [{ auto: true }, '!.', '!lib', '!lib/**'],
          output: ['lib/**'],
        },
        command:
          'vp pack --tsconfig tsconfig.json -d lib --target=node24 src/index.ts src/persistence.ts src/prefetch-context.ts src/react.tsx src/server.ts src/schema-d1.ts src/schema-pg.ts src/schema-mysql.ts',
      },
    },
  },
});

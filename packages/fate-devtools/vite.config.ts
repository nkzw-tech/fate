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
        command: [
          'vp pack --tsconfig tsconfig.json -d lib --target=es2022 src/index.ts src/react.tsx src/vite.ts',
          'vp build --config panel/vite.config.ts',
        ],
      },
    },
  },
});

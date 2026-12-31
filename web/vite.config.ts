import { readFileSync } from 'node:fs';
import { voidReact } from '@void/react/plugin';
import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';

export default defineConfig({
  define: {
    'import.meta.env.FATE_VERSION': JSON.stringify(
      JSON.parse(readFileSync(new URL('../packages/fate/package.json', import.meta.url), 'utf8'))
        .version,
    ),
  },
  optimizeDeps: { include: ['@nkzw/design/markdown', 'react/compiler-runtime'] },
  plugins: [voidPlugin(), voidReact()],
  publicDir: '../public',
  resolve: { dedupe: ['react', 'react-dom'] },
});

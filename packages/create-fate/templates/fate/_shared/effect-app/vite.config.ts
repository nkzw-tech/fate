/* __FATE_IMPORT__ */
import nkzw from '@nkzw/oxlint-config/vite-plus/with-sorting';
/* __DOTENV_IMPORT__ */
import { defineConfig } from 'vite-plus';
/* __VOID_IMPORT__ */

/* __ENV_CONFIG__ */
export default defineConfig({
  fmt: {
    experimentalSortImports: { newlinesBetween: false },
    ignorePatterns: [
      '.cloudflare/',
      '.fate/',
      '.void/',
      '.void-wrangler.jsonc',
      'dist/',
      'pnpm-lock.yaml',
    ],
    singleQuote: true,
  },
  lint: {
    extends: [nkzw],
    ignorePatterns: ['.cloudflare', '.fate', '.void', 'dist'],
    options: { typeCheck: true },
    overrides: [{ files: ['db/seed.ts'], rules: { 'no-console': 'off' } }],
  },
  plugins: [/* __PLUGINS__ */],
  server: { port: __PORT__ },
  test: { passWithNoTests: true },
});

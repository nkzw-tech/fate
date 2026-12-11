import nkzw from '@nkzw/oxlint-config/vite-plus/with-sorting';
import { voidVue } from '@void/vue/plugin';
import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';

export default defineConfig({
  fmt: { ignorePatterns: ['.void/', 'dist/', 'pnpm-lock.yaml'], singleQuote: true },
  lint: {
    extends: [nkzw],
    ignorePatterns: ['.void/', 'dist/'],
    options: { typeCheck: true },
  },
  plugins: [voidPlugin(), voidVue()],
});

import { fate } from '@nkzw/fate/vite';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  plugins: [
    fate({
      generatedFile: false,
      graph: { mutations: ['user.rename'], name: 'directory', types: './server.ts' },
      module: './server.ts',
      transport: 'native',
    }),
  ],
});

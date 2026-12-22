import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  plugins: [
    fate({ module: './blog/server.ts', transport: 'native' }),
    {
      async configureServer(server) {
        const { start } = await import('./dev.ts');
        await start(server);
      },
      name: 'graph-servers',
    },
  ],
  server: { port: 6011, strictPort: true },
});

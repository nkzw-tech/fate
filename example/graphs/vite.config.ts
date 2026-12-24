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
  run: {
    tasks: {
      'directory:generate': {
        cache: {
          input: [{ auto: true }, '!directory', '!directory/.fate', '!directory/.fate/**'],
          output: ['directory/.fate/**'],
        },
        command: 'fate generate',
        cwd: 'directory',
      },
      'fate:generate': {
        cache: {
          input: [{ auto: true }, '!.', '!.fate', '!.fate/**'],
          output: ['.fate/**'],
        },
        command: 'fate generate',
        dependsOn: ['directory:generate'],
      },
    },
  },
  server: { port: 6011, strictPort: true },
});

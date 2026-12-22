import { once } from 'node:events';
import { getRequestListener, serve } from '@hono/node-server';
import type { ViteDevServer } from 'vite';
import { fate as blog } from './blog/server.ts';
import { fate as directory } from './directory/server.ts';

export async function startDirectory() {
  // Every visitor to this local demo is Ada. In production, use the signed-in
  // viewer's own Directory token for each request.
  const token = crypto.randomUUID();
  const owner = serve({
    fetch: (request) => directory.handleRequest(request, token),
    hostname: '127.0.0.1',
    port: 0,
  });
  await once(owner, 'listening');
  const address = owner.address();
  if (!address || typeof address === 'string') {
    throw new Error('Directory failed to start.');
  }
  const directoryUrl = 'http://127.0.0.1:' + address.port + '/fate';
  return { close: () => owner.close(), directoryUrl, token };
}

export async function start(server: ViteDevServer) {
  const { close, directoryUrl, token } = await startDirectory();
  server.httpServer?.once('close', close);
  server.middlewares.use(
    '/fate',
    getRequestListener((request) => blog.handleRequest(request, { directoryUrl, token })),
  );
}

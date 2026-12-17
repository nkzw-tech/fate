import { expect } from 'vite-plus/test';
import type { FateServer } from '../../http.ts';

const url = 'http://local/fate/live';

export async function openLiveStream(
  server: Pick<FateServer<unknown>, 'handleLiveRequest'>,
  headers?: Record<string, string>,
) {
  const response = await server.handleLiveRequest(new Request(url, { headers }));
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const ready = new TextDecoder().decode((await reader.read()).value);
  const connectionId = /^event: ready\ndata: (.+)\n\n$/.exec(ready)?.[1];
  expect(connectionId).toBeTruthy();
  const control = (operations: ReadonlyArray<unknown>, adapterContext?: unknown) =>
    server.handleLiveRequest(
      new Request(url, {
        body: JSON.stringify({ connectionId, operations, version: 4 }),
        headers: { 'content-type': 'application/json', ...headers },
        method: 'POST',
      }),
      adapterContext,
    );
  return { connectionId, control, reader };
}

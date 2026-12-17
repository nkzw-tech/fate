import { expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import { dataView } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';

type Viewer = { __typename: 'Viewer'; id: string };

const viewerView = dataView<Viewer>('Viewer')({ id: true });
const viewerSource: SourceDefinition<Viewer> = { id: 'id', view: viewerView };

const createServer = (
  limits: { maxBodyBytes?: number; maxOperations?: number } = {},
  live: { allowLegacyConnections?: boolean; maxConnections?: number } = {},
) => {
  const resolve = vi.fn(() => ({ __typename: 'Viewer' as const, id: 'v1' }));
  const context = vi.fn(() => ({}));
  const fate = createFateServer({
    context,
    live: { bus: createLiveEventBus(), ...live },
    queries: { viewer: { resolve } },
    roots: { viewer: viewerView },
    sources: {
      getSource: singleSource(viewerSource),
      registry: createSourceRegistry([[viewerSource, { byIds: async () => [] }]]),
    },
    ...limits,
  });
  return { context, fate, resolve };
};

const operation = (id: number) => ({
  id: String(id),
  kind: 'query',
  name: 'viewer',
  select: ['id'],
});

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request('http://local/fate', {
    body,
    // Required by Node for streamed request bodies.
    duplex: 'half',
    headers: { 'content-type': 'application/json', ...headers },
    method: 'POST',
  } as RequestInit);

const MiB = 1024 * 1024;

test('the default batch limit is inclusive', async () => {
  const { context, fate, resolve } = createServer();

  const response = await fate.handleRequest(
    post(
      JSON.stringify({
        operations: Array.from({ length: 250 }, (_, i) => operation(i)),
        version: 4,
      }),
    ),
  );

  expect(response.status).toBe(200);
  expect(context).toHaveBeenCalledOnce();
  expect(resolve).toHaveBeenCalledTimes(250);
});

test('rejects an oversized body with 413 before running it', async () => {
  const { context, fate, resolve } = createServer();
  // One valid operation padded to 2 MiB through an extra field that the
  // protocol ignores.
  const body = JSON.stringify({
    operations: [operation(1)],
    padding: 'x'.repeat(2 * MiB),
    version: 4,
  });

  const response = await fate.handleRequest(post(body));

  expect(response.status).toBe(413);
  expect(context).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();
});

test('stops reading a streamed body without Content-Length once it passes the limit', async () => {
  const { context, fate, resolve } = createServer();
  const chunk = new TextEncoder().encode(' '.repeat(MiB / 4));
  // 2 MiB in total, so a 1 MiB limit stops reading about halfway through.
  const chunks = 8;
  let pulled = 0;
  // JSON whitespace, then a valid request: a chunked upload a Content-Length
  // check alone would not catch.
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    cancel,
    pull(controller) {
      if (pulled < chunks) {
        pulled++;
        controller.enqueue(chunk);
      } else {
        controller.enqueue(
          new TextEncoder().encode(JSON.stringify({ operations: [operation(1)], version: 4 })),
        );
        controller.close();
      }
    },
  });

  const response = await fate.handleRequest(post(body));

  expect(response.status).toBe(413);
  expect(context).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();
  expect(pulled).toBeLessThan(chunks);
  expect(cancel).toHaveBeenCalledOnce();
});

test('rejects a request with too many operations with 413 before running any', async () => {
  const { context, fate, resolve } = createServer();
  const operations = Array.from({ length: 251 }, (_, index) => operation(index));

  const response = await fate.handleRequest(post(JSON.stringify({ operations, version: 4 })));

  expect(response.status).toBe(413);
  expect(context).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();
});

test('lets the app configure both limits on createFateServer', async () => {
  const { fate, resolve } = createServer({ maxBodyBytes: 1024, maxOperations: 2 });

  const tooLarge = await fate.handleRequest(
    post(JSON.stringify({ operations: [operation(1)], padding: 'x'.repeat(2048), version: 4 })),
  );
  const tooMany = await fate.handleRequest(
    post(JSON.stringify({ operations: [operation(1), operation(2), operation(3)], version: 4 })),
  );
  const withinLimits = await fate.handleRequest(
    post(JSON.stringify({ operations: [operation(1), operation(2)], version: 4 })),
  );

  expect([tooLarge.status, tooMany.status, withinLimits.status]).toEqual([413, 413, 200]);
  expect(resolve).toHaveBeenCalledTimes(2);
});

test('counts UTF-8 bytes across chunks even when Content-Length is wrong', async () => {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ operations: [{ ...operation(1), id: '🍎' }], version: 4 }),
  );
  const { context, fate } = createServer({ maxBodyBytes: bytes.length });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const split = bytes.indexOf(0xf0) + 1;
      controller.enqueue(bytes.slice(0, split));
      controller.enqueue(bytes.slice(split));
      controller.close();
    },
  });
  const response = await fate.handleRequest(post(body));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ results: [{ id: '🍎', ok: true }] });
  const oversized = new Uint8Array([...bytes, 32]);
  expect((await fate.handleRequest(post(oversized, { 'content-length': '1' }))).status).toBe(413);
  expect(context).toHaveBeenCalledOnce();
});

test('live control POSTs enforce both limits before looking up a connection', async () => {
  const { fate } = createServer({ maxBodyBytes: 256, maxOperations: 1 });
  const send = (count: number, padding = '') =>
    fate.handleLiveRequest(
      post(
        JSON.stringify({
          connectionId: 'unknown',
          operations: Array.from({ length: count }, (_, id) => ({
            id: String(id),
            kind: 'unsubscribe',
          })),
          padding,
          version: 3,
        }),
      ),
    );
  expect((await send(1)).status).toBe(404);
  expect((await send(2)).status).toBe(413);
  expect((await send(1, 'x'.repeat(256))).status).toBe(413);
});

test.each([0, -1, 1.5, Infinity, Number.NaN])('rejects invalid limits (%s)', (limit) => {
  expect(() => createServer({ maxBodyBytes: limit })).toThrow('maxBodyBytes');
  expect(() => createServer({ maxOperations: limit })).toThrow('maxOperations');
  expect(() => createServer({}, { maxConnections: limit })).toThrow('maxConnections');
});

test('the native transport reports oversized requests as bad requests', async () => {
  const { fate } = createServer({ maxBodyBytes: 1 });
  const transport = createHTTPTransport({
    fetch: (_, init) => fate.handleRequest(new Request('http://local/fate', init)),
    url: '/fate',
  });
  await expect(transport.fetchQuery?.('viewer', new Set(['id']))).rejects.toMatchObject({
    code: 'BAD_REQUEST',
    status: 413,
  });
});

const openLive = (id?: string) =>
  new Request('http://local/fate/live' + (id ? `?connectionId=${id}` : ''));

test('legacy and server-issued live IDs cannot control or replace each other', async () => {
  const { fate } = createServer();
  const reader = (await fate.handleLiveRequest(openLive())).body!.getReader();
  const ready = new TextDecoder().decode((await reader.read()).value);
  const connectionId = /^event: ready\ndata: (.+)\n\n$/.exec(ready)![1];
  const control = async (version: number) =>
    (
      await fate.handleLiveRequest(
        post(
          JSON.stringify({ connectionId, operations: [{ id: '1', kind: 'unsubscribe' }], version }),
        ),
      )
    ).status;
  expect(await control(2)).toBe(400);
  expect(await control(3)).toBe(404);
  const legacy = await fate.handleLiveRequest(openLive(connectionId));
  expect(await control(3)).toBe(200);
  await legacy.body!.cancel();
  expect(await control(3)).toBe(404);
  expect(await control(4)).toBe(200);
  await reader.cancel();
  expect(await control(4)).toBe(404);
});

test('legacy live connections can be disabled without disabling native streams', async () => {
  const { context, fate } = createServer({}, { allowLegacyConnections: false });
  expect((await fate.handleLiveRequest(openLive('old'))).status).toBe(400);
  expect(context).not.toHaveBeenCalled();
  const response = await fate.handleLiveRequest(openLive());
  expect(response.status).toBe(200);
  await response.body!.cancel();
});

test('native and legacy streams share capacity and release it on cancel or disconnect', async () => {
  const { fate } = createServer({}, { maxConnections: 1 });
  const abort = new AbortController();
  const [first, second] = await Promise.all([
    fate.handleLiveRequest(new Request(openLive(), { signal: abort.signal })),
    fate.handleLiveRequest(openLive('old')),
  ]);
  expect(first.status).toBe(200);
  expect(second.status).toBe(503);
  abort.abort();
  const legacy = await fate.handleLiveRequest(openLive('old'));
  expect(legacy.status).toBe(200);
  const replacement = await fate.handleLiveRequest(openLive('old'));
  expect(replacement.status).toBe(200);
  expect((await fate.handleLiveRequest(openLive())).status).toBe(503);
  await replacement.body!.cancel();
  const next = await fate.handleLiveRequest(openLive());
  expect(next.status).toBe(200);
  await next.body!.cancel();
});

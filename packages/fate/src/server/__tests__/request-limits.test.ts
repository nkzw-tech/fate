import { expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import type { ComplexityLimits } from '../complexity.ts';
import { dataView } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';
import { openLiveStream } from './fixtures/live.ts';

type Viewer = { __typename: 'Viewer'; id: string };

const viewerView = dataView<Viewer>('Viewer')({ id: true });
const viewerSource: SourceDefinition<Viewer> = { id: 'id', view: viewerView };

const createServer = (
  limits: {
    complexity?: ComplexityLimits;
    maxBodyBytes?: number;
    maxIds?: number;
    maxOperations?: number;
  } = {},
  live: { maxConcurrentReads?: number; maxConnections?: number; maxSubscriptions?: number } = {},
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

test.each([null, 'text/plain', 'application/jsonp', 'application/json, text/plain'])(
  'rejects a non-JSON Content-Type (%s) before reading operations or live controls',
  async (type) => {
    const { context, fate, resolve } = createServer();
    const request = () => {
      const req = post(JSON.stringify({ operations: [operation(1)], version: 4 }));
      if (type === null) {
        req.headers.delete('content-type');
      } else {
        req.headers.set('content-type', type);
      }
      return req;
    };
    const rpc = request();
    const live = request();
    expect((await fate.handleRequest(rpc)).status).toBe(415);
    expect((await fate.handleLiveRequest(live)).status).toBe(415);
    expect(rpc.bodyUsed || live.bodyUsed).toBe(false);
    expect(context).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  },
);

test('accepts JSON with a charset and case-insensitive media type', async () => {
  const { fate } = createServer();
  const body = JSON.stringify({ operations: [operation(1)], version: 4 });
  const response = await fate.handleRequest(
    post(body, { 'content-type': 'Application/JSON; charset=UTF-8' }),
  );
  expect(response.status).toBe(200);
});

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
          version: 4,
        }),
      ),
    );
  expect((await send(1)).status).toBe(404);
  expect((await send(2)).status).toBe(413);
  expect((await send(1, 'x'.repeat(256))).status).toBe(413);
});

test.each([0, -1, 1.5, Infinity, Number.NaN])('rejects invalid limits (%s)', (limit) => {
  expect(() => createServer({ maxBodyBytes: limit })).toThrow('maxBodyBytes');
  expect(() => createServer({ maxIds: limit })).toThrow('maxIds');
  expect(() => createServer({ maxOperations: limit })).toThrow('maxOperations');
  expect(() => createServer({}, { maxConnections: limit })).toThrow('maxConnections');
  expect(() => createServer({}, { maxConcurrentReads: limit })).toThrow('maxConcurrentReads');
  expect(() => createServer({}, { maxSubscriptions: limit })).toThrow('maxSubscriptions');
});

test.each([
  { maxOperations: 2 },
  { maxBodyBytes: 160 },
  { complexity: { breadth: 4 } },
  { complexity: { complexity: 4 } },
])('splits oversized reads before execution with %o', async (limits) => {
  const { context, fate, resolve } = createServer(limits);
  const headers = vi.fn(() => ({ authorization: 'viewer' }));
  const responses: Array<number> = [];
  const transport = createHTTPTransport({
    fetch: async (url, init) => {
      const response = await fate.handleRequest(new Request(url, init));
      responses.push(response.status);
      return response;
    },
    headers,
    url: 'http://local/fate',
  });
  const reads = Array.from({ length: 4 }, () => transport.fetchQuery!('viewer', ['id']));
  expect(await Promise.all(reads)).toMatchObject(reads.map(() => ({ id: 'v1' })));
  expect(responses).toEqual([413, 200, 200]);
  expect(context).toHaveBeenCalledTimes(2);
  expect(resolve).toHaveBeenCalledTimes(4);
  expect(headers).toHaveBeenCalledOnce();
});

test('one oversized by-ID read fails alone without splitting its IDs', async () => {
  const { context, fate } = createServer({ maxIds: 2 });
  const transport = createHTTPTransport({
    fetch: (url, init) => fate.handleRequest(new Request(url, init)),
    url: 'http://local/fate',
  });
  const read = (...ids: Array<number>) => transport.fetchById('Viewer', ids, ['id']);
  expect(await Promise.allSettled([read(1, 2), read(3, 4, 5), read(6)])).toMatchObject([
    { status: 'fulfilled' },
    { reason: { status: 413 }, status: 'rejected' },
    { status: 'fulfilled' },
  ]);
  expect(context).toHaveBeenCalledTimes(2);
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

const liveUrl = 'http://local/fate/live';

test('only accepts version 4 controls for an active server-issued live ID', async () => {
  const { fate } = createServer();
  const { connectionId, reader } = await openLiveStream(fate);
  const control = async (version: number) =>
    (
      await fate.handleLiveRequest(
        post(
          JSON.stringify({ connectionId, operations: [{ id: '1', kind: 'unsubscribe' }], version }),
        ),
      )
    ).status;
  expect(await control(2)).toBe(400);
  expect(await control(3)).toBe(400);
  expect(
    (await fate.handleLiveRequest(new Request(`${liveUrl}?connectionId=${connectionId}`))).status,
  ).toBe(400);
  expect(await control(4)).toBe(200);
  await reader.cancel();
  expect(await control(4)).toBe(404);
});

test('rejects client-provided live IDs before creating context', async () => {
  const { context, fate } = createServer();
  for (const id of ['', 'old']) {
    expect(
      (await fate.handleLiveRequest(new Request(`${liveUrl}?connectionId=${id}`))).status,
    ).toBe(400);
  }
  expect(context).not.toHaveBeenCalled();
});

test('live streams release capacity on cancel or disconnect', async () => {
  const { fate } = createServer({}, { maxConnections: 1 });
  const abort = new AbortController();
  const [first, second] = await Promise.all([
    fate.handleLiveRequest(new Request(liveUrl, { signal: abort.signal })),
    fate.handleLiveRequest(new Request(liveUrl)),
  ]);
  expect(first.status).toBe(200);
  expect(second.status).toBe(503);
  abort.abort();
  const replacement = await fate.handleLiveRequest(new Request(liveUrl));
  expect(replacement.status).toBe(200);
  expect((await fate.handleLiveRequest(new Request(liveUrl))).status).toBe(503);
  await replacement.body!.cancel();
  const next = await fate.handleLiveRequest(new Request(liveUrl));
  expect(next.status).toBe(200);
  await next.body!.cancel();
});

test('selection shape is checked before creating a request context', async () => {
  const { context, fate } = createServer();
  const read = (select: Array<string>) =>
    fate.handleRequest(
      post(JSON.stringify({ operations: [{ ...operation(1), select }], version: 4 })),
    );
  const deep = 'a.'.repeat(63) + 'id';
  expect((await read([deep + '.id'])).status).toBe(400);
  expect((await read(Array.from({ length: 257 }, () => deep))).status).toBe(400);
  expect(context).not.toHaveBeenCalled();
  expect((await read(Array.from({ length: 256 }, () => deep))).status).toBe(200);
});

test.each([undefined, 3, 1001])(
  'limits all submitted IDs before context creation (maxIds %s)',
  async (maxIds) => {
    const { context, fate } = createServer({ maxIds });
    const read = (n: number) =>
      fate.handleRequest(
        post(
          JSON.stringify({
            operations: [
              {
                ...operation(1),
                ids: Array.from({ length: n }, () => 1),
                kind: 'byId',
                type: 'Viewer',
              },
              { ...operation(2), ids: ['1'], kind: 'byId', type: 'Viewer' },
            ],
            version: 4,
          }),
        ),
      );
    const limit = maxIds ?? 1000;
    const refused = await read(limit);
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({ results: [{ error: { code: 'BAD_REQUEST' } }] });
    expect(context).not.toHaveBeenCalled();
    expect((await read(limit - 1)).status).toBe(200);
    expect(context).toHaveBeenCalledOnce();
  },
);

test('subscriptions share stream capacity across controls, including replacements and releases', async () => {
  const { fate } = createServer({}, { maxSubscriptions: 1 });
  const first = await openLiveStream(fate);
  const other = await openLiveStream(fate);
  const entity = { entityId: 'v1', id: 'a', kind: 'subscribe', select: ['id'], type: 'Viewer' };
  const connection = {
    id: 'b',
    kind: 'subscribeConnection',
    procedure: 'viewers',
    select: ['id'],
    type: 'Viewer',
  };
  try {
    expect(await (await first.control([entity, connection])).json()).toMatchObject({
      results: [{ ok: true }, { error: { code: 'BAD_REQUEST' }, ok: false }],
    });
    expect(await (await first.control([entity])).json()).toMatchObject({ results: [{ ok: true }] });
    expect(await (await first.control([connection])).json()).toMatchObject({
      results: [{ ok: false }],
    });
    expect(await (await other.control([connection])).json()).toMatchObject({
      results: [{ ok: true }],
    });
    expect(
      await (await first.control([{ id: 'a', kind: 'unsubscribe' }, connection])).json(),
    ).toMatchObject({ results: [{ ok: true }, { ok: true }] });
  } finally {
    await first.reader.cancel();
    await other.reader.cancel();
  }
});

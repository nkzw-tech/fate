import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { getPartial } from '../field-errors.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { type FateOperation, FateRequestError } from '../protocol.ts';
import { clientRoot } from '../root.ts';
import { dataView, list } from '../server/dataView.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createFateServer, partial } from '../server/http.ts';
import { view } from '../view.ts';
import { singleSource } from './fixtures/single-source.ts';
import waitFor from './waitFor.ts';

type Panel = { __typename: 'Panel'; id: string; name: string };
type Handler = (request: Request) => Promise<Response>;

const PanelView = view<Panel>()({ id: true, name: true });

/** A server whose source holds the `slow` panel until `release()` and refuses the `private` one. */
const createPanelServer = ({
  batchByIds = false,
  context,
  maxOperations,
  streaming = true,
}: {
  batchByIds?: boolean;
  context?: () => void;
  maxOperations?: number;
  streaming?: boolean;
} = {}) => {
  const slow = Promise.withResolvers<void>();
  const serialize = vi.fn(() => 'Done');
  const lookups: Array<ReadonlyArray<string>> = [];
  const panel = dataView<{ id: string; name: string }>('Panel')({ id: true, name: true });
  const source = { id: 'id', view: panel } as const;
  const server = createFateServer({
    context,
    maxOperations,
    queries: {
      broken: { resolve: () => ({ id: 'e', name: BigInt(1) }) },
      empty: { resolve: () => undefined },
      held: {
        resolve: async () => {
          await slow.promise;
          return { id: 'held', name: { toJSON: serialize } };
        },
      },
      missing: {
        resolve: () => partial({ id: 'p', name: null }, [{ message: 'Offline', path: ['name'] }]),
      },
    },
    roots: { broken: panel, empty: panel, held: panel, missing: panel, panels: list(panel) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([
        [
          source,
          {
            batchByIds,
            async byIds({ ids }) {
              lookups.push(ids);
              if (ids.includes('offline')) {
                throw new FateRequestError('INTERNAL_ERROR', 'Service down', { status: 503 });
              }
              if (ids.includes('private')) {
                throw new FateRequestError('FORBIDDEN', 'This panel is private.');
              }
              if (ids.includes('slow')) {
                await slow.promise;
              }
              return ids.map((id) => ({ id, name: `Panel ${id}` }));
            },
          },
        ],
      ]),
    },
    streaming,
  });
  onTestFinished(() => slow.resolve());
  return {
    handle: (request: Request) => server.handleRequest(request),
    lookups,
    release: () => slow.resolve(),
    serialize,
  };
};

const createPanelClient = (handle: Handler, streaming: boolean) => {
  const fetch = vi.fn((input: string | URL | Request, init?: RequestInit) =>
    handle(new Request(input, init)),
  );
  const roots = { panel: clientRoot<Panel, 'Panel'>('Panel') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: createHTTPTransport({
      fetch,
      live: false,
      streaming,
      url: 'http://local/fate',
    }),
    types: [{ fields: { name: 'scalar' }, type: 'Panel' }],
  });
  return { client, fetch };
};

/** Start one read per panel in the same turn, and record the order in which they settle. */
const readPanels = (
  { client }: Pick<ReturnType<typeof createPanelClient>, 'client'>,
  ids: ReadonlyArray<string>,
) => {
  const settled: Array<string> = [];
  const reads = ids.map((id) =>
    client.request({ panel: { id, view: PanelView } }).finally(() => settled.push(id)),
  );
  return { results: Promise.allSettled(reads), settled };
};

test('split batches stream results independently of a slow sibling', async () => {
  const server = createPanelServer({ maxOperations: 2 });
  const panels = createPanelClient(server.handle, true);
  const { results, settled } = readPanels(panels, ['slow', 'a', 'b', 'c']);
  await waitFor(() => expect(settled.toSorted()).toEqual(['a', 'b', 'c']));
  server.release();
  expect((await results).map(({ status }) => status)).toEqual(Array(4).fill('fulfilled'));
  expect(panels.fetch).toHaveBeenCalledTimes(3);
});

test('reuses a free request slot when a slower half needs splitting again', async () => {
  const server = createPanelServer({ maxOperations: 1 });
  const split = Promise.withResolvers<void>();
  onTestFinished(() => split.resolve());
  const panels = createPanelClient(async (request) => {
    const response = await server.handle(request);
    if (response.status === 413 && panels.fetch.mock.calls.length > 1) {
      await split.promise;
    }
    return response;
  }, true);
  const { results, settled } = readPanels(panels, ['first', 'slow', 'last']);
  await waitFor(() => expect(settled).toEqual(['first']));
  split.resolve();
  await waitFor(() => expect(settled).toEqual(['first', 'last']));
  server.release();
  expect((await results).map(({ status }) => status)).toEqual(Array(3).fill('fulfilled'));
});

test('streaming settles fast reads while a slow one in the same request is pending', async () => {
  const server = createPanelServer();
  const panels = createPanelClient(server.handle, true);
  const { results, settled } = readPanels(panels, ['slow', 'a', 'b', 'c']);

  await waitFor(() => expect(settled.toSorted()).toEqual(['a', 'b', 'c']));
  expect(panels.client.store.read('Panel:a')).toMatchObject({ name: 'Panel a' });
  expect(panels.client.store.read('Panel:slow')).toBeUndefined();

  server.release();
  expect((await results).map(({ status }) => status)).toEqual(Array(4).fill('fulfilled'));
  expect(panels.client.store.read('Panel:slow')).toMatchObject({ name: 'Panel slow' });
  expect(panels.fetch).toHaveBeenCalledOnce();
});

test('streaming settles a failed read with its own error and leaves the others alone', async () => {
  const server = createPanelServer();
  const panels = createPanelClient(server.handle, true);
  const { results, settled } = readPanels(panels, ['slow', 'private', 'a']);

  await waitFor(() => expect(settled.toSorted()).toEqual(['a', 'private']));

  server.release();
  expect(await results).toMatchObject([
    { status: 'fulfilled' },
    { reason: { code: 'FORBIDDEN', message: 'This panel is private.' }, status: 'rejected' },
    { status: 'fulfilled' },
  ]);
  expect(panels.fetch).toHaveBeenCalledOnce();
});

test.each([false, true])(
  'reads preserve individual error statuses with streaming %s',
  async (streaming) => {
    const panels = createPanelClient(createPanelServer().handle, streaming);
    const { results } = readPanels(panels, ['offline', 'private', 'ok']);
    expect(await results).toMatchObject([
      { reason: { code: 'INTERNAL_ERROR', status: 503 }, status: 'rejected' },
      { reason: { code: 'FORBIDDEN', status: 403 }, status: 'rejected' },
      { status: 'fulfilled' },
    ]);
    expect(panels.fetch).toHaveBeenCalledOnce();
  },
);

test('a stream that ends early keeps finished reads and rejects unfinished ones', async () => {
  const panels = createPanelClient(
    async () =>
      new Response('{"id":"2","ok":true,"data":[{"id":"a","name":"Panel a"}]}\n', {
        headers: { 'content-type': 'application/x-ndjson' },
      }),
    true,
  );
  const { results } = readPanels(panels, ['slow', 'a']);
  expect(await results).toMatchObject([
    { reason: expect.any(Error), status: 'rejected' },
    { status: 'fulfilled' },
  ]);
  expect(panels.client.store.read('Panel:a')).toMatchObject({ name: 'Panel a' });
  expect(panels.fetch).toHaveBeenCalledOnce();
});

test('without streaming, reads share one request and settle together', async () => {
  const server = createPanelServer();
  const panels = createPanelClient(server.handle, false);
  const { results, settled } = readPanels(panels, ['slow', 'a', 'b', 'c']);

  await waitFor(() => expect(server.lookups).toHaveLength(4));
  expect(new Headers(panels.fetch.mock.calls[0][1]?.headers).has('accept')).toBe(false);
  expect(settled).toEqual([]);

  server.release();
  expect((await results).map(({ status }) => status)).toEqual(Array(4).fill('fulfilled'));
  expect(panels.fetch).toHaveBeenCalledOnce();
});

test('a client that asks for streaming accepts an ordinary JSON response', async () => {
  const server = createPanelServer({ streaming: false });
  const panels = createPanelClient(server.handle, true);
  const { results } = readPanels(panels, ['a', 'b']);

  expect((await results).map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
  expect(panels.client.store.read('Panel:b')).toMatchObject({ name: 'Panel b' });
  expect(panels.fetch).toHaveBeenCalledOnce();
});

test('a failure before any read runs is an ordinary error response when streaming', async () => {
  const server = createPanelServer({
    context: () => {
      throw new FateRequestError('UNAUTHORIZED', 'Sign in first.');
    },
  });
  const responses: Array<Response> = [];
  const panels = createPanelClient(async (request) => {
    const response = await server.handle(request);
    responses.push(response);
    return response;
  }, true);
  const { results } = readPanels(panels, ['a', 'b']);

  const failure = { reason: { code: 'UNAUTHORIZED', message: 'Sign in first.' } };
  expect(await results).toMatchObject([failure, failure]);
  expect(responses.map(({ status }) => status)).toEqual([401]);
});

test('streaming keeps shared lookups and one request context', async () => {
  const context = vi.fn();
  const server = createPanelServer({ batchByIds: true, context });
  const panels = createPanelClient(server.handle, true);
  const { results, settled } = readPanels(panels, ['slow', 'a']);
  await waitFor(() => expect(server.lookups).toEqual([['slow', 'a']]));
  expect(settled).toEqual([]);
  server.release();
  expect((await results).map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
  expect(context).toHaveBeenCalledOnce();
});

test.each([false, true])(
  'an undefined query result leaves sibling reads alone with streaming %s',
  async (streaming) => {
    const server = createPanelServer();
    const transport = createHTTPTransport({
      fetch: (url, init) => server.handle(new Request(url, init)),
      streaming,
      url: 'http://local/fate',
    });
    const results = await Promise.all([
      transport.fetchQuery!('empty', ['name']),
      transport.fetchById('Panel', ['a'], ['name']),
    ]);
    expect(results).toMatchObject([undefined, [{ name: 'Panel a' }]]);
  },
);

test('a serialization failure and partial data each stay with their operation', async () => {
  const server = createPanelServer();
  const transport = createHTTPTransport({
    fetch: (url, init) => server.handle(new Request(url, init)),
    streaming: true,
    url: 'http://local/fate',
  });
  const [broken, missing, ok] = await Promise.allSettled([
    transport.fetchQuery!('broken', ['name']),
    transport.fetchQuery!('missing', ['name']),
    transport.fetchById('Panel', ['ok'], ['name']),
  ]);
  expect(broken).toMatchObject({ reason: { code: 'INTERNAL_ERROR' }, status: 'rejected' });
  expect.assert(missing.status === 'rejected');
  expect(getPartial(missing.reason)).toMatchObject({
    data: { id: 'p', name: null },
    errors: [{ message: 'Offline', path: ['name'] }],
  });
  expect(ok).toMatchObject({ status: 'fulfilled', value: [{ name: 'Panel ok' }] });
});

const streamTransport = (body: BodyInit) => {
  const response = new Response(body, { headers: { 'content-type': 'application/x-ndjson' } });
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response);
  const transport = createHTTPTransport({ fetch, streaming: true, url: '/fate' });
  return {
    fetch,
    read: (signal?: AbortSignal) => transport.fetchQuery!('test', [], undefined, { signal }),
    response,
  };
};

test('reads out-of-order results across arbitrary UTF-8 and line boundaries', async () => {
  const bytes = new TextEncoder().encode(
    '{"id":"2","ok":true,"data":"🎉"}\r\n{"id":"1","ok":true,"data":"a"}\n',
  );
  const { fetch, read, response } = streamTransport(
    new ReadableStream({
      start(controller) {
        for (const byte of bytes) {
          controller.enqueue(Uint8Array.of(byte));
        }
        controller.close();
      },
    }),
  );
  const { signal } = new AbortController();
  expect(await Promise.all([read(signal), read(signal)])).toEqual(['a', '🎉']);
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(false);
  expect(response.body?.locked).toBe(false);
});

test.each([
  '{"id":"1","ok":true,"data":"duplicate"}\n',
  '{"id":"3","ok":true,"data":"unexpected"}\n',
  '{"id":"2","ok":false}\n',
  '{"id":"2","ok":false,"error":{"code":"BAD","message":"Unknown"}}\n',
  '{"id":"2","ok":true,"data":"truncated"}',
  'invalid\n',
])('only rejects pending reads on an invalid stream ending in %j', async (last) => {
  const { fetch, read } = streamTransport('{"id":"1","ok":true,"data":"first"}\n' + last);
  expect(await Promise.allSettled([read(), read()])).toMatchObject([
    { status: 'fulfilled', value: 'first' },
    { status: 'rejected' },
  ]);
  expect(fetch).toHaveBeenCalledOnce();
});

test('canceling the last unfinished read releases the stream', async () => {
  const cancel = vi.fn();
  const { fetch, read } = streamTransport(
    new ReadableStream({
      cancel,
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"id":"1","ok":true,"data":"done"}\n'));
      },
    }),
  );
  const first = new AbortController();
  const last = new AbortController();
  const done = read();
  const a = read(first.signal);
  const b = read(last.signal);
  await expect(done).resolves.toBe('done');
  const signal = fetch.mock.calls[0][1]?.signal;
  first.abort();
  await expect(a).rejects.toMatchObject({ name: 'AbortError' });
  expect(signal?.aborted).toBe(false);
  last.abort();
  await expect(b).rejects.toMatchObject({ name: 'AbortError' });
  expect(signal?.aborted).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
});

const read: FateOperation = { id: 'a', ids: ['a'], kind: 'byId', select: ['name'], type: 'Panel' };
const batch = (accept: string, second: FateOperation, signal?: AbortSignal) =>
  new Request('http://local/fate', {
    body: JSON.stringify({ operations: [read, second], version: 4 }),
    headers: { accept, 'content-type': 'application/json' },
    method: 'POST',
    signal,
  });

test.each(['cancel', 'abort'])('stops serializing reads after %s', async (action) => {
  const server = createPanelServer();
  const controller = new AbortController();
  const response = await server.handle(
    batch(
      'application/x-ndjson',
      { id: 'b', kind: 'query', name: 'held', select: ['name'] },
      controller.signal,
    ),
  );
  const reader = response.body!.getReader();
  expect((await reader.read()).done).toBe(false);
  if (action === 'cancel') {
    await reader.cancel();
  } else {
    controller.abort();
    await expect(reader.read()).rejects.toMatchObject({ name: 'AbortError' });
  }
  server.release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(server.serialize).not.toHaveBeenCalled();
});

test.each([
  '*/*',
  'application/json, application/x-ndjson;q=0',
  'application/json;note="a,application/x-ndjson,b"',
])('keeps JSON for Accept %s', async (accept) => {
  const response = await createPanelServer().handle(batch(accept, { ...read, id: 'b' }));
  expect(response.headers.get('content-type')).toContain('application/json');
});

test('a mixed batch always uses JSON', async () => {
  const response = await createPanelServer().handle(
    batch('application/x-ndjson', { id: 'b', kind: 'mutation', name: 'unknown', select: ['id'] }),
  );
  expect(response.headers.get('content-type')).toContain('application/json');
  expect(await response.json()).toMatchObject({
    results: [
      { id: 'a', ok: true },
      { id: 'b', ok: false },
    ],
  });
});

test('only read batches ask for streaming in the same turn as a mutation', async () => {
  const server = createPanelServer();
  const fetch = vi.fn<typeof globalThis.fetch>((input, init) =>
    server.handle(new Request(input, init)),
  );
  const transport = createHTTPTransport<{
    mutations: { unknown: { input: unknown; output: unknown } };
  }>({ fetch, streaming: true, url: 'http://local/fate' });
  await Promise.all([
    transport.fetchById('Panel', ['a'], ['name']),
    expect(transport.mutate!('unknown', {}, new Set(['id']))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    }),
    transport.fetchById('Panel', ['b'], ['name']),
  ]);
  await transport.fetchById('Panel', ['c'], ['name']);
  expect(fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('accept'))).toEqual([
    'application/x-ndjson, application/json',
    null,
    null,
  ]);
});

test('honors an explicit Accept header and reads the negotiated response', async () => {
  const server = createPanelServer();
  const transport = createHTTPTransport({
    fetch: (input, init) => server.handle(new Request(input, init)),
    headers: { accept: 'application/x-ndjson' },
    url: 'http://local/fate',
  });
  expect(
    await Promise.all(['a', 'b'].map((id) => transport.fetchById('Panel', [id], ['name']))),
  ).toMatchObject([[{ name: 'Panel a' }], [{ name: 'Panel b' }]]);
});

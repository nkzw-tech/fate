import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { createPersistence } from '../persistence.ts';
import type { FateOperation, FateOperationResult, FateProtocolResponse } from '../protocol.ts';
import { clientRoot } from '../root.ts';
import { dataView, list } from '../server/dataView.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createFateServer } from '../server/http.ts';
import type { SourceDefinition } from '../server/source.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Post = { __typename: 'Post'; id: string; title: string };
type ServerContext = { needs?: Set<string> };

// Proposed: `createFateServer({ runOperation })` runs each read in a batch and
// returns its result together with JSON-safe meta, sent as `results[i].meta`.
type RunOperation = (options: {
  ctx: ServerContext;
  operation: FateOperation;
  run: (ctx?: ServerContext) => Promise<FateOperationResult>;
}) => Promise<{ meta?: unknown; result: FateOperationResult }>;

// The app records what each read needed in a per-operation context.
const runOperation: RunOperation = async ({ ctx, run }) => {
  const needs = new Set<string>();
  const result = await run({ ...ctx, needs });
  return { meta: needs.size ? { needs: [...needs] } : undefined, result };
};

type TestClient = ReturnType<typeof setup>['client'];

// Proposed: `client.getRequestMeta(request)` returns the meta of every
// operation the request's last fetch sent, or `undefined` if it never fetched.
const getRequestMeta = (client: TestClient, request: Parameters<TestClient['request']>[0]) =>
  // @ts-expect-error `getRequestMeta` doesn't exist yet.
  client.getRequestMeta(request) as unknown;

const PostView = view<Post>()({ id: true, title: true });
const TitleView = view<Post>()({ title: true });
const plain = { post: { id: '1', view: PostView } };
const external = { post: { id: '2', view: PostView } };

// Post 2 reads from an external service the viewer hasn't connected, until
// `connected` is set.
const setup = ({ persistence }: { persistence?: ReturnType<typeof createPersistence> } = {}) => {
  const state = { connected: false };
  const serverView = dataView<Post>('Post')({ id: true, title: true });
  const source: SourceDefinition<Post> = { id: 'id', view: serverView };
  const server = createFateServer({
    context: (): ServerContext => ({}),
    roots: { posts: list(serverView) },
    sources: {
      getSource: () => source as never,
      registry: createSourceRegistry<ServerContext>([
        [
          source,
          {
            byIds: async ({ ctx, ids }) =>
              ids.map((id) => {
                if (id === '2' && !state.connected) {
                  ctx.needs?.add('external');
                }
                return { __typename: 'Post', id, title: `Post ${id}` };
              }),
          },
        ],
      ]),
    },
    // @ts-expect-error `runOperation` doesn't exist yet.
    runOperation,
  });
  const fetch = vi.fn((input: string | URL | Request, init?: RequestInit) =>
    server.handleRequest(new Request(input, init)),
  );
  const client = createClient({
    persistence,
    roots: { post: clientRoot('Post') },
    transport: createHTTPTransport({ fetch, live: false, url: 'http://fate.test/' }),
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });
  return { client, fetch, server, state };
};

// The server attaches meta to the result of the operation that produced it, and only that one.
test.fails('the server sends meta with each operation result', async () => {
  const { server } = setup();
  const response = await server.handleRequest(
    new Request('http://fate.test/', {
      body: JSON.stringify({
        operations: [
          { id: '1', ids: ['1'], kind: 'byId', select: ['id', 'title'], type: 'Post' },
          { id: '2', ids: ['2'], kind: 'byId', select: ['id', 'title'], type: 'Post' },
        ],
        version: 1,
      }),
      method: 'POST',
    }),
  );
  const { results } = (await response.json()) as FateProtocolResponse;
  expect(results[0]).not.toHaveProperty('meta');
  expect(results[1]).toMatchObject({ meta: { needs: ['external'] }, ok: true });
});

// Two requests share one POST, and each keeps only the meta of its own operations.
test.fails('each request in a batch keeps its own meta', async () => {
  const { client, fetch } = setup();
  await Promise.all([client.request(plain), client.request(external)]);
  expect(fetch).toHaveBeenCalledOnce();
  expect(getRequestMeta(client, plain)).toEqual([]);
  expect(getRequestMeta(client, external)).toEqual([{ needs: ['external'] }]);
});

// A refetch replaces the request's meta instead of adding to it.
test.fails('a refetch replaces the meta', async () => {
  const { client, state } = setup();
  await client.request(external);
  expect(getRequestMeta(client, external)).toEqual([{ needs: ['external'] }]);

  state.connected = true;
  await client.request(external, { mode: 'network-only' });
  expect(getRequestMeta(client, external)).toEqual([]);
});

// A request whose data came from another request's fetch can't know what it would have needed.
test.fails('a request served by data another request fetched has no meta', async () => {
  const { client, fetch } = setup();
  await client.request(external);
  const titleOnly = { post: { id: '2', view: TitleView } };
  await client.request(titleOnly);
  expect(fetch).toHaveBeenCalledOnce();
  expect(getRequestMeta(client, titleOnly)).toBeUndefined();
});

// A server snapshot carries meta, so the hydrated client knows without fetching again.
test.fails('meta survives dehydrate and hydrate', async () => {
  const server = setup();
  await server.client.request(external);
  // eslint-disable-next-line unicorn/prefer-structured-clone -- Verify JSON transport compatibility.
  const state = JSON.parse(JSON.stringify(server.client.dehydrate()));

  const browser = setup();
  browser.client.hydrate(state);
  await browser.client.request(external);
  expect(browser.fetch).not.toHaveBeenCalled();
  expect(getRequestMeta(browser.client, external)).toEqual([{ needs: ['external'] }]);
});

// A cache-first read after a restart still knows what the request needed.
test.fails('meta survives a persistence restore', async () => {
  const storage = memoryStorage();
  const persistence = () => createPersistence({ key: 'account:1', online: () => true, storage });

  const first = setup({ persistence: persistence() });
  try {
    await first.client.persistence!.ready;
    await first.client.request(external);
    await first.client.persistence!.flush();
  } finally {
    first.client.persistence!.dispose();
  }

  const next = setup({ persistence: persistence() });
  try {
    await next.client.persistence!.ready;
    await next.client.request(external);
    expect(next.fetch).not.toHaveBeenCalled();
    expect(getRequestMeta(next.client, external)).toEqual([{ needs: ['external'] }]);
  } finally {
    next.client.persistence!.dispose();
  }
});

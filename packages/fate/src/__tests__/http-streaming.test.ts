import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import type { FateProtocolRequest } from '../protocol.ts';
import { FateRequestError } from '../protocol.ts';
import { clientRoot } from '../root.ts';
import { dataView, list } from '../server/dataView.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createFateServer } from '../server/http.ts';
import { view } from '../view.ts';
import { singleSource } from './fixtures/single-source.ts';

type Panel = { __typename: 'Panel'; id: string; name: string };
type Handler = (request: Request) => Promise<Response>;

const PanelView = view<Panel>()({ id: true, name: true });

/** A server whose source holds the `slow` panel until `release()` and refuses the `private` one. */
const createPanelServer = (context?: () => never) => {
  const slow = Promise.withResolvers<void>();
  const answered: Array<string> = [];
  const panel = dataView<{ id: string; name: string }>('Panel')({ id: true, name: true });
  const source = { id: 'id', view: panel } as const;
  const server = createFateServer({
    context,
    roots: { panels: list(panel) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([
        [
          source,
          {
            // Without `batchByIds`, each read has its own lookup, so only HTTP can hold it up.
            async byIds({ ids }) {
              if (ids.includes('private')) {
                throw new FateRequestError('FORBIDDEN', 'This panel is private.');
              }
              if (ids.includes('slow')) {
                await slow.promise;
              }
              answered.push(...ids);
              return ids.map((id) => ({ id, name: `Panel ${id}` }));
            },
          },
        ],
      ]),
    },
  });
  onTestFinished(() => slow.resolve());
  return {
    answered,
    handle: (request: Request) => server.handleRequest(request),
    release: () => slow.resolve(),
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
      // @ts-expect-error Remove this directive once fixed.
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

/** Pass a response through, and end its body without an error once `end` resolves. */
const endEarly = (response: Response, end: Promise<void>) => {
  const reader = response.body!.getReader();
  let ended = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (ended) {
          return;
        }
        if (done) {
          ended = true;
          controller.close();
        } else {
          controller.enqueue(value);
        }
      },
      start(controller) {
        void end.then(() => {
          if (!ended) {
            ended = true;
            controller.close();
            void reader.cancel();
          }
        });
      },
    }),
    response,
  );
};

test.fails('streaming settles fast reads while a slow one in the same request is pending', async () => {
  const server = createPanelServer();
  const panels = createPanelClient(server.handle, true);
  const { results, settled } = readPanels(panels, ['slow', 'a', 'b', 'c']);

  await vi.waitFor(() => expect(settled.toSorted()).toEqual(['a', 'b', 'c']));
  expect(panels.client.store.read('Panel:a')).toMatchObject({ name: 'Panel a' });
  expect(panels.client.store.read('Panel:slow')).toBeUndefined();

  server.release();
  expect((await results).map(({ status }) => status)).toEqual(Array(4).fill('fulfilled'));
  expect(panels.client.store.read('Panel:slow')).toMatchObject({ name: 'Panel slow' });
  expect(panels.fetch).toHaveBeenCalledOnce();
});

test.fails('streaming settles a failed read with its own error and leaves the others alone', async () => {
  const server = createPanelServer();
  const panels = createPanelClient(server.handle, true);
  const { results, settled } = readPanels(panels, ['slow', 'private', 'a']);

  await vi.waitFor(() => expect(settled.toSorted()).toEqual(['a', 'private']));

  server.release();
  expect(await results).toMatchObject([
    { status: 'fulfilled' },
    { reason: { code: 'FORBIDDEN', message: 'This panel is private.' }, status: 'rejected' },
    { status: 'fulfilled' },
  ]);
  expect(panels.fetch).toHaveBeenCalledOnce();
});

test.fails('a stream that ends early keeps finished reads and rejects unfinished ones', async () => {
  const server = createPanelServer();
  const end = Promise.withResolvers<void>();
  const panels = createPanelClient(
    async (request) => endEarly(await server.handle(request), end.promise),
    true,
  );
  const { results, settled } = readPanels(panels, ['slow', 'a']);

  await vi.waitFor(() => expect(settled).toEqual(['a']));

  end.resolve();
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

  await vi.waitFor(() => expect(server.answered.toSorted()).toEqual(['a', 'b', 'c']));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(settled).toEqual([]);

  server.release();
  expect((await results).map(({ status }) => status)).toEqual(Array(4).fill('fulfilled'));
  expect(panels.fetch).toHaveBeenCalledOnce();
});

test('a client that asks for streaming accepts an ordinary JSON response', async () => {
  // A server that predates streaming, or a request it chose not to stream.
  const panels = createPanelClient(async (request) => {
    const { operations } = (await request.json()) as FateProtocolRequest;
    return Response.json({
      results: operations.map(({ id, ids }) => ({
        data: ids!.map((panel) => ({ id: panel, name: `Panel ${panel}` })),
        id,
        ok: true,
      })),
      version: 4,
    });
  }, true);
  const { results } = readPanels(panels, ['a', 'b']);

  expect((await results).map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
  expect(panels.client.store.read('Panel:b')).toMatchObject({ name: 'Panel b' });
  expect(panels.fetch).toHaveBeenCalledOnce();
});

test('a failure before any read runs is an ordinary error response when streaming', async () => {
  const server = createPanelServer(() => {
    throw new FateRequestError('UNAUTHORIZED', 'Sign in first.');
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

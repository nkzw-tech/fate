import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { dataView, list } from '../data-view.ts';
import {
  clientRoot,
  createClient,
  createHTTPTransport,
  FateRequestError,
  mutation,
  view,
} from '../index.ts';
import { createFateServer } from '../server.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createLiveEventBus } from '../server/live.ts';
import type { SourceDefinition } from '../server/source.ts';
import { singleSource } from './fixtures/single-source.ts';

type Person = { __typename: 'Person'; id: string; name: string };

const PersonView = view<Person>()({ id: true, name: true });
const outage = { code: 'INTERNAL_ERROR', message: 'Service down', status: 503 };
const fail = (): never => {
  throw new FateRequestError('INTERNAL_ERROR', outage.message, { status: outage.status });
};

/** A server whose source and mutation report an outage. A `context` that throws fails the whole request. */
const setup = ({ context }: { context?: () => void } = {}) => {
  const person = dataView<{ id: string; name: string }>('Person')({ id: true, name: true });
  const source: SourceDefinition<{ id: string; name: string }> = { id: 'id', view: person };
  const bus = createLiveEventBus();
  const server = createFateServer({
    context,
    live: { authorize: () => true, bus },
    mutations: { rename: { resolve: fail, type: 'Person' } },
    roots: { people: list(person) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([[source, { byIds: fail }]]),
    },
  });

  /** Forwards the events of one live stream, like the browser's EventSource. */
  class ServerEventSource extends EventTarget {
    readonly closed = new AbortController();

    constructor(url: string) {
      super();
      void this.read(url);
    }

    close() {
      this.closed.abort();
    }

    private async read(url: string) {
      const { signal } = this.closed;
      const { body } = await server.handleLiveRequest(new Request(url, { signal }));
      for await (const chunk of body!.pipeThrough(new TextDecoderStream())) {
        for (const [, type, data] of chunk.matchAll(/^event: (.*)\ndata: (.*)$/gm)) {
          this.dispatchEvent(new MessageEvent(type, { data }));
        }
      }
    }
  }

  const responses: Array<Response> = [];
  const onLiveError = vi.fn();
  const roots = { person: clientRoot<Person, 'Person'>('Person') };
  const mutations = { rename: mutation<Person, { id: string }, { id: string }>('Person') };
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    onLiveError,
    roots,
    transport: createHTTPTransport<{
      mutations: { rename: { input: { id: string }; output: { id: string } } };
    }>({
      eventSource: ServerEventSource as never,
      fetch: async (url, init) => {
        const request = new Request(url, init);
        const response = await (request.url.endsWith('/live')
          ? server.handleLiveRequest(request)
          : server.handleRequest(request));
        responses.push(response);
        return response;
      },
      url: 'http://localhost/fate',
    }),
    types: [{ fields: { name: 'scalar' }, type: 'Person' }],
  });
  return {
    bus,
    client,
    onLiveError,
    read: () => client.request({ person: { id: 'p1', view: PersonView } }),
    responses,
  };
};

test.fails('a failed read keeps the status set by the server', async () => {
  await expect(setup().read()).rejects.toMatchObject(outage);
});

test.fails('a failed mutation keeps the status set by the server', async () => {
  const { client } = setup();
  await expect(client.mutations.rename({ input: { id: 'p1' } })).rejects.toMatchObject(outage);
});

test.fails('a failed live update keeps the status set by the server', async () => {
  const { bus, client, onLiveError, responses } = setup();
  client.write('Person', { id: 'p1', name: 'Ada' }, new Set(['id', 'name']));
  onTestFinished(
    client.subscribeLiveView(PersonView, client.ref<Person>('Person', 'p1', PersonView)),
  );
  await vi.waitFor(() => expect(responses).toHaveLength(1));
  bus.update('Person', 'p1');
  await vi.waitFor(() => expect(onLiveError).toHaveBeenCalled());
  expect(onLiveError.mock.calls[0][0]).toMatchObject(outage);
});

test('a failure of the entire request keeps the status set by the server', async () => {
  const { read } = setup({ context: fail });
  await expect(read()).rejects.toMatchObject(outage);
});

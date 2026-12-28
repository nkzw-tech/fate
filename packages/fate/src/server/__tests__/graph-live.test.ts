import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { z } from 'zod';
import waitFor from '../../__tests__/waitFor.ts';
import { createGraphSource, createClientSource } from '../../codegen.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import {
  createFateServer,
  createFateFetchHandler,
  dataView,
  list,
  createLiveEventBus,
  liveConnectionTopic,
  liveOwnerTopic,
  defineGraph,
  resolver,
  FateFieldError,
  FateRequestError,
} from '../../server.ts';
import { createSourceRegistry } from '../executor.ts';

type Ticket = { __typename: 'Ticket'; id: string; title: string };
type Person = { __typename: 'Person'; id: string; label: string; tickets: Array<Ticket> };
const directory = defineGraph<{ Person: Person; Ticket: Ticket }>('directory', 1, {
  Person: { fields: { id: true, label: true, tickets: { listOf: 'Ticket' } }, live: true },
  Ticket: { fields: { id: true, title: true }, live: true },
});
function setup(live = true, ownerInvalidations?: ReadonlyArray<string>) {
  const bus = createLiveEventBus();
  const ticket = dataView<{ id: string; title: string }>('Ticket')({ id: true, title: true });
  const person = dataView<{ id: string; tickets: Array<{ id: string; title: string }> }>('Person')({
    id: true,
    label: resolver({
      args: z.strictObject({ language: z.string().optional() }),
      resolve: ({ id }: { id: string }, viewer: string) => {
        if (id === 'bad') {
          throw new FateFieldError('HIDDEN', 'Hidden');
        }
        return viewer + '-' + id;
      },
    }),
    tickets: list(ticket),
  });
  const people = { id: 'id', view: person };
  const tickets = { id: 'id', view: ticket };
  const firstStream = new AbortController();
  const authorizeOwner = vi.fn(
    (ctx: string) => ctx !== 'denied' && (ctx !== 'revoked' || !firstStream.signal.aborted),
  );
  const owner = createFateFetchHandler(
    createFateServer({
      context: ({ request }) => request.headers.get('viewer')!,
      fieldErrors: true,
      live: {
        authorize: ({ ctx, topic }) =>
          authorizeOwner(ctx) &&
          (ctx !== 'deny-owner' || topic.kind !== 'connection' || !!topic.args.filter),
        bus,
        ownerInvalidations,
      },
      roots: { people: list(person) },
      sources: {
        getSource: (view) => (view.typeName === 'Person' ? people : tickets),
        registry: createSourceRegistry<string>([
          [
            people,
            {
              byIds: async ({ ids }) => {
                if (ids.includes('missing')) {
                  throw new FateRequestError('NOT_FOUND', 'Owner details', { status: 410 });
                }
                return ids.map((id) => ({ id, tickets: [] }));
              },
            },
          ],
          [tickets, { byIds: async ({ ids }) => ids.map((id) => ({ id, title: 'test' })) }],
        ]),
      },
    }),
  );
  const streams: Array<AbortSignal> = [];
  const reads = vi.fn();
  const host = createFateServer({
    context: ({ request }) => request.headers.get('viewer')!,
    fieldErrors: true,
    graphs: [
      {
        byId: ['Person', 'Ticket'],
        fetch: async (request, viewer) => {
          request.headers.set('viewer', viewer);
          if (request.method === 'GET') {
            streams.push(request.signal);
            if (streams.length === 1) {
              request = new Request(request, {
                signal: AbortSignal.any([request.signal, firstStream.signal]),
              });
            }
          }
          if (!request.url.endsWith('/live')) {
            reads();
          }
          return owner(request);
        },
        graph: directory,
        live,
      },
    ],
    live: {
      authorize: ({ ctx, topic }) =>
        ctx !== 'blocked' &&
        (ctx !== 'scoped' || topic.kind !== 'global') &&
        (ctx !== 'deny-host' || topic.kind !== 'connection' || !!topic.args.filter),
      bus: createLiveEventBus(),
      ownerInvalidations,
    },
    roots: {},
    sources: {
      getSource() {
        throw new Error('unexpected');
      },
      registry: new Map(),
    },
  });
  const handle = createFateFetchHandler(host);
  const controls = vi.fn();
  function connect(viewer: string) {
    const transport = createHTTPTransport({
      fetch: async (url, init) => {
        const response = await handle(new Request(url, init));
        if (init?.method === 'POST') {
          controls();
        }
        return response;
      },
      headers: { viewer },
      url: 'http://inbox/fate',
    });

    return transport;
  }
  return { authorizeOwner, bus, connect, controls, firstStream, host, reads, streams };
}

test('two subscriptions share a stream per viewer and forward selected payloads without refetching', async () => {
  const { bus, connect, controls, reads, streams } = setup();
  const ada = connect('ada');
  const bob = connect('bob');
  const onData = vi.fn(),
    other = vi.fn(),
    onDelete = vi.fn(),
    onEvent = vi.fn();
  const stop = ada.subscribeById!('Person', '1', ['id', 'label'], undefined, { onData, onDelete });
  const listStop = ada.subscribeConnection!(
    'Person.tickets',
    'Ticket',
    { id: '1' },
    ['id', 'title'],
    undefined,
    { onEvent },
  );
  const bobStop = bob.subscribeById!('Person', '1', ['id', 'label'], undefined, { onData: other });
  await waitFor(() => expect(controls).toHaveBeenCalledTimes(2));
  expect(streams).toHaveLength(2);
  bus.update('Person', '1');
  bus.connection('Person.tickets', { id: '1' }).appendEdge('Ticket', '2', { cursor: 'next' });
  bus.delete('Person', '1', { revision: 6 });
  await waitFor(() => expect(onDelete).toHaveBeenCalledWith('1', 6));
  expect(onData).toHaveBeenCalledWith({ id: '1', label: 'ada-1' });
  expect(other).toHaveBeenCalledWith({ id: '1', label: 'bob-1' });
  expect(onEvent).toHaveBeenCalledWith({
    edge: { cursor: 'next', node: { id: '2', title: 'test' } },
    nodeType: 'Ticket',
    type: 'appendEdge',
  });
  expect(reads).not.toHaveBeenCalled();
  stop();
  expect(streams.every((s) => !s.aborted)).toBe(true);
  listStop();
  await waitFor(() => expect(streams.filter((s) => s.aborted)).toHaveLength(1));
  bobStop();
  await waitFor(() => expect(streams.every((s) => s.aborted)).toBe(true));
});

test.each(['blocked', 'denied', 'disabled'])(
  'ends a refused graph subscription (%s)',
  async (viewer) => {
    const { connect, streams } = setup(viewer !== 'disabled');
    const onClose = vi.fn(),
      onError = vi.fn();
    connect(viewer).subscribeById!('Person', '1', ['id'], undefined, {
      onClose,
      onData: vi.fn(),
      onError,
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'FORBIDDEN' }));
    expect(streams).toHaveLength(viewer === 'denied' ? 1 : 0);
    expect(streams.every((s) => s.aborted)).toBe(true);
  },
);

test('an unavailable graph owner retries admission and signals missed updates', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { authorizeOwner, bus, connect } = setup();
  authorizeOwner.mockImplementationOnce(() => {
    throw new Error('Private owner details.');
  });
  const onError = vi.fn();
  const onRecover = vi.fn();
  const onData = vi.fn();
  onTestFinished(
    connect('ada').subscribeById!('Person', '1', ['id'], undefined, {
      onData,
      onError,
      onRecover,
    }),
  );
  await waitFor(() =>
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: 'INTERNAL_ERROR', message: 'Graph subscription failed.' }),
    ),
  );
  await vi.advanceTimersByTimeAsync(1100);
  expect(onRecover).toHaveBeenCalledOnce();
  expect(authorizeOwner).toHaveBeenCalledTimes(2);
  bus.update('Person', '1');
  await waitFor(() => expect(onData).toHaveBeenCalledWith({ id: '1' }));
});

test('ends an invalid owner subscription without retrying', async () => {
  const { connect, controls } = setup();
  const onClose = vi.fn();
  const onError = vi.fn();
  onTestFinished(
    connect('ada').subscribeById!(
      'Person',
      '1',
      ['label'],
      { label: { language: 1 } },
      {
        onClose,
        onData: vi.fn(),
        onError,
      },
    ),
  );
  await waitFor(() => expect(onError).toHaveBeenCalled());
  expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(controls).toHaveBeenCalledTimes(1);
});

test('preserves the error code without owner details on an update', async () => {
  const { bus, connect, controls } = setup();
  const onError = vi.fn();
  onTestFinished(
    connect('ada').subscribeById!('Person', 'missing', ['id'], undefined, {
      onData: vi.fn(),
      onError,
    }),
  );
  await waitFor(() => expect(controls).toHaveBeenCalled());
  bus.update('Person', 'missing');
  await waitFor(() => expect(onError).toHaveBeenCalled());
  expect(onError).toHaveBeenCalledWith(
    expect.objectContaining({
      code: 'NOT_FOUND',
      message: 'Graph subscription failed.',
      status: 410,
    }),
  );
});

test('relays field errors with the original entity path', async () => {
  const { bus, connect, controls } = setup();
  const onData = vi.fn();
  onTestFinished(
    connect('ada').subscribeById!('Person', 'bad', ['id', 'label'], undefined, {
      fieldErrors: true,
      onData,
    }),
  );
  await waitFor(() => expect(controls).toHaveBeenCalled());
  bus.update('Person', 'bad');
  await waitFor(() =>
    expect(onData).toHaveBeenCalledWith({ id: 'bad', label: null }, undefined, [
      { code: 'HIDDEN', message: 'Hidden', path: ['label'] },
    ]),
  );
});

test('owner invalidation requires a live graph binding', () => {
  expect(() => setup(false, ['Person.tickets'])).toThrow('Person.tickets');
});

test.each(['scoped', 'deny-host', 'deny-owner'])(
  'both graphs must allow owner invalidations (%s)',
  async (viewer) => {
    const { bus, connect, controls } = setup(true, ['Person.tickets']);
    const onEvent = vi.fn();
    const args = { filter: 'open', id: '1' };
    onTestFinished(
      connect(viewer).subscribeConnection!('Person.tickets', 'Ticket', args, ['id'], undefined, {
        onEvent,
      }),
    );
    await waitFor(() => expect(controls).toHaveBeenCalled());
    bus.invalidateOwner('Person.tickets', '1');
    bus.connection('Person.tickets', args).deleteEdge('Ticket', 'end');
    await waitFor(() =>
      expect(onEvent).toHaveBeenCalledWith({ id: 'end', nodeType: 'Ticket', type: 'deleteEdge' }),
    );
    expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual(
      viewer === 'scoped' ? ['invalidate', 'deleteEdge'] : ['deleteEdge'],
    );
  },
);

test('preserves a host restriction to the exact owner list across the relay', async () => {
  const { bus, connect, controls } = setup();
  const onEvent = vi.fn();
  onTestFinished(
    connect('scoped').subscribeConnection!(
      'Person.tickets',
      'Ticket',
      { id: '1' },
      ['id'],
      undefined,
      { onEvent },
    ),
  );
  await waitFor(() => expect(controls).toHaveBeenCalled());
  bus.connection('Person.tickets').deleteEdge('Ticket', 'global');
  bus.connection('Person.tickets', { id: '1' }).deleteEdge('Ticket', 'own');
  await waitFor(() =>
    expect(onEvent).toHaveBeenCalledWith({ id: 'own', nodeType: 'Ticket', type: 'deleteEdge' }),
  );
  expect(onEvent).toHaveBeenCalledTimes(1);
});

test.each(['ada', 'revoked'])(
  're-admits the downstream list after the owner disconnects (%s)',
  async (viewer) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { bus, connect, controls, firstStream, reads } = setup();
    const client = connect(viewer);
    const onClose = vi.fn();
    const onError = vi.fn();
    const onEvent = vi.fn();
    const onRecover = vi.fn();
    onTestFinished(
      client.subscribeConnection!('Person.tickets', 'Ticket', { id: '1' }, ['id'], undefined, {
        onClose,
        onError,
        onEvent,
        onRecover,
      }),
    );
    const recoverRecord = vi.fn();
    if (viewer === 'ada') {
      onTestFinished(
        client.subscribeById!('Ticket', 'own', ['id', 'title'], undefined, {
          onData: vi.fn(),
          onRecover: recoverRecord,
        }),
      );
    }
    await waitFor(() => expect(controls).toHaveBeenCalledTimes(1));
    firstStream.abort();
    // Advance both retry timers. Each first retry takes at most one second.
    await vi.advanceTimersByTimeAsync(2100);
    expect(controls).toHaveBeenCalledTimes(2);
    if (viewer === 'revoked') {
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'FORBIDDEN' }));
      expect(onRecover).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(onRecover).toHaveBeenCalledTimes(1));
      expect(recoverRecord).toHaveBeenCalledTimes(1);
      expect(reads).not.toHaveBeenCalled();
      bus.connection('Person.tickets', { id: '1' }).deleteEdge('Ticket', 'own');
      await waitFor(() =>
        expect(onEvent).toHaveBeenCalledWith({ id: 'own', nodeType: 'Ticket', type: 'deleteEdge' }),
      );
      expect(onClose).not.toHaveBeenCalled();
    }
  },
);

test('only published list procedures belong to the graph', async () => {
  const orders = dataView<{ id: string }>('Order')({ id: true });
  const source = { id: 'id', view: orders };
  const bus = createLiveEventBus();
  const start = (procedure: string) =>
    createFateServer({
      graphs: [{ byId: ['Person', 'Ticket'], fetch: vi.fn(), graph: directory }],
      live: { authorize: () => true, bus },
      roots: { [procedure]: list(orders) },
      sources: {
        getSource: () => source,
        registry: createSourceRegistry([[source, { byIds: async () => [] }]]),
      },
    });
  for (const procedure of ['Person', 'Person.orders']) {
    const host = start(procedure);
    const topic = liveConnectionTopic(procedure, {});
    expect(await host.authorizeTopic({ request: new Request('https://host/live'), topic })).toBe(
      true,
    );
    const handle = createFateFetchHandler(host);
    const registered = vi.fn();
    const client = createHTTPTransport({
      fetch: async (url, init) => {
        const response = await handle(new Request(url, init));
        if (init?.method === 'POST') {
          registered();
        }
        return response;
      },
      url: 'https://host/fate',
    });
    const onEvent = vi.fn();
    onTestFinished(
      client.subscribeConnection!(procedure, 'Order', {}, ['id'], undefined, { onEvent }),
    );
    await waitFor(() => expect(registered).toHaveBeenCalled());
    bus.connection(procedure).invalidate();
    await waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: 'invalidate' }));
  }
  expect(() => start('Person.tickets')).toThrow(/Conflicting.*Person.tickets/);
});

test('Void consumers relay native subscriptions without republishing a local Void topic', () => {
  const { host } = setup();
  const code = createClientSource({
    moduleExports: { fate: host },
    moduleName: './app.ts',
    transport: 'void',
  });
  expect(code).toContain('subscribeById: (type, ...args) => select(graphRoutes.get(type))');
  expect(code).toContain('connectLiveStream');
  expect(code).not.toContain(' mutation,');
  const publish = (transport: 'native' | 'void') =>
    createGraphSource({
      moduleExports: { fate: host, Graph: directory },
      name: 'host',
      transport,
      types: './public.ts',
    });
  expect(publish('native')).toContain('"live": true');
  expect(publish('void')).not.toContain('"live": true');
});

test('Void owners use a separate stream and admit only authorized published topics', async () => {
  const graph = defineGraph<{ Person: Person; Ticket: Ticket }>('directory', 1, {
    Person: { fields: { id: true, label: true, tickets: { listOf: 'Ticket' } }, live: 'void' },
    Ticket: { fields: { id: true, title: true }, live: 'void' },
  });
  const requests: Array<Request> = [];
  const cancel = vi.fn();
  const controller = new AbortController();
  const host = createFateServer({
    context: () => 'ada',
    graphs: [
      {
        byId: ['Person', 'Ticket'],
        async fetch(req, ctx) {
          expect(ctx).toBe('ada');
          requests.push(req);
          return new Response(new ReadableStream({ cancel }), {
            headers: { 'content-type': 'text/event-stream', 'set-cookie': 'owner=private' },
          });
        },
        graph,
        async live(request, { authorize, body, fetch }) {
          if (request.method === 'GET') {
            return fetch(request);
          }
          const { topics } = body as { topics: Array<string> };
          return Response.json(
            await Promise.all(topics.map(async (topic) => (await authorize(topic))?.status ?? 200)),
          );
        },
      },
    ],
    live: {
      authorize: ({ topic }) => {
        if (topic.kind === 'entity' && topic.id === 'unavailable') {
          throw new Error('Private policy error.');
        }
        return topic.kind === 'entity' ? topic.id === '1' : topic.kind === 'connection';
      },
      bus: createLiveEventBus(),
      ownerInvalidations: ['Person.tickets'],
      session: () => ({
        expiresAt: Date.now() + 30 * 86_400_000,
        key: 'ada',
        signal: controller.signal,
      }),
    },
    roots: {},
    sources: {
      getSource() {
        throw new Error('unexpected');
      },
      registry: new Map(),
    },
  });
  const url = 'https://blog/fate/live?graph=directory';
  const post = await host.handleLiveRequest(
    new Request(url, {
      body: JSON.stringify({
        topics: [
          'entity:Person:1',
          'entity:Person:unavailable',
          'entity:Person:2',
          'entity:Post:1',
          liveConnectionTopic('Person.tickets', { id: '1' }),
          'connection:Person.tickets:*',
          'connection:Person.other:*',
          liveOwnerTopic('Person.tickets', '1'),
          liveOwnerTopic('Person.other', '1'),
        ],
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  expect(await post.json()).toEqual([200, 503, 403, 403, 200, 403, 403, 200, 403]);
  expect(await host.authorizeTopic({ request: new Request(url), topic: 'entity:Person:1' })).toBe(
    false,
  );
  expect((await host.handleLiveRequest(new Request(url + 'x'))).status).toBe(404);
  const get = await host.handleLiveRequest(new Request(url + '&connectionId=test-connection'));
  expect(get.headers.has('set-cookie')).toBe(false);
  expect(requests).toHaveLength(1);
  expect(new URL(requests[0].url).pathname).toBe('/fate-live');
  expect(requests[0].headers.get('x-fate-hops')).toBe('1');
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(requests[0].signal.aborted).toBe(false);
  const reader = get.body!.getReader();
  const pending = reader.read();
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(requests[0].signal.aborted).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
  for (const transport of ['native', 'void'] as const) {
    const code = createClientSource({
      moduleExports: { fate: host },
      moduleName: './app.ts',
      transport,
    });
    expect(code).toContain('connectLiveStream');
    expect(code).toContain('ownerInvalidations: ["Person.tickets"]');
    expect(code).toContain('["Person","directory"]');
    expect(code).toContain('["Person.tickets","directory"]');
    expect(
      createGraphSource({
        moduleExports: { fate: host, Graph: graph },
        name: 'blog',
        transport,
        types: './app.ts',
      }),
    ).not.toContain('"live":');
  }
});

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
function setup(live = true) {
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
  const owner = createFateFetchHandler(
    createFateServer({
      context: ({ request }) => request.headers.get('viewer')!,
      fieldErrors: true,
      live: {
        authorize: ({ ctx }) =>
          ctx !== 'denied' && (ctx !== 'revoked' || !firstStream.signal.aborted),
        bus,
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
                  throw new FateRequestError('NOT_FOUND', 'Owner details');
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
        ctx !== 'blocked' && (ctx !== 'scoped' || topic.kind !== 'global'),
      bus: createLiveEventBus(),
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
  return { bus, connect, controls, firstStream, host, reads, streams };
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
    expect.objectContaining({ code: 'NOT_FOUND', message: 'Graph subscription failed.' }),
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

test('Void subscribes to graph owners through the native relay and publishes reads only', () => {
  const { host } = setup();
  const code = createClientSource({
    moduleExports: { fate: host },
    moduleName: './app.ts',
    transport: 'void',
  });
  expect(code).toContain('subscribeById: (type, ...args) => select(type)');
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

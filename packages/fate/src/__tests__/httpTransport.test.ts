import { expect, test, vi } from 'vite-plus/test';
import { withAliasSupport } from '../alias-transport.ts';
import { createClient } from '../client.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { liveConnectionTopic, liveEntityTopic, liveGlobalConnectionTopic } from '../liveTopics.ts';
import { FateEntityError } from '../protocol.ts';
import { LiveSince, ReadTime, ReconcilesLiveUpdates } from '../transport.ts';
import { view } from '../view.ts';
import waitFor from './waitFor.ts';

const jsonResponse = (data: unknown) =>
  new Response(JSON.stringify(data), {
    headers: { 'content-type': 'application/json' },
  });

const requestHeadersFor = async (
  headers: HeadersInit | (() => HeadersInit | Promise<HeadersInit>),
) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    jsonResponse({
      results: [{ data: { id: '1' }, id: '1', ok: true }],
      version: 4,
    }),
  );
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    fetch,
    headers,
    url: '/fate',
  });

  await transport.fetchQuery?.('viewer', new Set(['id']));

  const calls = fetch.mock.calls;
  return new Headers(calls[0]?.[1]?.headers);
};

type TestLiveConnector = Exclude<
  NonNullable<Parameters<typeof createHTTPTransport>[0]['live']>,
  boolean
>;

class MockEventSource {
  static instances: Array<MockEventSource> = [];

  readonly listeners = new Map<string, Set<(event: Event) => void>>();
  closed = false;
  readyState = 0;

  constructor(
    readonly url: string,
    readonly options?: { withCredentials?: boolean },
  ) {
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  close() {
    this.closed = true;
  }

  emit(type: string, event: Event = new Event(type)) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  ready(id: string = crypto.randomUUID()) {
    this.emit('ready', new MessageEvent('ready', { data: id }));
  }

  message(data: unknown, type = 'message') {
    this.emit(type, { data: JSON.stringify(data) } as MessageEvent);
  }

  removeEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.get(type)?.delete(listener);
  }
}

const resetMockEventSource = () => {
  MockEventSource.instances = [];
  return MockEventSource;
};

const liveControlFetch = () =>
  vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    return jsonResponse({
      accepted: true,
      connectionId: body.connectionId,
      results: body.operations.map(
        (operation: { id: string; kind: 'subscribe' | 'unsubscribe'; topic?: string }) => ({
          id: operation.id,
          kind: operation.kind,
          ok: true,
          ...(operation.topic && { topic: operation.topic }),
        }),
      ),
      version: 4,
    });
  });

const liveConnector = () =>
  ((url, options) => {
    const EventSourceCtor = options?.eventSource ?? MockEventSource;
    const fetch = options?.fetch ?? globalThis.fetch;
    const connectionId = crypto.randomUUID();
    const sourceUrl = new URL(String(url), 'http://local');
    sourceUrl.searchParams.set('connectionId', connectionId);
    const source = new EventSourceCtor(sourceUrl.href, {
      withCredentials: options?.withCredentials,
    });
    const open = new Promise<void>((resolve, reject) => {
      source.addEventListener('open', () => resolve());
      source.addEventListener('error', (event) => {
        options?.onError?.(event);
        reject(new Error('live: stream failed to open.'));
      });
    });
    const subscriptions = new Map<string, { onEvent?: (event: any) => void; topic: string }>();
    let pending: Array<{ id: string; resolve: () => void; topic: string }> = [];
    let scheduled = false;
    const enqueue = (id: string, topic: string) =>
      new Promise<void>((resolve) => {
        pending.push({ id, resolve, topic });
        if (scheduled) {
          return;
        }
        scheduled = true;
        queueMicrotask(async () => {
          scheduled = false;
          const batch = pending;
          pending = [];
          await fetch(String(url), {
            body: JSON.stringify({
              connectionId,
              operations: batch.map((entry) => ({
                id: entry.id,
                kind: 'subscribe',
                topic: entry.topic,
              })),
            }),
            method: 'POST',
          });
          for (const entry of batch) {
            entry.resolve();
          }
        });
      });
    source.addEventListener('message', (event) => {
      const data = JSON.parse(String((event as MessageEvent).data));
      const subscription = subscriptions.get(data.subscriptionId);
      if (subscription && subscription.topic === data.topic) {
        subscription.onEvent?.(data);
      }
    });

    return {
      async subscribe({ id, onEvent, topic }) {
        subscriptions.set(id, { onEvent, topic });
        await open;
        await enqueue(id, topic);
        return async () => {
          subscriptions.delete(id);
          await fetch(String(url), {
            body: JSON.stringify({
              connectionId,
              operations: [{ id, kind: 'unsubscribe' }],
            }),
            method: 'POST',
          });
          source.close();
        };
      },
    };
  }) satisfies TestLiveConnector;

const openLiveStream = async () => {
  await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
  const source = MockEventSource.instances[0]!;
  source.emit('open');
  source.ready('issued');
  return source;
};

test('repeated 413s limit parallel retries and skip canceled reads', async () => {
  const canceled = new AbortController();
  const sent: Array<string> = [];
  let active = 0;
  let peak = 0;
  const transport = createHTTPTransport({
    fetch: async (_, init) => {
      const { operations } = JSON.parse(String(init?.body));
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (operations.length > 1) {
        canceled.abort();
        return new Response(null, { status: 413 });
      }
      const [{ id, name }] = operations;
      sent.push(name);
      return jsonResponse({ results: [{ data: name, id, ok: true }], version: 4 });
    },
    url: '/fate',
  });
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const reads = names.map((name) => transport.fetchQuery!(name, []));
  const dropped = transport.fetchQuery!('dropped', [], undefined, { signal: canceled.signal });
  await expect(dropped).rejects.toMatchObject({ name: 'AbortError' });
  expect(await Promise.all(reads)).toEqual(names);
  expect(sent.toSorted()).toEqual(names);
  expect(peak).toBe(2);
});

test('split reads keep the arguments sent in the original request', async () => {
  const args = { filter: 'original' };
  const transport = createHTTPTransport({
    fetch: async (_, init) => {
      const { operations } = JSON.parse(String(init?.body));
      if (operations.length > 1) {
        args.filter = 'changed';
        return new Response(null, { status: 413 });
      }
      const [{ args: data, id }] = operations;
      return jsonResponse({ results: [{ data, id, ok: true }], version: 4 });
    },
    url: '/fate',
  });
  const reads = ['a', 'b'].map((name) => transport.fetchQuery!(name, [], args));
  expect(await Promise.all(reads)).toEqual([{ filter: 'original' }, { filter: 'original' }]);
});

// Drive each posted task explicitly so the test doesn't depend on browser scheduling.
const browserTasks = () => {
  const tasks: Array<() => void> = [];
  vi.stubGlobal('window', {});
  vi.stubGlobal(
    'MessageChannel',
    class {
      port1 = { close: vi.fn(), onmessage: null as (() => void) | null };
      port2 = { close: vi.fn(), postMessage: () => tasks.push(() => this.port1.onmessage?.()) };
    },
  );
  return tasks;
};

test.each([false, true])(
  'waits for two quiet tasks or the batch budget (expired: %s)',
  async (expired) => {
    vi.useFakeTimers();
    const tasks = browserTasks();
    try {
      const sent: Array<Array<string>> = [];
      const transport = createHTTPTransport({
        batchAcrossTasks: true,
        fetch: async (_, init) => {
          const { operations }: { operations: Array<{ id: string; name: string }> } = JSON.parse(
            String(init?.body),
          );
          sent.push(operations.map((op) => op.name));
          return jsonResponse({
            results: operations.map(({ id, name }) => ({ data: name, id, ok: true })),
            version: 4,
          });
        },
        url: '/fate',
      });
      const first = transport.fetchQuery!('first', []);
      tasks.shift()!();
      await vi.advanceTimersByTimeAsync(expired ? 5 : 0);
      const controller = new AbortController();
      const cancelled = transport.fetchQuery!('cancelled', [], undefined, {
        signal: controller.signal,
      });
      controller.abort();
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      const last = transport.fetchQuery!('last', []);
      expect(sent).toEqual([]);
      tasks.shift()!();
      if (!expired) {
        tasks.shift()!();
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toEqual([]);
        tasks.shift()!();
      }
      expect(tasks).toHaveLength(0);
      expect(await Promise.all([first, last])).toEqual(['first', 'last']);
      expect(sent).toEqual([['first', 'last']]);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);

test('writes flush waiting browser reads and server reads keep microtask batching', async () => {
  vi.useFakeTimers();
  try {
    const sent: Array<string> = [];
    const create = () =>
      createHTTPTransport<{ mutations: { edit: { input: string; output: string } } }>({
        batchAcrossTasks: true,
        fetch: async (_, init) => {
          const {
            operations: [{ id, name }],
          } = JSON.parse(String(init?.body));
          sent.push(name);
          return jsonResponse({ results: [{ data: name, id, ok: true }], version: 4 });
        },
        url: '/fate',
      });
    const server = create().fetchQuery!('server', []);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(['server']);
    const tasks = browserTasks();
    const client = create();
    const read = client.fetchQuery!('read', []);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(['server']);
    const write = client.mutate!('edit', 'input', new Set());
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(['server', 'read', 'edit']);
    await Promise.all([server, read, write]);
    const next = client.fetchQuery!('next', []);
    tasks.shift()!(); // A queued message from the flushed batch.
    tasks.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(['server', 'read', 'edit']);
    tasks.shift()!();
    expect(await next).toBe('next');
    expect(tasks).toHaveLength(0);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test('never splits writes or retries a generic bad request', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 413 }))
    .mockResolvedValueOnce(new Response(null, { status: 400 }));
  const transport = createHTTPTransport<{ mutations: { edit: { input: string; output: string } } }>(
    { fetch, url: '/fate' },
  );
  const writes = ['a', 'b'].map((name) => transport.mutate!('edit', name, new Set()));
  const reads = ['a', 'b'].map((name) => transport.fetchQuery!(name, []));
  expect(await Promise.allSettled([...writes, ...reads])).toMatchObject(
    [413, 413, 400, 400].map((status) => ({ reason: { status }, status: 'rejected' })),
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('batches native HTTP operations in the same microtask', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    jsonResponse({
      results: [
        { data: [{ id: '1' }], id: '1', ok: true },
        {
          data: {
            items: [],
            pagination: { hasNext: false, hasPrevious: false },
          },
          id: '2',
          ok: true,
        },
      ],
      version: 4,
    }),
  );
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    fetch,
    url: '/fate',
  });

  await Promise.all([
    transport.fetchById('Post', ['1'], new Set(['id'])),
    transport.fetchList?.('posts', new Set(['id'])),
  ]);

  expect(fetch).toHaveBeenCalledTimes(1);
  const calls = fetch.mock.calls;
  expect(JSON.parse((calls[0]?.[1]?.body as string) ?? '{}')).toEqual({
    operations: [
      {
        id: '1',
        ids: ['1'],
        kind: 'byId',
        select: ['id'],
        type: 'Post',
      },
      {
        id: '2',
        kind: 'list',
        name: 'posts',
        select: ['id'],
      },
    ],
    version: 4,
  });
});

test('normalizes native HTTP custom headers', async () => {
  const headers = await requestHeadersFor(
    () =>
      new Headers([
        ['authorization', 'Bearer apple'],
        ['x-session', 'banana'],
      ]),
  );

  expect(headers.get('authorization')).toBe('Bearer apple');
  expect(headers.get('content-type')).toBe('application/json');
  expect(headers.get('x-session')).toBe('banana');
});

test('normalizes tuple array headers for native HTTP requests', async () => {
  const headers = await requestHeadersFor([['authorization', 'Bearer apple']]);

  expect(headers.get('authorization')).toBe('Bearer apple');
});

test('raises protocol errors from failed operation results', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    jsonResponse({
      results: [
        {
          error: { code: 'NOT_FOUND', message: 'Missing.' },
          id: '1',
          ok: false,
        },
      ],
      version: 4,
    }),
  );
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    fetch,
    url: '/fate',
  });

  await expect(transport.fetchQuery?.('viewer', new Set(['id']))).rejects.toThrowError('Missing.');
});

test('omits native SSE live support when disabled', () => {
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    live: false,
    url: '/fate',
  });

  expect(transport.subscribeById).toBeUndefined();
});

test.each([
  [false, 7, 4, 4],
  [true, 7, 4, 4],
  [false, undefined, 4, 0],
  [true, undefined, 4, 0],
  [false, undefined, undefined, undefined],
] as const)(
  'combines read times across partial alias results (streaming: %s, reads: %s, %s)',
  async (streaming, first, second, expected) => {
    const transport = withAliasSupport(
      createHTTPTransport({
        fetch: async () => {
          const results = [
            { data: { title: 'Original' }, id: '1', ok: true, readAt: first },
            {
              data: { title: null },
              error: { code: 'INTERNAL_ERROR', message: 'Unavailable' },
              fieldErrors: [{ message: 'Unavailable', path: ['title'] }],
              id: '2',
              ok: false,
              readAt: second,
            },
          ];
          return streaming
            ? new Response(
                results
                  .reverse()
                  .map((result) => JSON.stringify(result))
                  .join('\n') + '\n',
                { headers: { 'content-type': 'application/x-ndjson' } },
              )
            : jsonResponse({ results, version: 4 });
        },
        streaming,
        url: '/fate',
      }),
    );
    const time = {};
    await expect(
      transport.fetchQuery!('viewer', ['title', 'alternative:title'], undefined, {
        [ReadTime]: time,
      }),
    ).rejects.toThrow('Unavailable');
    expect(time).toEqual({ at: expected });
  },
);

test('checks the initial read time for every live connector topic and coalesces simultaneous gaps', async () => {
  const calls: Array<[string, number | undefined]> = [];
  const transport = createHTTPTransport({
    live: () => ({
      async subscribe({ id, onStatus, since }) {
        calls.push([id, since]);
        onStatus!({ missed: true, state: 'live' });
        return () => {};
      },
    }),
    ownerInvalidations: ['Post.comments'],
    url: '/fate',
  });
  const recover = vi.fn(async () => {});
  const entity = transport.subscribeById!('Post', '1', ['title'], undefined, {
    [LiveSince]: 6,
    onData: vi.fn(),
    onRecover: recover,
  });
  const list = transport.subscribeConnection!(
    'Post.comments',
    'Comment',
    { id: '1' },
    ['text'],
    undefined,
    { [LiveSince]: 0, onEvent: vi.fn(), onRecover: recover },
  );
  await Promise.resolve();
  expect(calls).toEqual([
    ['1', 6],
    ['2', 0],
    ['2:global', 0],
    ['2:owner', 0],
  ]);
  expect(recover).toHaveBeenCalledTimes(2);
  entity();
  list();
});

test('handles named native SSE live entity events emitted by the server', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    jsonResponse({
      results: [{ data: null, id: '1', ok: true }],
      version: 4,
    }),
  );
  const onData = vi.fn();
  const onDelete = vi.fn();
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    url: 'http://local/fate',
  });

  const dispose = transport.subscribeById?.('Post', '1', new Set(['id', 'title']), undefined, {
    [LiveSince]: 9,
    onData,
    onDelete,
  });

  const source = await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const postCall = fetch.mock.calls[0];
  expect(postCall[0]).toBe('http://local/fate/live');
  expect(JSON.parse(String(postCall[1]?.body ?? '{}'))).toEqual({
    connectionId: 'issued',
    operations: [
      {
        entityId: '1',
        id: '1',
        kind: 'subscribe',
        select: ['id', 'title'],
        since: 9,
        type: 'Post',
      },
    ],
    version: 4,
  });

  source.message(
    {
      event: { data: { id: '1', title: 'One' }, select: ['id', 'title'], type: 'update' },
      id: '1',
      kind: 'next',
    },
    'next',
  );
  source.message(
    {
      event: { delete: true, id: '1', type: 'delete' },
      id: '1',
      kind: 'next',
    },
    'next',
  );

  expect(onData).toHaveBeenCalledWith({ id: '1', title: 'One' }, ['id', 'title']);
  expect(onDelete).toHaveBeenCalledWith('1');
  dispose?.();
});

test('subscribes after the native SSE stream recovers from an initial error', async () => {
  const fetch = liveControlFetch();
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    url: 'http://local/fate',
  });
  const handlers = { [LiveSince]: 9, onData: vi.fn(), onError: vi.fn() };
  const dispose = transport.subscribeById!('Post', '1', new Set(['id']), undefined, handlers);
  const source = MockEventSource.instances[0]!;
  try {
    source.emit('error');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handlers.onError).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();

    source.emit('open');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(fetch).not.toHaveBeenCalled();
    source.ready();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const [, init] = fetch.mock.calls[0]!;
    expect(JSON.parse(String(init?.body)).operations).toEqual([
      { entityId: '1', id: '1', kind: 'subscribe', resume: true, select: ['id'], type: 'Post' },
    ]);
    source.message({ event: { data: { id: '1' } }, id: '1', kind: 'next' }, 'next');
    expect(handlers.onData).toHaveBeenCalledWith({ id: '1' });
  } finally {
    dispose();
  }
  expect(source.closed).toBe(true);
});

test('closes the native SSE stream without unsubscribing from a closed connection', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    jsonResponse({
      results: [{ data: null, id: '1', ok: true }],
      version: 4,
    }),
  );
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    url: 'http://local/fate',
  });
  const handlers = { onData: vi.fn(), onError: vi.fn() };

  const disposeA = transport.subscribeById?.('Post', '1', new Set(['id']), undefined, handlers);
  const disposeB = transport.subscribeById?.('Post', '2', new Set(['id']), undefined, handlers);
  const source = await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

  const operations = () =>
    fetch.mock.calls.flatMap(([, init]) => JSON.parse(String(init?.body)).operations);

  disposeA?.();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(operations()[2]).toMatchObject({ kind: 'unsubscribe' });
  expect(source.closed).toBe(false);

  // Removing the last subscription closes the stream, which ends every
  // subscription on the server; the connection is gone for later requests.
  disposeB?.();
  expect(source.closed).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(handlers.onError).not.toHaveBeenCalled();

  // Disposing two subscriptions in the same tick closes the stream too.
  const disposeC = transport.subscribeById?.('Post', '3', new Set(['id']), undefined, handlers);
  const disposeD = transport.subscribeById?.('Post', '4', new Set(['id']), undefined, handlers);
  await waitFor(() => expect(MockEventSource.instances).toHaveLength(2));
  MockEventSource.instances[1]!.ready();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  disposeC?.();
  disposeD?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(MockEventSource.instances[1]!.closed).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(handlers.onError).not.toHaveBeenCalled();
});

test.each(['subscribe', 'unsubscribe', 'reconnect'] as const)(
  'skips native %s requests when the stream closes while headers resolve',
  async (operation) => {
    const pendingHeaders = Promise.withResolvers<HeadersInit>();
    const headers = vi.fn<() => HeadersInit | Promise<HeadersInit>>(() => ({}));
    const fetch = liveControlFetch();
    const transport = createHTTPTransport({
      eventSource: resetMockEventSource(),
      fetch,
      headers,
      url: 'http://local/fate',
    });
    const handlers = { onData: vi.fn(), onError: vi.fn() };
    const disposeA = transport.subscribeById?.('Post', '1', new Set(['id']), undefined, handlers);
    const disposeB = transport.subscribeById?.('Post', '2', new Set(['id']), undefined, handlers);
    const source = await openLiveStream();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    headers.mockImplementationOnce(() => pendingHeaders.promise);
    let disposeC: (() => void) | undefined;
    if (operation === 'subscribe') {
      disposeC = transport.subscribeById?.('Post', '3', new Set(['id']), undefined, handlers);
    } else if (operation === 'unsubscribe') {
      disposeA?.();
    } else {
      source.ready();
    }
    await waitFor(() => expect(headers).toHaveBeenCalledTimes(2));

    disposeA?.();
    disposeB?.();
    disposeC?.();
    expect(source.closed).toBe(true);
    pendingHeaders.resolve({});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(handlers.onError).not.toHaveBeenCalled();

    const disposeNext = transport.subscribeById?.(
      'Post',
      '4',
      new Set(['id']),
      undefined,
      handlers,
    );
    MockEventSource.instances[1]!.ready();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(MockEventSource.instances[1]!.closed).toBe(false);
    disposeNext?.();
  },
);

test.each([
  { closed: false, failure: 'response' },
  { closed: false, failure: 'network' },
  { closed: true, failure: 'response' },
  { closed: true, failure: 'network' },
] as const)(
  'handles native control $failure failures with closed=$closed',
  async ({ closed, failure }) => {
    const pendingResponse = Promise.withResolvers<Response>();
    const fetch = liveControlFetch();
    const transport = createHTTPTransport({
      eventSource: resetMockEventSource(),
      fetch,
      url: 'http://local/fate',
    });
    const handlers = { onData: vi.fn(), onError: vi.fn() };
    const disposeA = transport.subscribeById?.('Post', '1', new Set(['id']), undefined, handlers);
    const disposeB = transport.subscribeById?.('Post', '2', new Set(['id']), undefined, handlers);
    const source = await openLiveStream();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    fetch.mockImplementationOnce(() => pendingResponse.promise);
    disposeA?.();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    if (closed) {
      disposeB?.();
    }
    expect(source.closed).toBe(closed);

    const nextHandlers = { onData: vi.fn(), onError: vi.fn() };
    const disposeNext = transport.subscribeById?.(
      'Post',
      '3',
      new Set(['id']),
      undefined,
      nextHandlers,
    );
    if (closed) {
      MockEventSource.instances[1]!.ready();
    }
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));

    const message = 'Live connection not found.';
    if (failure === 'response') {
      pendingResponse.resolve(new Response(message, { status: 404 }));
    } else {
      pendingResponse.reject(new Error(message));
    }
    await new Promise((resolve) => setTimeout(resolve, 0));

    if (closed) {
      expect(handlers.onError).not.toHaveBeenCalled();
      expect(nextHandlers.onError).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(nextHandlers.onError).toHaveBeenCalledTimes(1));
      expect(handlers.onError).toHaveBeenCalledTimes(1);
      expect(nextHandlers.onError).toHaveBeenCalledWith(expect.objectContaining({ message }));
    }
    disposeB?.();
    disposeNext?.();
  },
);

test('handles named native SSE live connection events emitted by the server', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    jsonResponse({
      results: [{ data: null, id: '1', ok: true }],
      version: 4,
    }),
  );
  const onEvent = vi.fn();
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    live: true,
    url: 'http://local/fate',
  });

  const dispose = transport.subscribeConnection?.(
    'posts',
    'Post',
    { categoryId: 'fruit' },
    new Set(['id', 'title']),
    undefined,
    { [LiveSince]: 12, onEvent },
  );

  const source = await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const postCall = fetch.mock.calls[0];
  expect(JSON.parse(String(postCall[1]?.body ?? '{}')).operations).toEqual([
    {
      args: { categoryId: 'fruit' },
      id: '1',
      kind: 'subscribeConnection',
      procedure: 'posts',
      select: ['id', 'title'],
      since: 12,
      type: 'Post',
    },
  ]);

  source.message(
    {
      event: {
        edge: {
          cursor: 'cursor-1',
          node: { id: '1', title: 'One' },
        },
        nodeType: 'Post',
        type: 'appendEdge',
      },
      id: '1',
      kind: 'connection',
    },
    'connection',
  );

  expect(onEvent).toHaveBeenCalledWith({
    edge: {
      cursor: 'cursor-1',
      node: { id: '1', title: 'One' },
    },
    nodeType: 'Post',
    type: 'appendEdge',
  });
  dispose?.();
});

test('handles named native SSE protocol errors emitted by the server', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    jsonResponse({
      results: [{ data: null, id: '1', ok: true }],
      version: 4,
    }),
  );
  const onError = vi.fn();
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    url: 'http://local/fate',
  });

  const dispose = transport.subscribeById?.('Post', '1', new Set(['id']), undefined, {
    onData: vi.fn(),
    onError,
  });

  const source = await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

  source.message(
    {
      error: {
        code: 'BAD_REQUEST',
        message: 'Invalid live subscription.',
      },
      id: '1',
      kind: 'error',
    },
    'error',
  );

  expect(onError).toHaveBeenCalledWith(
    expect.objectContaining({
      code: 'BAD_REQUEST',
      message: 'Invalid live subscription.',
    }),
  );
  dispose?.();
});

test('subscribes to live connector entity topics', async () => {
  const fetch = liveControlFetch();
  const onData = vi.fn();
  const onDelete = vi.fn();
  const topic = liveEntityTopic('Post', '1');
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    live: liveConnector(),
    url: 'http://local/fate',
  });

  const dispose = transport.subscribeById?.('Post', '1', new Set(['id', 'title']), undefined, {
    onData,
    onDelete,
  });

  const source = await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const calls = fetch.mock.calls;
  expect(JSON.parse(String(calls[0]?.[1]?.body ?? '{}')).operations).toEqual([
    { id: '1', kind: 'subscribe', topic },
  ]);

  source.message({
    data: { data: { id: '1', title: 'One' }, id: '1' },
    subscriptionId: '1',
    topic,
    type: 'update',
  });
  source.message({
    data: { id: '1' },
    subscriptionId: '1',
    topic,
    type: 'delete',
  });

  expect(onData).toHaveBeenCalledWith({ id: '1', title: 'One' });
  expect(onDelete).toHaveBeenCalledWith('1');
  dispose?.();
});

test('subscribes to live connector connection topics', async () => {
  const fetch = liveControlFetch();
  const onEvent = vi.fn();
  const specificTopic = liveConnectionTopic('posts', { categoryId: 'fruit' });
  const globalTopic = liveGlobalConnectionTopic('posts');
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    live: liveConnector(),
    url: 'http://local/fate',
  });

  const dispose = transport.subscribeConnection?.(
    'posts',
    'Post',
    { categoryId: 'fruit' },
    new Set(['id', 'title']),
    undefined,
    { onEvent },
  );

  const source = await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const postCall = fetch.mock.calls[0];
  expect(JSON.parse(String(postCall[1]?.body ?? '{}')).operations).toEqual([
    { id: '1', kind: 'subscribe', topic: specificTopic },
    { id: '1:global', kind: 'subscribe', topic: globalTopic },
  ]);

  source.message({
    data: {
      cursor: 'cursor-1',
      id: '1',
      node: { id: '1', title: 'One' },
      nodeType: 'Post',
    },
    subscriptionId: '1',
    topic: specificTopic,
    type: 'appendEdge',
  });
  source.message({
    data: { id: '1', nodeType: 'Post' },
    subscriptionId: '1',
    topic: specificTopic,
    type: 'deleteEdge',
  });

  expect(onEvent).toHaveBeenCalledWith({
    edge: {
      cursor: 'cursor-1',
      node: { id: '1', title: 'One' },
    },
    nodeType: 'Post',
    type: 'appendEdge',
  });
  expect(onEvent).toHaveBeenCalledWith({ id: '1', nodeType: 'Post', type: 'deleteEdge' });

  const broadcast = {
    data: { id: '2', node: { id: '2', title: 'Two' }, nodeType: 'Post' },
    subscriptionId: '1:global',
    topic: globalTopic,
  };
  source.message({ ...broadcast, type: 'insertEdgeAfter' });
  expect(onEvent).toHaveBeenLastCalledWith({ type: 'invalidate' });
  source.message({ ...broadcast, type: 'deleteEdge' });
  expect(onEvent).toHaveBeenLastCalledWith({ id: '2', nodeType: 'Post', type: 'deleteEdge' });

  dispose?.();
});

test.each(['delete', 'dispose'] as const)(
  'handles %s while fetching the record for a live connection insert',
  async (action) => {
    const pending = Promise.withResolvers<Response>();
    const fetch = liveControlFetch();
    const onEvent = vi.fn();
    const transport = createHTTPTransport({
      eventSource: resetMockEventSource(),
      fetch,
      live: liveConnector(),
      url: 'http://local/fate',
    });
    const dispose = transport.subscribeConnection!(
      'posts',
      'Post',
      undefined,
      new Set(['id']),
      undefined,
      { onEvent },
    );
    const source = await openLiveStream();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const topic = liveConnectionTopic('posts');
    const event = { data: { id: 'post-1', nodeType: 'Post' }, subscriptionId: '1', topic };

    try {
      fetch.mockReturnValueOnce(pending.promise);
      source.message({ ...event, type: 'appendNode' });
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      if (action === 'delete') {
        source.message({ ...event, type: 'deleteEdge' });
      } else {
        dispose();
        expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
      }
      pending.resolve(
        jsonResponse({ results: [{ data: [{ id: 'post-1' }], id: '1', ok: true }], version: 4 }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));

      if (action === 'delete') {
        expect(onEvent.mock.calls).toEqual([
          [{ edge: { node: { id: 'post-1' } }, nodeType: 'Post', type: 'appendNode' }],
          [{ id: 'post-1', nodeType: 'Post', type: 'deleteEdge' }],
        ]);
      } else {
        expect(onEvent).not.toHaveBeenCalled();
      }
    } finally {
      dispose();
    }
  },
);

test('uses the live event node type to fetch connection records without data', async () => {
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (String(input) === 'http://local/fate/live') {
      return jsonResponse({
        accepted: true,
        connectionId: body.connectionId,
        results: body.operations.map((operation: { id: string; kind: 'subscribe' }) => ({
          id: operation.id,
          kind: operation.kind,
          ok: true,
        })),
      });
    }

    return jsonResponse({
      results: [
        {
          data: [{ id: 'comment-1', title: 'Fetched' }],
          id: body.operations[0].id,
          ok: true,
        },
      ],
      version: 4,
    });
  });
  const onEvent = vi.fn();
  const args = { id: 'post-1' };
  const topic = liveConnectionTopic('Post.comments', args);
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    live: liveConnector(),
    url: 'http://local/fate',
  });

  const dispose = transport.subscribeConnection?.(
    'Post.comments',
    '',
    args,
    new Set(['id', 'title']),
    undefined,
    { onEvent },
  );

  const source = await openLiveStream();
  source.message({
    data: { id: 'comment-1', nodeType: 'Comment' },
    subscriptionId: '1',
    topic,
    type: 'appendNode',
  });

  await waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1));
  const calls = fetch.mock.calls;
  const byIdCall = calls.find(([input]) => input === 'http://local/fate');
  const operation = JSON.parse(String(byIdCall?.[1]?.body ?? '{}')).operations[0];

  expect(operation.type).toBe('Comment');
  expect(onEvent).toHaveBeenCalledWith({
    edge: {
      node: { id: 'comment-1', title: 'Fetched' },
    },
    nodeType: 'Comment',
    type: 'appendNode',
  });
  dispose?.();
});

test('reports live connector connection errors once per subscription', async () => {
  const fetch = liveControlFetch();
  const onError = vi.fn();
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    live: liveConnector(),
    url: 'http://local/fate',
  });

  const dispose = transport.subscribeConnection?.(
    'posts',
    'Post',
    { categoryId: 'fruit' },
    new Set(['id']),
    undefined,
    { onError, onEvent: vi.fn() },
  );

  const source = await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  source.emit('error');

  expect(onError).toHaveBeenCalledTimes(1);
  dispose?.();
});

test('fetches entity records for live connector events without data', async () => {
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (String(input) === 'http://local/fate/live') {
      return jsonResponse({
        accepted: true,
        connectionId: body.connectionId,
        results: body.operations.map((operation: { id: string; kind: 'subscribe' }) => ({
          id: operation.id,
          kind: operation.kind,
          ok: true,
        })),
      });
    }

    return jsonResponse({
      results: [{ data: [{ id: '1', title: 'Fetched' }], id: body.operations[0].id, ok: true }],
      version: 4,
    });
  });
  const onData = vi.fn();
  const topic = liveEntityTopic('Post', '1');
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    live: liveConnector(),
    url: 'http://local/fate',
  });

  const dispose = transport.subscribeById?.('Post', '1', new Set(['id']), undefined, {
    onData,
  });

  const source = await openLiveStream();
  source.message({
    data: { id: '1' },
    subscriptionId: '1',
    topic,
    type: 'update',
  });

  await waitFor(() => expect(onData).toHaveBeenCalledWith({ id: '1', title: 'Fetched' }));
  dispose?.();
});

test('delivers live entity updates in event order when a read is delayed', async () => {
  const older = Promise.withResolvers<Response>();
  const fetch = liveControlFetch();
  const onData = vi.fn();
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    live: liveConnector(),
    url: 'http://local/fate',
  });
  const dispose = transport.subscribeById!('Post', '1', ['title'], undefined, { onData });
  const source = await openLiveStream();
  const event = {
    data: { changed: ['title'], id: '1' },
    subscriptionId: '1',
    topic: liveEntityTopic('Post', '1'),
    type: 'update',
  };
  const reply = (id: string, title: string) =>
    jsonResponse({
      results: [{ data: [{ id: event.data.id, title }], id, ok: true }],
      version: 4,
    });

  try {
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    fetch.mockReturnValueOnce(older.promise).mockResolvedValueOnce(reply('2', 'Newer'));
    source.message(event);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    source.message(event);
    await new Promise((resolve) => setTimeout(resolve, 0));
    older.resolve(reply('1', 'Older'));
    await waitFor(() => expect(onData).toHaveBeenCalledTimes(2));
    expect(onData.mock.calls).toEqual([
      [{ id: '1', title: 'Older' }, ['title', 'id']],
      [{ id: '1', title: 'Newer' }, ['title', 'id']],
    ]);
  } finally {
    dispose();
  }
});

test.each(['delete', 'dispose'] as const)(
  'ignores a pending live entity fetch after %s',
  async (action) => {
    const pending = Promise.withResolvers<Response>();
    const fetch = liveControlFetch();
    const onData = vi.fn();
    const onDelete = vi.fn();
    const transport = createHTTPTransport({
      eventSource: resetMockEventSource(),
      fetch,
      live: liveConnector(),
      url: 'http://local/fate',
    });
    const dispose = transport.subscribeById!('Post', '1', ['title'], undefined, {
      onData,
      onDelete,
    });
    const source = await openLiveStream();
    const event = { data: { id: '1' }, subscriptionId: '1', topic: liveEntityTopic('Post', '1') };

    try {
      await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      fetch.mockReturnValueOnce(pending.promise);
      source.message({ ...event, type: 'update' });
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      if (action === 'delete') {
        source.message({ ...event, type: 'delete' });
        expect(onDelete).toHaveBeenCalledExactlyOnceWith('1');
      } else {
        dispose();
      }

      expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
      pending.resolve(
        jsonResponse({
          results: [{ data: [{ id: '1', title: 'Old' }], id: '1', ok: true }],
          version: 4,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(onData).not.toHaveBeenCalled();

      if (action === 'delete') {
        source.message({ ...event, data: { data: { id: '1', title: 'New' } }, type: 'update' });
        expect(onData).toHaveBeenCalledExactlyOnceWith({ id: '1', title: 'New' });
      }
    } finally {
      dispose();
    }
  },
);

test('fetches only changed selected paths for live connector events', async () => {
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (String(input) === 'http://local/fate/live') {
      return jsonResponse({
        accepted: true,
        connectionId: body.connectionId,
        results: body.operations.map((operation: { id: string; kind: 'subscribe' }) => ({
          id: operation.id,
          kind: operation.kind,
          ok: true,
        })),
      });
    }

    return jsonResponse({
      results: [
        { data: [{ id: '1', likes: 5, title: 'Fetched' }], id: body.operations[0].id, ok: true },
      ],
      version: 4,
    });
  });
  const onData = vi.fn();
  const topic = liveEntityTopic('Post', '1');
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    live: liveConnector(),
    url: 'http://local/fate',
  });

  const dispose = transport.subscribeById?.(
    'Post',
    '1',
    new Set(['id', 'title', 'likes']),
    undefined,
    {
      onData,
    },
  );

  const source = await openLiveStream();
  source.message({
    data: { changed: ['likes'], id: '1' },
    subscriptionId: '1',
    topic,
    type: 'update',
  });

  await waitFor(() =>
    expect(onData).toHaveBeenCalledWith({ id: '1', likes: 5, title: 'Fetched' }, ['likes', 'id']),
  );
  const calls = fetch.mock.calls;
  const byIdCall = calls.find(([input]) => input === 'http://local/fate');
  expect(JSON.parse(String(byIdCall?.[1]?.body ?? '{}')).operations[0].select).toEqual([
    'likes',
    'id',
  ]);
  dispose?.();
});

test('passes live URL query params to the live connector EventSource', async () => {
  const fetch = liveControlFetch();
  const transport = createHTTPTransport<{ mutations: Record<never, never> }>({
    eventSource: resetMockEventSource(),
    fetch,
    live: liveConnector(),
    liveUrl: 'http://local/fate/live?token=apple',
    url: 'http://local/fate',
  });

  const dispose = transport.subscribeById?.('Post', '1', new Set(['id']), undefined, {
    onData: vi.fn(),
  });
  await openLiveStream();
  dispose?.();

  expect(MockEventSource.instances[0]?.url).toMatch(
    /^http:\/\/local\/fate\/live\?token=apple&connectionId=/,
  );
  expect(MockEventSource.instances[0]?.options).toEqual({ withCredentials: true });
});

test('invalidates mixed lists on live connector membership events', async () => {
  const fetch = liveControlFetch();
  const onEvent = vi.fn();
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    live: liveConnector(),
    mixedLists: ['feed'],
    url: 'http://local/fate',
  });
  const dispose = transport.subscribeConnection!(
    'feed',
    'FeedItem',
    undefined,
    ['fate_type_4_Post_title:title:Post'],
    undefined,
    { onEvent },
  );
  try {
    const source = await openLiveStream();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    source.message({
      data: { id: 'post', nodeType: 'Post' },
      subscriptionId: '1:global',
      topic: liveGlobalConnectionTopic('feed'),
      type: 'appendNode',
    });

    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'invalidate' });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
  }
});

test.each(['scoped', 'global'])(
  'cleans up the live topic when %s registration fails',
  async (failure) => {
    const pending = Promise.withResolvers<() => void>();
    const stop = vi.fn();
    const onError = vi.fn();
    const error = new Error('Could not register topic');
    const transport = createHTTPTransport({
      live: () => ({
        subscribe: ({ id }) =>
          id.endsWith(':global') === (failure === 'global')
            ? Promise.reject(error)
            : pending.promise,
      }),
      url: 'http://local/fate',
    });

    const dispose = transport.subscribeConnection!('posts', 'Post', {}, ['id'], undefined, {
      onError,
      onEvent: vi.fn(),
    });
    await waitFor(() => expect(onError).toHaveBeenCalledWith(error));
    pending.resolve(stop);
    dispose();
    await Promise.resolve();
    expect(stop).toHaveBeenCalledOnce();
  },
);

test('reports a rejected entity unsubscribe through the live error handler', async () => {
  const error = new Error('Could not unsubscribe');
  const unsubscribe = vi.fn(async () => {
    throw error;
  });
  const onError = vi.fn();
  const transport = createHTTPTransport({
    live: () => ({ subscribe: async () => unsubscribe }),
    url: 'http://local/fate',
  });

  transport.subscribeById!('Post', '1', ['id'], undefined, { onData: vi.fn(), onError })();
  await waitFor(() => expect(onError).toHaveBeenCalledExactlyOnceWith(error));
});

test('closes the old connector without using its pending subscription cleanup', async () => {
  const first = Promise.withResolvers<() => void>();
  const unsubscribe = vi.fn();
  const onError = vi.fn();
  const close = vi.fn();
  const fetch = vi.fn(
    async (_input: string | URL | Request, _init?: RequestInit) => new Response(),
  );
  const connect = vi.fn<TestLiveConnector>();
  connect
    .mockImplementationOnce(() => ({ close, subscribe: () => first.promise }))
    .mockImplementationOnce(() => ({ subscribe: async () => unsubscribe }));
  const transport = createHTTPTransport({ fetch, live: connect, url: 'http://local/fate' });
  const subscribe = () =>
    transport.subscribeById!('Post', '1', ['id'], undefined, { onData: vi.fn(), onError });

  const dispose = subscribe();
  const options = connect.mock.calls[0]![1]!;
  await options.fetch!('http://local/fate/live');
  transport.closeLiveSubscriptions!();
  dispose();
  first.resolve(unsubscribe);
  await Promise.resolve();
  await Promise.resolve();

  expect(close).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await expect(options.fetch!('http://local/fate/live')).rejects.toThrow();
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
  subscribe()();
  expect(connect).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
});

test('unsubscribes after an in-flight native registration reaches the server', async () => {
  const registration = Promise.withResolvers<void>();
  const active = new Set<string>();
  const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const { operations } = JSON.parse(String(init?.body)) as {
      operations: Array<{ id: string; kind: string }>;
    };
    for (const { id, kind } of operations) {
      if (kind === 'unsubscribe') {
        active.delete(id);
      } else {
        if (id === '2') {
          await registration.promise;
        }
        active.add(id);
      }
    }
    return jsonResponse({
      results: operations.map(({ id }) => ({ data: null, id, ok: true })),
      version: 4,
    });
  });
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    url: 'http://local/fate',
  });
  const handlers = { onData: vi.fn() };
  const keep = transport.subscribeById!('Post', 'keep', ['id'], undefined, handlers);
  const source = await openLiveStream();
  const dispose = transport.subscribeById!('Post', 'temporary', ['id'], undefined, handlers);
  try {
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetch).toHaveBeenCalledTimes(2);
    registration.resolve();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(active).toEqual(new Set(['1']));
    expect(source.closed).toBe(false);
  } finally {
    registration.resolve();
    dispose();
    keep();
  }
});

test.each(['entity', 'connection'] as const)(
  'recovers a live %s subscription after its queue fills',
  async (kind) => {
    const pending = Promise.withResolvers<Response>();
    const fetch = liveControlFetch();
    const onData = vi.fn();
    const onEvent = vi.fn();
    const transport = createHTTPTransport({
      eventSource: resetMockEventSource(),
      fetch,
      live: liveConnector(),
      url: 'http://local/fate',
    });
    const entity = kind === 'entity';
    const dispose = entity
      ? transport.subscribeById!('Post', '1', ['title'], undefined, { onData })
      : transport.subscribeConnection!('posts', 'Post', undefined, ['title'], undefined, {
          onEvent,
        });
    const source = await openLiveStream();
    const event = {
      subscriptionId: '1',
      topic: entity ? liveEntityTopic('Post', '1') : liveConnectionTopic('posts'),
      type: entity ? 'update' : 'appendNode',
    };
    const reply = (id: string, title: string) =>
      jsonResponse({
        results: [{ data: [{ id: event.subscriptionId, title }], id, ok: true }],
        version: 4,
      });

    try {
      await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      fetch.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(reply('2', 'Current'));
      source.message({ ...event, data: { id: '1', nodeType: 'Post' } });
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      for (let index = 0; index < 1001; index++) {
        source.message({
          ...event,
          data: { data: { id: '1', title: 'Queued' }, node: { id: '1', title: 'Queued' } },
        });
      }
      if (entity) {
        await waitFor(() =>
          expect(onData).toHaveBeenCalledWith({ id: '1', title: 'Current' }, ['title']),
        );
        expect(onData).toHaveBeenCalledTimes(1);
      } else {
        await waitFor(() => expect(onEvent).toHaveBeenLastCalledWith({ type: 'invalidate' }));
        expect(onEvent).toHaveBeenCalledTimes(1);
      }
      expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    } finally {
      pending.resolve(reply('1', 'First'));
      dispose();
    }
  },
);

test('reopens the native live stream if a disposed registration never settles', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetch = liveControlFetch();
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    url: 'http://local/fate',
  });
  const handlers = { onData: vi.fn() };
  const keep = transport.subscribeById!('Post', 'keep', ['id'], undefined, handlers);
  const source = await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  source.emit('message', {
    data: JSON.stringify({ event: { data: { id: 'keep' } }, id: '1', kind: 'next' }),
    lastEventId: 'last-seen',
  } as MessageEvent);
  fetch.mockReturnValueOnce(pending.promise);
  const dispose = transport.subscribeById!('Post', 'temporary', ['id'], undefined, handlers);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

  vi.useFakeTimers();
  try {
    dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(source.closed).toBe(true);
    const reopened = MockEventSource.instances[1]!;
    expect(reopened.url).toBe(source.url);
    reopened.ready('fresh');
    await vi.advanceTimersByTimeAsync(0);
    const init = fetch.mock.calls[2]?.[1];
    expect(JSON.parse(String(init?.body)).connectionId).toBe('fresh');
    expect(JSON.parse(String(init?.body)).operations).toEqual([
      expect.objectContaining({ entityId: 'keep', id: '1', lastEventId: 'last-seen' }),
    ]);
    expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  } finally {
    pending.resolve(jsonResponse({ results: [], version: 4 }));
    keep();
    vi.useRealTimers();
  }
});

test('a native entity refusal ends only its view, and shared control errors end neither', async () => {
  const fetch = liveControlFetch();
  const error = { code: 'NOT_FOUND', message: 'Missing.' };
  fetch.mockResolvedValueOnce(
    Response.json({ results: [{ error, id: 'live', ok: false }], version: 4 }, { status: 503 }),
  );
  const onLiveError = vi.fn();
  const client = createClient({
    onLiveError,
    roots: {},
    transport: createHTTPTransport({
      eventSource: resetMockEventSource(),
      fetch,
      url: 'http://local/fate',
    }),
    types: [{ type: 'Post' }],
  });
  type Post = { __typename: 'Post'; id: string; title: string };
  const PostView = view<Post>()({ title: true });
  const watch = (id: string) =>
    client.subscribeLiveView(PostView, client.ref<Post>('Post', id, PostView));
  const first = watch('1');
  const second = watch('2');
  const source = await openLiveStream();
  await waitFor(() => expect(onLiveError).toHaveBeenCalledTimes(2));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(source.closed).toBe(false);
  source.message({ error, id: '1', kind: 'error' }, 'error');
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body)).operations).toEqual([
    { id: '1', kind: 'unsubscribe' },
  ]);
  expect(source.closed).toBe(false);
  first();
  second();
  await waitFor(() => expect(source.closed).toBe(true));
});

test.each(['entity', 'connection'])(
  'a live connector %s refetch delivers field errors relative to the node',
  async (kind) => {
    const fetch = liveControlFetch();
    const onError = vi.fn();
    const onData = vi.fn();
    const onEvent = vi.fn();
    const transport = createHTTPTransport({
      eventSource: resetMockEventSource(),
      fetch,
      live: liveConnector(),
      url: 'http://local/fate',
    });
    const entity = kind === 'entity';
    const dispose = entity
      ? transport.subscribeById!('Post', '1', ['title'], undefined, {
          fieldErrors: true,
          onData,
          onError,
        })
      : transport.subscribeConnection!('posts', 'Post', undefined, ['title'], undefined, {
          fieldErrors: true,
          onError,
          onEvent,
        });
    try {
      const source = await openLiveStream();
      await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      const node = { id: '1', title: null };
      const error = { message: 'Unavailable', path: ['title'] };
      fetch.mockImplementationOnce(async (_, init) =>
        jsonResponse({
          results: [
            {
              data: [node],
              error: { code: 'INTERNAL_ERROR', message: error.message },
              fieldErrors: [{ ...error, path: [0, 'title'] }],
              id: JSON.parse(String(init?.body)).operations[0].id,
              ok: false,
            },
          ],
          version: 4,
        }),
      );
      source.message({
        data: { id: '1', nodeType: 'Post' },
        subscriptionId: '1',
        topic: entity ? liveEntityTopic('Post', '1') : liveConnectionTopic('posts', undefined),
        type: entity ? 'update' : 'appendEdge',
      });
      await waitFor(() =>
        expect(
          onData.mock.calls.length + onEvent.mock.calls.length + onError.mock.calls.length,
        ).toBe(1),
      );
      expect(onError).not.toHaveBeenCalled();
      if (entity) {
        expect(onData).toHaveBeenCalledWith(node, undefined, [error]);
      } else {
        expect(onEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            edge: expect.objectContaining({ node }),
            fieldErrors: [error],
          }),
        );
      }
    } finally {
      dispose();
    }
  },
);

test('batches initial native subscriptions and splits oversized batches without requesting replay', async () => {
  const fetch = liveControlFetch();
  fetch.mockResolvedValueOnce(new Response(null, { status: 413 }));
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    url: 'http://local/fate',
  });
  const handlers = { onData: vi.fn(), onError: vi.fn() };
  const disposeA = transport.subscribeById!('Post', '1', new Set(['id']), undefined, handlers);
  const disposeB = transport.subscribeById!('Post', '2', new Set(['id']), undefined, handlers);
  try {
    await openLiveStream();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    const batches = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).operations);
    expect(batches).toMatchObject([[{ id: '1' }, { id: '2' }], [{ id: '1' }], [{ id: '2' }]]);
    for (const operation of batches.flat()) {
      expect(operation).not.toHaveProperty('resume');
    }
    expect(handlers.onError).not.toHaveBeenCalled();
  } finally {
    disposeA();
    disposeB();
  }
});

test('splits oversized native reconnect batches and preserves replay cursors', async () => {
  const fetch = liveControlFetch();
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    url: 'http://local/fate',
  });
  const handlers = { onData: vi.fn(), onError: vi.fn() };
  const disposeA = transport.subscribeById!('Post', '1', new Set(['id']), undefined, handlers);
  const disposeB = transport.subscribeById!('Post', '2', new Set(['id']), undefined, handlers);
  const source = await openLiveStream();
  try {
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    source.emit(
      'next',
      new MessageEvent('next', {
        data: JSON.stringify({ event: { data: { id: '1' } }, id: '1', kind: 'next' }),
        lastEventId: 'cursor',
      }),
    );
    fetch.mockResolvedValueOnce(new Response(null, { status: 413 }));
    source.ready();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    const batches = fetch.mock.calls
      .slice(1)
      .map(([, init]) => JSON.parse(String(init?.body)).operations);
    expect(batches).toMatchObject([
      [{ id: '1' }, { id: '2' }],
      [{ id: '1', lastEventId: 'cursor' }],
      [{ id: '2' }],
    ]);
    expect(handlers.onError).not.toHaveBeenCalled();
  } finally {
    disposeA();
    disposeB();
  }
});

test('a native control refusal on reconnect reaches only the denied subscription', async () => {
  const denied = vi.fn();
  const allowed = { onData: vi.fn(), onError: vi.fn() };
  const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const { operations } = JSON.parse(String(init?.body));
    return jsonResponse({
      results: operations.map(({ id }: { id: string }) =>
        operations[0].resume && id === '1'
          ? { error: { code: 'FORBIDDEN', message: 'Refused' }, id, ok: false }
          : { data: null, id, ok: true },
      ),
      version: 4,
    });
  });
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    url: 'http://local/fate',
  });
  const first = transport.subscribeById!('Post', 'a', new Set(['id']), undefined, {
    onData: vi.fn(),
    onError: denied,
  });
  const second = transport.subscribeById!('Post', 'b', new Set(['id']), undefined, allowed);
  const source = await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  source.ready();
  await waitFor(() => expect(denied).toHaveBeenCalledOnce());
  expect(denied.mock.calls[0][0]).toBeInstanceOf(FateEntityError);
  expect(denied.mock.calls[0][0]).toMatchObject({ code: 'FORBIDDEN' });
  expect(allowed.onError).not.toHaveBeenCalled();
  source.message({ event: { data: { id: 'b' }, type: 'update' }, id: '2', kind: 'next' }, 'next');
  expect(allowed.onData).toHaveBeenCalledWith({ id: 'b' });
  first();
  second();
});

test('a transient list registration failure retries on reconnect', async () => {
  const fetch = liveControlFetch();
  fetch.mockResolvedValueOnce(
    jsonResponse({
      results: [
        {
          error: { code: 'INTERNAL_ERROR', message: 'Unavailable', status: 503 },
          id: '1',
          ok: false,
        },
      ],
      version: 4,
    }),
  );
  const onLiveError = vi.fn();
  const client = createClient({
    onLiveError,
    roots: {},
    transport: createHTTPTransport({
      eventSource: resetMockEventSource(),
      fetch,
      url: 'http://local/fate',
    }),
    types: [{ type: 'Post' }],
  });
  const dispose = client.subscribeLiveListView(
    view<{ __typename: 'Post'; id: string; title: string }>()({ title: true }),
    {
      field: 'posts',
      key: 'posts',
      owner: 'posts',
      procedure: 'posts',
      root: true,
      type: 'Post',
    },
  );
  const source = await openLiveStream();
  await waitFor(() => expect(onLiveError).toHaveBeenCalledOnce());
  expect(onLiveError.mock.calls[0][0]).toMatchObject({ status: 503 });
  expect(source.closed).toBe(false);
  source.ready();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  dispose();
});

test('canceling a pending topic stops connector retries without a live error', async () => {
  let pending: AbortSignal | undefined;
  const onError = vi.fn();
  const transport = createHTTPTransport({
    live: () => ({
      subscribe({ signal }) {
        pending = signal;
        return new Promise((_, reject) =>
          signal?.addEventListener('abort', () => reject(signal.reason)),
        );
      },
    }),
    url: 'http://local/fate',
  });
  transport.subscribeById!('Post', '1', ['id'], undefined, { onData: vi.fn(), onError })();
  expect(pending?.aborted).toBe(true);
  await Promise.resolve();
  expect(onError).not.toHaveBeenCalled();
});

test('native recovery orders new events after the snapshot and cancels on delete or disposal', async () => {
  const first = Promise.withResolvers<Response>();
  const next = Promise.withResolvers<Response>();
  const reads: Array<AbortSignal> = [];
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch: async (url, init) => {
      if (String(url).endsWith('/live')) {
        const { operations } = JSON.parse(String(init?.body));
        return jsonResponse({
          results: operations.map(({ id, resume }: { id: string; resume?: true }) => ({
            data: resume ? { missed: true } : null,
            id,
            ok: true,
          })),
          version: 4,
        });
      }
      reads.push(init!.signal!);
      return reads.length === 1 ? first.promise : next.promise;
    },
    url: 'http://local/fate',
  });
  const onData = vi.fn();
  const onDelete = vi.fn();
  const dispose = transport.subscribeById!('Post', '1', ['title'], undefined, { onData, onDelete });
  const source = await openLiveStream();
  try {
    source.ready();
    await waitFor(() => expect(reads).toHaveLength(1));
    source.message({ event: { data: { title: 'Newer' } }, id: '1', kind: 'next' });
    expect(onData).not.toHaveBeenCalled();
    first.resolve(
      jsonResponse({ results: [{ data: [{ title: 'Snapshot' }], id: '1', ok: true }], version: 4 }),
    );
    await waitFor(() =>
      expect(onData.mock.calls.map(([data]) => data.title)).toEqual(['Snapshot', 'Newer']),
    );
    source.ready();
    await waitFor(() => expect(reads).toHaveLength(2));
    source.message({ event: { delete: true }, id: '1', kind: 'next' });
    expect(onDelete).toHaveBeenCalledWith('1');
    expect(reads[1].aborted).toBe(true);
    source.ready();
    await waitFor(() => expect(reads).toHaveLength(3));
    dispose();
    expect(reads[2].aborted).toBe(true);
  } finally {
    dispose();
    next.resolve(jsonResponse({ results: [], version: 4 }));
  }
});

test('a closed native stream keeps active readers during replacement', async () => {
  const fetch = liveControlFetch();
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    url: '/fate',
  });
  const handlers = { onClose: vi.fn(), onData: vi.fn(), onError: vi.fn() };
  const dispose = transport.subscribeById!('Post', '1', ['id'], undefined, handlers);
  const other = transport.subscribeById!('Post', '2', ['id'], undefined, { onData: vi.fn() });
  let next: () => void;
  handlers.onError.mockImplementationOnce(() => {
    next = transport.subscribeById!('Post', '3', ['id'], undefined, handlers);
    other();
  });
  const source = MockEventSource.instances[0]!;
  source.readyState = 2;
  source.emit('error');
  expect(handlers.onError).toHaveBeenCalledOnce();
  expect(handlers.onClose).not.toHaveBeenCalled();
  dispose();
  await vi.waitFor(() => expect(MockEventSource.instances).toHaveLength(2), { timeout: 2000 });
  MockEventSource.instances[1]!.ready();
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body)).operations).toMatchObject([
    { entityId: '3' },
  ]);
  next!();
});

test('a refused subscription cannot take a working subscription’s slot on reconnect', async () => {
  const fetch = liveControlFetch();
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    url: '/fate',
  });
  const handlers = { onClose: vi.fn(), onData: vi.fn(), onError: vi.fn() };
  const watch = (id: string) => transport.subscribeById!('Post', id, ['id'], undefined, handlers);
  const first = watch('a');
  const source = await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  fetch.mockResolvedValueOnce(
    jsonResponse({
      results: [
        {
          error: { code: 'BAD_REQUEST', message: 'Too many live subscriptions.' },
          id: '2',
          ok: false,
        },
      ],
      version: 4,
    }),
  );
  const rejected = watch('b');
  await waitFor(() => expect(handlers.onError).toHaveBeenCalledOnce());
  const last = watch('c');
  first();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  source.ready('next');
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
  expect(JSON.parse(String(fetch.mock.calls.at(-1)![1]?.body)).operations).toMatchObject([
    { entityId: 'c', resume: true },
  ]);
  expect(handlers.onClose).toHaveBeenCalledOnce();
  rejected();
  last();
});

test.each([
  [400, 400],
  [413, 400],
  [413, 413],
])(
  'splits a rejected native registration batch (%i) and isolates a terminal %i',
  async (batchStatus, status) => {
    const fetch = liveControlFetch();
    fetch
      .mockResolvedValueOnce(new Response(null, { status: batchStatus }))
      .mockResolvedValueOnce(new Response('Invalid registration', { status }));
    const transport = createHTTPTransport({
      eventSource: resetMockEventSource(),
      fetch,
      url: '/fate',
    });
    const denied = { onClose: vi.fn(), onData: vi.fn(), onError: vi.fn() };
    const allowed = { onClose: vi.fn(), onData: vi.fn(), onError: vi.fn() };
    const first = transport.subscribeById!('Post', 'a', ['id'], undefined, denied);
    const second = transport.subscribeById!('Post', 'b', ['id'], undefined, allowed);
    try {
      const source = await openLiveStream();
      await waitFor(() => expect(denied.onError).toHaveBeenCalledOnce());
      expect(allowed.onError).not.toHaveBeenCalled();
      expect(denied.onClose).toHaveBeenCalledOnce();
      source.ready('next');
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
      expect(JSON.parse(String(fetch.mock.calls.at(-1)![1]?.body)).operations).toMatchObject([
        { entityId: 'b', resume: true },
      ]);
      expect(allowed.onClose).not.toHaveBeenCalled();
    } finally {
      first();
      second();
    }
  },
);

test.each(['replace', 'mount first', 'in flight', 'split'])(
  'a shared native subscription frees its last slot before a replacement (%s)',
  async (mode) => {
    const gate = Promise.withResolvers<void>();
    let active: string | undefined;
    const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const { operations } = JSON.parse(String(init?.body)) as {
        operations: Array<{ id: string; kind: string }>;
      };
      if (mode === 'split' && operations.length > 1) {
        return new Response(null, { status: 413 });
      }
      const results = [];
      for (const { id, kind } of operations) {
        if (kind === 'unsubscribe') {
          // A separately posted addition must wait for this release.
          await Promise.resolve();
          if (active === id) {
            active = undefined;
          }
        } else if (active) {
          results.push({ error: { code: 'BAD_REQUEST', message: 'Full' }, id, ok: false });
          continue;
        } else {
          active = id;
          if (mode === 'in flight' && id === '1') {
            await gate.promise;
          }
        }
        results.push({ data: null, id, ok: true });
      }
      return jsonResponse({ results, version: 4 });
    });
    const onLiveError = vi.fn();
    const client = createClient({
      onLiveError,
      transport: createHTTPTransport({ eventSource: resetMockEventSource(), fetch, url: '/fate' }),
      types: [{ type: 'Post' }],
    });
    type Post = { __typename: 'Post'; id: string; title: string };
    const PostView = view<Post>()({ title: true });
    const watch = (id: string) =>
      client.subscribeLiveView(PostView, client.ref<Post>('Post', id, PostView));
    const first = watch('a');
    const shared = watch('a');
    const source = await openLiveStream();
    await waitFor(() => expect(active).toBe('1'));
    first();
    shared();
    const remount = watch('a');
    await Promise.resolve();
    const early = mode === 'mount first' ? watch('b') : undefined;
    remount();
    const release = early ?? watch('b');
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      gate.resolve();
      await waitFor(() => expect(active).toBe('2'));
      expect(onLiveError).not.toHaveBeenCalled();
      expect(source.closed).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(mode === 'split' ? 4 : 2);
    } finally {
      gate.resolve();
      release();
    }
  },
);

test('a pending registration cleanup does not block a separate slot replacement', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetch = liveControlFetch();
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    url: '/fate',
  });
  const handlers = { onData: vi.fn(), onError: vi.fn() };
  const watch = (id: string) => transport.subscribeById!('Post', id, ['id'], undefined, handlers);
  const first = watch('a');
  const keep = watch('b');
  await openLiveStream();
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  fetch.mockReturnValueOnce(pending.promise);
  const slow = watch('c');
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  slow();
  first();
  const next = watch('d');
  watch('transient')();
  const later = watch('e');
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body)).operations).toMatchObject([
      { id: '1', kind: 'unsubscribe' },
      { entityId: 'd', kind: 'subscribe' },
    ]);
    pending.resolve(jsonResponse({ results: [{ data: null, id: '3', ok: true }], version: 4 }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(JSON.parse(String(fetch.mock.calls[3][1]?.body)).operations).toMatchObject([
      { id: '3', kind: 'unsubscribe' },
      { entityId: 'e', kind: 'subscribe' },
    ]);
    expect(handlers.onError).not.toHaveBeenCalled();
  } finally {
    pending.resolve(jsonResponse({ results: [], version: 4 }));
    keep();
    next();
    later();
  }
});

test.each([404, 502])('control HTTP %i recovery respects disposal', async (status) => {
  vi.useFakeTimers();
  try {
    const fetch = liveControlFetch();
    fetch.mockResolvedValueOnce(new Response('unavailable', { status }));
    const tr = createHTTPTransport({ eventSource: resetMockEventSource(), fetch, url: '/fate' });
    const off = tr.subscribeById!('Post', 'a', ['id'], undefined, { onData: vi.fn() });
    const source = MockEventSource.instances[0]!;
    source.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(source.closed).toBe(status === 404);
    off();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(MockEventSource.instances).toHaveLength(1);
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test('404 reopens stream, 502 retries only failed registrations', async () => {
  vi.useFakeTimers();
  try {
    const fetch = liveControlFetch();
    const tr = createHTTPTransport({ eventSource: resetMockEventSource(), fetch, url: '/fate' });
    const off = tr.subscribeById!('Post', 'a', ['id'], undefined, { onData: vi.fn() });
    const source = MockEventSource.instances[0]!;
    source.ready();
    await vi.advanceTimersByTimeAsync(0);
    fetch.mockResolvedValueOnce(new Response('unavailable', { status: 502 }));
    const off2 = tr.subscribeById!('Post', 'b', ['id'], undefined, { onData: vi.fn() });
    await vi.advanceTimersByTimeAsync(1500);
    expect(source.closed).toBe(false);
    expect(JSON.parse(String(fetch.mock.calls[2]![1]!.body)).operations).toMatchObject([
      { entityId: 'b', resume: true },
    ]);
    fetch.mockResolvedValueOnce(new Response('unavailable', { status: 404 }));
    const off3 = tr.subscribeById!('Post', 'c', ['id'], undefined, { onData: vi.fn() });
    await vi.advanceTimersByTimeAsync(3000);
    expect(source.closed).toBe(true);
    MockEventSource.instances[1]!.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(String(fetch.mock.calls[4]![1]!.body)).operations).toHaveLength(3);
    off();
    off2();
    off3();
  } finally {
    vi.useRealTimers();
  }
});

test.each([403, 502])(
  'isolates an HTTP %i after splitting a registration batch',
  async (status) => {
    vi.useFakeTimers();
    try {
      const fetch = liveControlFetch();
      fetch
        .mockResolvedValueOnce(new Response(null, { status: 413 }))
        .mockResolvedValueOnce(new Response(null, { status }));
      const transport = createHTTPTransport({
        eventSource: resetMockEventSource(),
        fetch,
        url: '/fate',
      });
      const first = { onClose: vi.fn(), onData: vi.fn(), onError: vi.fn() };
      const second = { onClose: vi.fn(), onData: vi.fn(), onError: vi.fn() };
      const disposeFirst = transport.subscribeById!('Post', 'a', ['id'], undefined, first);
      const disposeSecond = transport.subscribeById!('Post', 'b', ['id'], undefined, second);
      const source = MockEventSource.instances[0]!;
      source.ready();
      await vi.advanceTimersByTimeAsync(3000);
      expect(source.closed).toBe(false);
      expect(second.onError).not.toHaveBeenCalled();
      expect(second.onClose).not.toHaveBeenCalled();
      expect(first.onError).toHaveBeenCalledOnce();
      expect(first.onClose).toHaveBeenCalledTimes(status === 403 ? 1 : 0);
      expect(fetch).toHaveBeenCalledTimes(status === 403 ? 3 : 4);
      if (status === 502) {
        expect(JSON.parse(String(fetch.mock.calls[3]![1]!.body)).operations).toMatchObject([
          { entityId: 'a', resume: true },
        ]);
      }
      disposeFirst();
      disposeSecond();
    } finally {
      vi.useRealTimers();
    }
  },
);

test.each([403, 413])(
  'cleans up an unconfirmed registration when its retry is rejected (%i)',
  async (status) => {
    vi.useFakeTimers();
    try {
      const fetch = liveControlFetch();
      const transport = createHTTPTransport({
        eventSource: resetMockEventSource(),
        fetch,
        url: '/fate',
      });
      const watch = (id: string) =>
        transport.subscribeById!('Post', id, ['id'], undefined, { onData: vi.fn() });
      const first = watch('a');
      const source = MockEventSource.instances[0]!;
      source.ready();
      await vi.advanceTimersByTimeAsync(0);
      fetch
        .mockRejectedValueOnce(new TypeError('lost response'))
        .mockResolvedValueOnce(new Response(null, { status }));
      const second = watch('b');
      await vi.advanceTimersByTimeAsync(2000);
      expect(source.closed).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(4);
      expect(JSON.parse(String(fetch.mock.calls[3]![1]?.body)).operations).toEqual([
        { id: '2', kind: 'unsubscribe' },
      ]);
      second();
      first();
    } finally {
      vi.useRealTimers();
    }
  },
);

test.each([0, -1, Number.NaN])(
  'liveRetryMs=%s still backs off during an outage',
  async (liveRetryMs) => {
    vi.useFakeTimers();
    try {
      const fetch = liveControlFetch();
      fetch.mockImplementation(async () => new Response(null, { status: 503 }));
      const transport = createHTTPTransport({
        eventSource: resetMockEventSource(),
        fetch,
        liveRetryMs,
        url: '/fate',
      });
      const dispose = transport.subscribeById!('Post', 'a', ['id'], undefined, { onData: vi.fn() });
      MockEventSource.instances[0]!.ready();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fetch.mock.calls.length).toBeGreaterThan(1);
      expect(fetch.mock.calls.length).toBeLessThan(10);
      dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);

test.each([true, false])(
  'live delivery during catch-up respects reader reconciliation (%s)',
  async (reconciles) => {
    const fetch = liveControlFetch();
    fetch.mockResolvedValueOnce(
      jsonResponse({
        results: ['1', '2'].map((id) => ({ data: { missed: true }, id, ok: true })),
        version: 4,
      }),
    );
    const transport = createHTTPTransport({
      eventSource: resetMockEventSource(),
      fetch,
      url: 'http://local/fate',
    });
    const calls: Array<string> = [];
    const held = Promise.withResolvers<void>();
    const onRecover = vi.fn(() => held.promise);
    const first = transport.subscribeById!('Post', 'a', ['title'], undefined, {
      onData: () => calls.push('record'),
      onRecover,
      [ReconcilesLiveUpdates]: reconciles,
    });
    const second = transport.subscribeConnection!(
      'posts',
      'Post',
      undefined,
      ['title'],
      undefined,
      {
        onEvent: () => calls.push('list'),
        onRecover,
        [ReconcilesLiveUpdates]: reconciles,
      },
    );
    try {
      const source = await openLiveStream();
      await waitFor(() => expect(onRecover).toHaveBeenCalledTimes(2));
      source.message({
        event: { edge: { node: { id: 'a', title: 'Old' } }, nodeType: 'Post', type: 'appendNode' },
        id: '2',
        kind: 'connection',
      });
      source.message({ event: { data: { id: 'a', title: 'New' } }, id: '1', kind: 'next' });
      expect(calls).toEqual(reconciles ? ['list', 'record'] : []);
      held.resolve();
      await waitFor(() => expect(calls).toHaveLength(2));
    } finally {
      held.resolve();
      first();
      second();
    }
  },
);

test('a native delete cancels a scheduled catch-up retry', async () => {
  const fetch = liveControlFetch();
  fetch.mockResolvedValueOnce(
    jsonResponse({ results: [{ data: { missed: true }, id: '1', ok: true }], version: 4 }),
  );
  fetch.mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }));
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    liveRetryMs: 100,
    url: 'http://local/fate',
  });
  const onError = vi.fn();
  const onDelete = vi.fn();
  const first = transport.subscribeById!('Post', 'a', ['title'], undefined, {
    onData: vi.fn(),
    onDelete,
    onError,
  });
  vi.useFakeTimers();
  try {
    const source = await openLiveStream();
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledOnce();
    source.message({ event: { delete: true }, id: '1', kind: 'next' });
    expect(onDelete).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    first();
    vi.useRealTimers();
  }
});

test('an unclassified catch-up TypeError only retries once per gap', async () => {
  const fetch = liveControlFetch();
  fetch.mockResolvedValue(
    jsonResponse({ results: [{ data: { missed: true }, id: '1', ok: true }], version: 4 }),
  );
  const transport = createHTTPTransport({
    eventSource: resetMockEventSource(),
    fetch,
    liveRetryMs: 100,
    url: 'http://local/fate',
  });
  const onRecover = vi.fn(async () => {
    throw new TypeError('Read failed');
  });
  const dispose = transport.subscribeById!('Post', 'a', ['title'], undefined, {
    onData: vi.fn(),
    onRecover,
  });
  vi.useFakeTimers();
  try {
    await openLiveStream();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onRecover).toHaveBeenCalledTimes(2);
  } finally {
    dispose();
    vi.useRealTimers();
  }
});

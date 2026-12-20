import { expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { dataView, list } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';
import { openLiveStream } from './fixtures/live.ts';

const setup = async (iterable: boolean, connection: boolean, finite: boolean | 'error' = false) => {
  const postView = dataView<{ id: string; title: string }>('Post')({ id: true, title: true });
  const source: SourceDefinition = { id: 'id', view: postView };
  const bus = createLiveEventBus();
  const byIds = vi.fn(async () => [{ id: '1', title: 'Post' }]);
  const fate = createFateServer({
    live: {
      bus: iterable
        ? {
            ...bus,
            listen: undefined,
            listenConnection: undefined,
            ...(finite
              ? {
                  async *subscribe() {
                    for (let index = 1; index <= 2; index++) {
                      yield [
                        { eventId: `event-${index}`, id: '1', type: 'update' as const },
                      ] as const;
                      if (finite === 'error') {
                        throw new Error('Iterator failed');
                      }
                    }
                  },
                  async *subscribeConnection() {
                    for (let index = 1; index <= 2; index++) {
                      yield [
                        {
                          eventId: `event-${index}`,
                          id: '1',
                          nodeType: 'Post',
                          type: 'appendNode' as const,
                        },
                      ] as const;
                    }
                  },
                }
              : undefined),
          }
        : bus,
      maxQueueSize: 2,
    },
    roots: { posts: list(postView) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([[source, { byIds }]]),
    },
  });
  const { control, reader } = await openLiveStream(fate);
  await control([
    {
      id: 'subscription',
      select: ['id', 'title'],
      type: 'Post',
      ...(connection
        ? { kind: 'subscribeConnection', procedure: 'posts' }
        : { entityId: '1', kind: 'subscribe' }),
    },
  ]);
  const emit = (index: number) => {
    if (connection) {
      bus.connection('posts').appendNode('Post', '1', { eventId: `event-${index}` });
    } else {
      bus.update('Post', '1', { eventId: `event-${index}` });
    }
  };
  return { byIds, control, emit, reader };
};

for (const iterable of [false, true]) {
  for (const connection of [false, true]) {
    const name = `${iterable ? 'iterable' : 'listener'} ${connection ? 'connection' : 'entity'}`;
    test(`${name} subscriptions pause resolution until the stream reader resumes`, async () => {
      vi.useFakeTimers();
      const { byIds, emit, reader } = await setup(iterable, connection);
      try {
        emit(1);
        await vi.advanceTimersByTimeAsync(0);
        expect(byIds).toHaveBeenCalledTimes(1);
        emit(2);
        await vi.advanceTimersByTimeAsync(0);
        expect(byIds).toHaveBeenCalledTimes(1);
        expect(new TextDecoder().decode((await reader.read()).value)).toContain('event-1');
        expect(new TextDecoder().decode((await reader.read()).value)).toContain('event-2');
        expect(byIds).toHaveBeenCalledTimes(2);
      } finally {
        await reader.cancel();
        vi.useRealTimers();
      }
    });

    test(`${name} subscriptions close when a slow reader exhausts the queue limit`, async () => {
      vi.useFakeTimers();
      const { byIds, control, emit, reader } = await setup(iterable, connection);
      try {
        for (let index = 1; index <= 4; index++) {
          emit(index);
          await vi.advanceTimersByTimeAsync(0);
        }
        expect(byIds).toHaveBeenCalledTimes(1);
        expect((await control([])).status).toBe(404);
        expect(new TextDecoder().decode((await reader.read()).value)).toContain('event-1');
        expect((await reader.read()).done).toBe(true);
      } finally {
        await reader.cancel();
        vi.useRealTimers();
      }
    });
  }
}

for (const connection of [false, true]) {
  test(`finite ${connection ? 'connection' : 'entity'} iterators deliver queued events before releasing their subscription`, async () => {
    vi.useFakeTimers();
    const { byIds, reader } = await setup(true, connection, true);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(byIds).toHaveBeenCalledTimes(1);
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('event-1');
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('event-2');
      expect(byIds).toHaveBeenCalledTimes(2);
    } finally {
      await reader.cancel();
      vi.useRealTimers();
    }
  });
}

test('heartbeats do not accumulate behind a blocked stream reader', async () => {
  vi.useFakeTimers();
  const { emit, reader } = await setup(false, false);
  try {
    emit(1);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('event-1');
    emit(2);
    const next = reader.read();
    await vi.advanceTimersByTimeAsync(0);
    expect(new TextDecoder().decode((await next).value)).toContain('event-2');
  } finally {
    await reader.cancel();
    vi.useRealTimers();
  }
});

test('does not allocate a live connection when the request aborts during context creation', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const server = createFateServer({
    context: async () => {
      controller.abort();
      return {};
    },
    live: createLiveEventBus(),
    roots: {},
    sources: { getSource: vi.fn(), registry: createSourceRegistry([]) },
  });
  const response = await server.handleLiveRequest(
    new Request('http://local/fate/live', { signal: controller.signal }),
  );
  try {
    expect(response.status).toBe(499);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await response.body?.cancel();
    vi.useRealTimers();
  }
});

test('iterator errors follow pending events even if the reader pauses', async () => {
  const { control, reader } = await setup(true, false, 'error');
  try {
    const decode = new TextDecoder();
    expect(decode.decode((await reader.read()).value)).toContain('event-1');
    expect(decode.decode((await reader.read()).value)).toContain('event: error');
    expect((await control([])).status).toBe(200);
  } finally {
    await reader.cancel();
  }
});

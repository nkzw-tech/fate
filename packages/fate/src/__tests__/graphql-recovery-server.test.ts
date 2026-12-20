import { createHandler } from 'graphql-sse/lib/use/fetch';
import { expect, test, vi } from 'vite-plus/test';
import { createGraphQLTransport } from '../graphqlTransport.ts';

test('waits for an active graphql-sse operation before refreshing and preserves subsequent messages', async () => {
  vi.useFakeTimers();
  const delay = Promise.withResolvers<void>();
  let stop!: AbortController;
  let calls = 0;
  let accepted = 0;
  let streams = 0;
  const handler = createHandler({
    async onSubscribe() {
      const n = ++calls;
      if (n > 1) {
        await delay.promise;
      }
      const block = Promise.withResolvers<void>();
      stop.signal.addEventListener('abort', () => block.resolve(), { once: true });
      return (async function* events() {
        yield {
          data: {
            fateLiveNode: {
              data: { __typename: 'Post', id: 'Post-1', title: 'Event ' + n },
              select: ['title'],
            },
          },
        };
        await block.promise;
      })();
    },
  });
  const transport = createGraphQLTransport({
    fetch: async (url, init) => {
      if (init?.method === 'GET') {
        streams++;
        stop = new AbortController();
        init = { ...init, signal: AbortSignal.any([stop.signal, init.signal!]) };
      }
      const response = await handler(new Request(url, init));
      if (response.status === 202) {
        accepted++;
      }
      return response;
    },
    types: [{ type: 'Post' }],
    url: 'https://test/graphql',
  });
  const events: Array<string> = [];
  const dispose = transport.subscribeById!('Post', '1', new Set(['title']), undefined, {
    onData: (record) => events.push((record as { title: string }).title),
    async onRecover() {
      events.push('recover ' + accepted);
    },
  });
  try {
    await vi.waitFor(() => expect(events).toEqual(['Event 1']), { interval: 5 });
    stop!.abort();
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(calls).toBe(2), { interval: 5 });
    expect(events).toEqual(['Event 1']);
    delay.resolve();
    await vi.waitFor(() => expect(events).toEqual(['Event 1', 'recover 2', 'Event 2']), {
      interval: 5,
    });
    expect(streams).toBe(2);
  } finally {
    stop?.abort();
    dispose();
    vi.useRealTimers();
  }
});

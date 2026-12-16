import { expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import waitFor from '../../__tests__/waitFor.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import { dataView, list } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';

test.each([true, false])(
  'native subscriptions recover only when the bus requests it (in-memory: %s)',
  async (inMemory) => {
    const view = dataView<{ id: string; title: string }>('Post')({ id: true, title: true });
    const source = { id: 'id', view };
    const bus = createLiveEventBus();
    const byIds = vi.fn(async () => [{ id: '1', title: 'Changed' }]);
    const server = createFateServer({
      live: inMemory ? bus : { ...bus, recoverOnReconnect: false },
      roots: { posts: list(view) },
      sources: {
        getSource: singleSource(source),
        registry: createSourceRegistry([[source, { byIds }]]),
      },
    });
    let stream: EventTarget;
    let endpoint: string;
    let registrations = 0;
    const transport = createHTTPTransport({
      eventSource: class extends EventTarget {
        constructor(url: string) {
          super();
          endpoint = url;
          stream = this;
        }
        close() {}
      },
      fetch: async (url, init) => {
        const request = new Request(url, init);
        if (request.url.endsWith('/live')) {
          const response = await server.handleLiveRequest(request);
          registrations++;
          return response;
        }
        return server.handleRequest(request);
      },
      url: 'http://local/fate',
    });
    const onData = vi.fn();
    const onRecover = vi.fn();
    const unwatch = transport.subscribeById!('Post', '1', ['id', 'title'], undefined, { onData });
    const unlist = transport.subscribeConnection!('posts', 'Post', undefined, ['id'], undefined, {
      onEvent: vi.fn(),
      onRecover,
    });
    const open = async () => {
      const response = await server.handleLiveRequest(new Request(endpoint));
      expect(new URL(endpoint).searchParams.has('connectionId')).toBe(false);
      stream.dispatchEvent(new Event('open'));
      const reader = response.body!.getReader();
      const ready = new TextDecoder().decode((await reader.read()).value);
      expect(ready).toMatch(/^event: ready\ndata: .+\n\n$/);
      stream.dispatchEvent(new MessageEvent('ready', { data: ready.split('data: ')[1].trim() }));
      return reader;
    };
    let body = await open();
    try {
      await waitFor(() => expect(registrations).toBe(2));
      expect(byIds).not.toHaveBeenCalled();
      expect(onRecover).not.toHaveBeenCalled();
      await body.cancel();
      bus.update('Post', '1');
      bus.connection('posts').invalidate();
      body = await open();
      await waitFor(() => expect(registrations).toBe(3));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(onRecover).toHaveBeenCalledTimes(inMemory ? 1 : 0);
      expect(byIds).toHaveBeenCalledTimes(inMemory ? 1 : 0);
      if (inMemory) {
        expect(onData).toHaveBeenCalledWith(expect.objectContaining({ title: 'Changed' }), [
          'id',
          'title',
        ]);
      }
    } finally {
      unwatch();
      unlist();
      await body.cancel();
    }
  },
);

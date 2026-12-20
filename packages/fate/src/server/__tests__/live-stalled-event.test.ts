import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { dataView, list } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';
import { openLiveStream } from './fixtures/live.ts';

type Post = { id: string; title: string };

const cleanups: Array<() => Promise<void>> = [];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
  vi.useRealTimers();
});

/** One connection with a live view of post `slow` and another of post `fast`. */
const watchPosts = async () => {
  const pendingLoads: Array<() => void> = [];
  const live = createLiveEventBus();
  const postView = dataView<Post>('Post')({ id: true, title: true });
  const source: SourceDefinition = { id: 'id', view: postView };
  const server = createFateServer({
    live,
    roots: { posts: list(postView) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([
        [
          source,
          {
            byIds: async ({ ids: [id] }) => {
              if (id === 'slow') {
                await new Promise<void>((resolve) => pendingLoads.push(resolve));
              }
              return [{ id, title: 'Post' }];
            },
          },
        ],
      ]),
    },
  });
  const { control, reader } = await openLiveStream(server);
  cleanups.push(() => reader.cancel());
  let received = '';
  void (async () => {
    const decoder = new TextDecoder();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      received += decoder.decode(chunk.value);
    }
  })();
  const response = await control(
    ['slow', 'fast'].map((id) => ({
      entityId: id,
      id,
      kind: 'subscribe',
      select: ['id', 'title'],
      type: 'Post',
    })),
  );
  expect(response.status).toBe(200);
  return {
    events: () => Array.from(received.matchAll(/^id: (.+)$/gm), ([, eventId]) => eventId),
    // The newest load finishes first, so loading one view's events in parallel would reorder them.
    finishLoads: () =>
      pendingLoads
        .splice(0)
        .toReversed()
        .forEach((finish) => finish()),
    heartbeats: () => received.match(/^: heartbeat$/gm)?.length ?? 0,
    unsubscribe: (id: string) => control([{ id, kind: 'unsubscribe' }]),
    update: (id: string, eventId: string) => live.update('Post', id, { eventId }),
  };
};

test('events of one subscription arrive in order when a load is slow', async () => {
  const posts = await watchPosts();
  posts.update('slow', 'slow-1');
  posts.update('slow', 'slow-2');
  await vi.advanceTimersByTimeAsync(1000);
  expect(posts.events()).toEqual([]);
  posts.finishLoads();
  await vi.advanceTimersByTimeAsync(1000);
  posts.finishLoads();
  await vi.advanceTimersByTimeAsync(1000);
  expect(posts.events()).toEqual(['slow-1', 'slow-2']);
});

test('an idle connection receives heartbeats', async () => {
  const posts = await watchPosts();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(posts.heartbeats()).toBe(2);
});

test.fails('a slow load for one live view does not delay the others', async () => {
  const posts = await watchPosts();
  posts.update('slow', 'slow-1');
  posts.update('fast', 'fast-1');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(posts.events()).toEqual(['fast-1']);
});

test.fails('unsubscribing a stalled live view lets the others continue', async () => {
  const posts = await watchPosts();
  posts.update('slow', 'slow-1');
  posts.update('fast', 'fast-1');
  await vi.advanceTimersByTimeAsync(1000);
  await posts.unsubscribe('slow');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(posts.events()).toEqual(['fast-1']);
});

test.fails('heartbeats continue while a load is pending', async () => {
  const posts = await watchPosts();
  posts.update('slow', 'slow-1');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(posts.heartbeats()).toBe(2);
});

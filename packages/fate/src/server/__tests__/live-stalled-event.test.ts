import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { dataView, list } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';
import { openLiveStream } from './fixtures/live.ts';

type Post = { id: string; related?: { id: string; title: string }; title: string };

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
const watchPosts = async (maxConcurrentReads = 16, maxQueueSize = 1000) => {
  const reads: Array<string> = [];
  const pendingLoads: Array<() => void> = [];
  const live = createLiveEventBus();
  const related = dataView<{ id: string; title: string }>('Post')({ id: true, title: true });
  const postView = dataView<Post>('Post')({ id: true, related, title: true });
  const source: SourceDefinition = { id: 'id', view: postView };
  const note: SourceDefinition = {
    id: 'id',
    view: dataView<Post>('Note')({ id: true, title: true }),
  };
  const server = createFateServer({
    live: { bus: live, maxConcurrentReads, maxQueueSize },
    roots: { notes: list(note.view), posts: list(postView) },
    sources: {
      getSource: (view) => (view.typeName === 'Note' ? note : source),
      registry: createSourceRegistry(
        [source, note].map((source) => [
          source,
          {
            byIds: async ({ ids: [id] }) => {
              reads.push(id);
              if (id.startsWith('slow')) {
                await new Promise<void>((resolve) => pendingLoads.push(resolve));
              }
              if (id === 'slow-missing') {
                return [];
              }
              return [{ id, related: { id: 'fast', title: 'Previous' }, title: 'Post' }];
            },
          },
        ]),
      ),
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
    control,
    events: () => Array.from(received.matchAll(/^id: (.+)$/gm), ([, eventId]) => eventId),
    live,
    reads,
    server,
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

test('a slow load for one live view does not delay the others', async () => {
  const posts = await watchPosts();
  posts.update('slow', 'slow-1');
  posts.update('fast', 'fast-1');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(posts.events()).toEqual(['fast-1']);
});

test('unsubscribing a stalled live view lets the others continue', async () => {
  const posts = await watchPosts();
  posts.update('slow', 'slow-1');
  posts.update('fast', 'fast-1');
  await vi.advanceTimersByTimeAsync(1000);
  await posts.unsubscribe('slow');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(posts.events()).toEqual(['fast-1']);
});

test('heartbeats continue while a load is pending', async () => {
  const posts = await watchPosts();
  posts.update('slow', 'slow-1');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(posts.heartbeats()).toBe(2);
});

const listSubscription = {
  id: 'list',
  kind: 'subscribeConnection',
  procedure: 'posts',
  select: ['id', 'title'],
  type: 'Post',
};

test.each(['delete', 'missing row'])(
  'a replacement append follows the event freeing its list slot (%s)',
  async (reason) => {
    const posts = await watchPosts();
    const id = reason === 'delete' ? 'slow' : 'slow-missing';
    await posts.control([
      listSubscription,
      { entityId: id, id, kind: 'subscribe', select: ['id'], type: 'Post' },
    ]);
    posts.update(id, 'read');
    await vi.advanceTimersByTimeAsync(0);
    const expected = ['read'];
    if (reason === 'delete') {
      posts.live.delete('Post', id, { eventId: 'delete' });
      expected.push('delete');
    }
    posts.live.connection('posts').appendNode('Post', 'new', { eventId: 'append' });
    await vi.advanceTimersByTimeAsync(0);
    posts.finishLoads();
    await vi.advanceTimersByTimeAsync(0);
    expect(posts.events()).toEqual([...expected, 'append']);
  },
);

test('a list cannot overtake an entity read of the same record', async () => {
  const posts = await watchPosts();
  await posts.control([listSubscription]);
  posts.update('slow', 'first');
  posts.live.connection('posts').deleteEdge('Post', 'slow', { eventId: 'second' });
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.events()).toEqual([]);
  posts.finishLoads();
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.events()).toEqual(['first', 'second']);
});

test('different projections of one list cannot reorder its edges', async () => {
  const posts = await watchPosts();
  await posts.control([listSubscription, { ...listSubscription, id: 'other', select: ['id'] }]);
  const list = posts.live.connection('posts');
  list.appendNode('Post', 'slow', { eventId: 'first' });
  list.appendNode('Post', 'fast', { eventId: 'second' });
  await vi.advanceTimersByTimeAsync(0);
  posts.finishLoads();
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.events()).toEqual(['first']);
  posts.finishLoads();
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.events()).toEqual(['first', 'first', 'second', 'second']);
});

test('nested live views may update a record also selected by a different root', async () => {
  const posts = await watchPosts();
  await posts.control([
    {
      entityId: 'slow',
      id: 'slow',
      kind: 'subscribe',
      select: ['id', 'related.title'],
      type: 'Post',
    },
  ]);
  posts.update('slow', 'first');
  posts.update('fast', 'second');
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.reads).toEqual(['slow']);
  posts.finishLoads();
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.events()).toEqual(['first', 'second']);
});

test('a cancelled read retains its server slot until it settles, then streams take turns', async () => {
  const posts = await watchPosts(1);
  const other = await openLiveStream(posts.server);
  cleanups.push(() => other.reader.cancel());
  await other.control([
    { entityId: 'other', id: 'other', kind: 'subscribe', select: ['id'], type: 'Post' },
  ]);
  posts.update('slow', 'one');
  posts.update('fast', 'two');
  posts.update('fast', 'three');
  posts.update('other', 'four');
  await vi.advanceTimersByTimeAsync(0);
  await posts.unsubscribe('slow');
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.reads).toEqual(['slow']);
  posts.finishLoads();
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.reads).toEqual(['slow', 'other', 'fast', 'fast']);
  expect(posts.events()).toEqual(['two', 'three']);
});

// Use a different type so list membership does not depend on the pending post.
const notes = { ...listSubscription, procedure: 'notes', type: 'Note' };

test('each stream is limited to two concurrent event reads', async () => {
  const posts = await watchPosts();
  await posts.control([notes]);
  posts.update('slow', 'one');
  posts.live.connection('notes').appendNode('Note', 'slow-list', { eventId: 'two' });
  posts.update('fast', 'three');
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.reads).toEqual(['slow', 'slow-list']);
  posts.finishLoads();
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.reads).toEqual(['slow', 'slow-list', 'fast']);
});

test('cancellation frees queued capacity immediately', async () => {
  const posts = await watchPosts(16, 2);
  await posts.control([notes]);
  posts.update('slow', 'one');
  await vi.advanceTimersByTimeAsync(0);
  posts.live.connection('notes').appendNode('Note', 'a', { eventId: 'two' });
  posts.update('fast', 'three');
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.events()).toEqual(['two', 'three']);
  posts.update('slow', 'four');
  posts.update('slow', 'five');
  await posts.unsubscribe('slow');
  posts.update('fast', 'six');
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.events()).toEqual(['two', 'three', 'six']);
});

test.each([false, true])(
  'parallel results respect backpressure and cancellation (cancel %s)',
  async (cancel) => {
    const posts = await watchPosts();
    const { control, reader } = await openLiveStream(posts.server);
    cleanups.push(() => reader.cancel());
    await control(
      ['a', 'b', 'c'].map((id) => ({
        entityId: id,
        id,
        kind: 'subscribe',
        select: ['id'],
        type: 'Post',
      })),
    );
    for (const id of ['a', 'b', 'c']) {
      posts.update(id, 'event-' + id);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(posts.reads).toEqual(['a', 'b']);
    if (cancel) {
      await control([{ id: 'b', kind: 'unsubscribe' }]);
    }
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await read()).toContain('event-a');
    if (!cancel) {
      expect(await read()).toContain('event-b');
    }
    expect(await read()).toContain('event-c');
  },
);

test('cancelling a queued list event unblocks independent entity reads', async () => {
  const posts = await watchPosts();
  await posts.control([listSubscription]);
  posts.update('slow', 'first');
  posts.live.connection('posts').appendNode('Post', 'new', { eventId: 'second' });
  posts.update('fast', 'third');
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.events()).toEqual([]);
  await posts.unsubscribe('list');
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.events()).toEqual(['third']);
  posts.finishLoads();
  await vi.advanceTimersByTimeAsync(0);
  expect(posts.events()).toEqual(['third', 'first']);
});

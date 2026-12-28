import { expect, test, vi } from 'vite-plus/test';
import { createLiveEventBus } from '../live.ts';

test('live event bus yields update events', async () => {
  const live = createLiveEventBus();
  const iterator = live.subscribe('User', 'user-1')[Symbol.asyncIterator]();
  const next = iterator.next();

  live.update('User', 'user-1', { changed: ['name'], eventId: 'event-1' });

  await expect(next).resolves.toEqual({
    done: false,
    value: [
      {
        changed: ['name'],
        eventId: 'event-1',
        id: 'user-1',
        type: 'update',
      },
    ],
  });

  await iterator.return?.();
});

test('live event bus yields delete events', async () => {
  const live = createLiveEventBus();
  const iterator = live.subscribe('User', 'user-1')[Symbol.asyncIterator]();
  const next = iterator.next();

  live.delete('User', 'user-1', { eventId: 'event-2' });

  await expect(next).resolves.toEqual({
    done: false,
    value: [
      {
        eventId: 'event-2',
        id: 'user-1',
        type: 'delete',
      },
    ],
  });

  await iterator.return?.();
});

test('live event bus supports popular fanout without listener warnings', async () => {
  const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
  const live = createLiveEventBus();
  const iterators = Array.from({ length: 11 }, () =>
    live.subscribe('Post', 'post-1')[Symbol.asyncIterator](),
  );

  expect(emitWarning).not.toHaveBeenCalled();

  for (const iterator of iterators) {
    await iterator.return?.();
  }
  emitWarning.mockRestore();
});

test('live event bus yields scoped and global connection events', async () => {
  const live = createLiveEventBus();
  const scopedSubscription = live.subscribeConnection({
    args: { categoryId: 'fruit' },
    procedure: 'posts',
  });
  const otherSubscription = live.subscribeConnection({
    args: { categoryId: 'vegetables' },
    procedure: 'posts',
  });
  const scopedIterator = scopedSubscription[Symbol.asyncIterator]();
  const otherIterator = otherSubscription[Symbol.asyncIterator]();

  const scopedNext = scopedIterator.next();
  live.connection('posts', { categoryId: 'fruit' }).appendNode('Post', 'post-1', {
    eventId: 'event-3',
  });

  await expect(scopedNext).resolves.toEqual({
    done: false,
    value: [
      {
        eventId: 'event-3',
        id: 'post-1',
        nodeType: 'Post',
        type: 'appendNode',
      },
    ],
  });

  const globalScopedNext = scopedIterator.next();
  const globalOtherNext = otherIterator.next();
  live.connection('posts').invalidate({ eventId: 'event-4' });

  await expect(globalScopedNext).resolves.toEqual({
    done: false,
    value: [{ eventId: 'event-4', type: 'invalidate' }],
  });
  await expect(globalOtherNext).resolves.toEqual({
    done: false,
    value: [{ eventId: 'event-4', type: 'invalidate' }],
  });

  await scopedIterator.return?.();
  await otherIterator.return?.();
});

test('live connection iterators settle concurrent reads in order and release them on return', async () => {
  const live = createLiveEventBus();
  const iterator = live.subscribeConnection({ procedure: 'posts' })[Symbol.asyncIterator]();
  const first = iterator.next();
  const second = iterator.next();

  live.connection('posts').invalidate({ eventId: 'first' });
  live.connection('posts', {}).invalidate({ eventId: 'second' });

  try {
    await expect(second).resolves.toMatchObject({ value: [{ eventId: 'second' }] });
    await expect(first).resolves.toMatchObject({ value: [{ eventId: 'first' }] });

    const pending = [iterator.next(), iterator.next()];
    await iterator.return?.();
    await expect(Promise.all(pending)).resolves.toEqual([
      { done: true, value: undefined },
      { done: true, value: undefined },
    ]);
  } finally {
    await iterator.return?.();
  }
});

test('a broadcast preserves the event ID when a filtered list must refetch', async () => {
  const live = createLiveEventBus();
  const subscribe = (args: Record<string, unknown>) =>
    live.subscribeConnection({ args, procedure: 'posts' })[Symbol.asyncIterator]();
  const filtered = subscribe({ categoryId: 'fruit', first: 5 });
  const page = subscribe({ after: 'cursor', first: 5 });
  try {
    live.connection('posts').prependEdge('Post', '1', { eventId: 'new' });
    expect((await filtered.next()).value).toEqual([{ eventId: 'new', type: 'invalidate' }]);
    expect((await page.next()).value).toMatchObject([
      { eventId: 'new', id: '1', type: 'prependEdge' },
    ]);

    live.connection('posts').deleteEdge('Post', '1');
    expect((await filtered.next()).value).toMatchObject([{ id: '1', type: 'deleteEdge' }]);
  } finally {
    await filtered.return?.();
    await page.return?.();
  }
});

test('live event bus matches numeric and string connection id args', async () => {
  const live = createLiveEventBus();
  const args = { id: '123' };
  const subscription = live.subscribeConnection({ args, procedure: 'Post.comments' });
  args.id = '456';
  const iterator = subscription[Symbol.asyncIterator]();
  const next = iterator.next();

  live.connection('Post.comments', args).invalidate();
  live.connection('Post.comments', { id: 123 }).appendNode('Comment', 'comment-1', {
    eventId: 'event-5',
  });

  await expect(next).resolves.toEqual({
    done: false,
    value: [
      {
        eventId: 'event-5',
        id: 'comment-1',
        nodeType: 'Comment',
        type: 'appendNode',
      },
    ],
  });

  await iterator.return?.();
});

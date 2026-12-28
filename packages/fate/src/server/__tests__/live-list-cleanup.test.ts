import { getEventListeners } from 'node:events';
import { expect, test, vi } from 'vite-plus/test';
import { createLiveEventBus } from '../live.ts';

const procedure = 'Post.comments';
const args = { id: '1', search: 'new' };

test.each([
  { ownerId: undefined, scoped: false },
  { ownerId: '1', scoped: false },
  { ownerId: undefined, scoped: true },
  { ownerId: '1', scoped: true },
])(
  'one abort listener releases every authorized list topic ($scoped, $ownerId)',
  ({ ownerId, scoped }) => {
    const live = createLiveEventBus();
    const listen = scoped ? live.listenScopedConnection! : live.listenConnection!;
    const controller = new AbortController();
    const { signal } = controller;
    const received: Array<string> = [];
    const stop = listen({ args, ownerId, procedure }, (event) => received.push(event.type), {
      signal,
    });
    expect(getEventListeners(signal, 'abort')).toHaveLength(1);

    const publish = () => {
      live.connection(procedure, args).appendNode('Comment', 'a');
      live.invalidateOwner(procedure, '1');
      live.connection(procedure).deleteEdge('Comment', 'b');
    };
    publish();
    expect(received).toEqual([
      'appendNode',
      ...(ownerId ? ['invalidate'] : []),
      ...(scoped ? [] : ['deleteEdge']),
    ]);
    received.length = 0;
    controller.abort();
    publish();
    expect(received).toEqual([]);
    stop();
  },
);

test('unsubscribing removes only that registration when callbacks and topics are shared', () => {
  const live = createLiveEventBus();
  const signal = new AbortController().signal;
  const handler = vi.fn();
  const target = { args, ownerId: '1', procedure };
  const first = live.listenConnection!(target, handler, { signal });
  const second = live.listenConnection!(target, handler, { signal });
  first();
  first();
  expect(getEventListeners(signal, 'abort')).toHaveLength(1);
  live.invalidateOwner(procedure, '1');
  expect(handler).toHaveBeenCalledOnce();
  second();
  expect(getEventListeners(signal, 'abort')).toHaveLength(0);
  live.connection(procedure).invalidate();
  live.connection(procedure, args).invalidate();
  live.invalidateOwner(procedure, '1');
  expect(handler).toHaveBeenCalledOnce();
});

test('a signal aborted before registration cannot receive or queue events', async () => {
  const live = createLiveEventBus();
  const signal = AbortSignal.abort();
  const handler = vi.fn();
  const target = { args, ownerId: '1', procedure };
  live.listen!('Post', '1', handler, { signal });
  live.listenScopedConnection!({ args, procedure }, handler, { signal });
  live.listenConnection!(target, handler, { signal });
  live.listenScopedConnection!(target, handler, { signal });
  const iterator = live.subscribeConnection(target, { signal })[Symbol.asyncIterator]();
  live.update('Post', '1');
  live.connection(procedure).invalidate();
  live.connection(procedure, args).invalidate();
  live.invalidateOwner(procedure, '1');
  expect(handler).not.toHaveBeenCalled();
  expect(await iterator.next()).toEqual({ done: true, value: undefined });
  expect(getEventListeners(signal, 'abort')).toHaveLength(0);
});

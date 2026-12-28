import { createClient, createHTTPTransport, view } from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { connectLiveStream } from 'void/live/client';

type Post = { __typename: 'Post'; id: string; title: string };
type Operation = { id: string; kind: string; resume?: string; topic: string };
const TitleView = view<Post>()({ title: true });
const PostView = view<Post>()({ id: true, title: true });
const liveUrl = 'http://local/fate-live';
const topic = 'entity:Post:post-1';

const waitFor = <T>(assertion: () => T) => vi.waitFor(assertion, { interval: 2 });

const setup = (cursors = true, refusal = 'FORBIDDEN') => {
  let source: EventTarget | undefined;
  class TestEventSource extends EventTarget {
    constructor() {
      super();
      source = this;
    }
    close() {
      if (source === this) {
        source = undefined;
      }
    }
  }
  const send = (type: string, data?: unknown) =>
    source!.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  const post: Post = { __typename: 'Post', id: 'post-1', title: 'Draft' };
  const controls: Array<Operation> = [];
  let version = 0;
  let denied = false;
  const cursor = () => `epoch:${version}`;
  const read = vi.fn(async () => [{ ...post }]);
  const onLiveError = vi.fn();
  const transport = createHTTPTransport({
    eventSource: TestEventSource,
    fetch: async (input, init) => {
      const { connectionId, operations } = JSON.parse(String(init?.body));
      if (String(input) === liveUrl) {
        controls.push(...operations);
        return Response.json({
          accepted: true,
          connectionId,
          results: operations.map(({ id, kind, resume }: Operation) =>
            denied
              ? {
                  error: { code: refusal, message: 'Refused' },
                  id,
                  kind,
                  ok: false,
                }
              : {
                  id,
                  kind,
                  ok: true,
                  ...(cursors && {
                    cursor: cursor(),
                    missed: resume !== undefined && resume !== cursor(),
                  }),
                },
          ),
        });
      }
      const data = await read();
      return Response.json({
        results: operations.map(({ id }: Operation) => ({ data, id, ok: true })),
        version: 4,
      });
    },
    live: (url, options) => connectLiveStream(new URL(url), options),
    liveRetryMs: 5,
    liveUrl,
    url: 'http://local/fate',
  });
  const client = createClient({ onLiveError, roots: {}, transport, types: [{ type: 'Post' }] });
  return {
    client,
    controls,
    drop: () => source!.dispatchEvent(new Event('error')),
    onLiveError,
    open: async () => {
      const count = controls.length;
      await waitFor(() => expect(source).toBeDefined());
      send('open');
      send('ready', { maxOperationsPerControlRequest: 100 });
      await waitFor(() => expect(controls.length).toBeGreaterThan(count));
      // Let the connector process the registration response before a simulated drop.
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
    read,
    revoke: (id = '1') =>
      send('revoked', {
        subscriptionId: id,
        topic: controls.find((operation) => operation.id === id)?.topic,
      }),
    send,
    setDenied: (value: boolean) => {
      denied = value;
    },
    setTitle(title: string, deliver = true, subscriptionId = '1') {
      post.title = title;
      version++;
      if (deliver) {
        send('message', {
          ...(cursors && { cursor: cursor() }),
          data: { changed: ['title'], id: post.id },
          eventId: `event-${version}`,
          subscriptionId,
          topic,
          type: 'update',
        });
      }
    },
    title: () => client.store.read('Post:post-1')?.title,
    transport,
    watch: (selection: typeof TitleView = PostView) =>
      client.subscribeLiveView(selection, client.ref<Post>('Post', 'post-1', selection)),
  };
};

test.each([true, false])(
  'a live view catches up without a subsequent event (cursors: %s)',
  async (cursors) => {
    const server = setup(cursors);
    const dispose = server.watch();
    await server.open();
    expect(server.read).not.toHaveBeenCalled();
    server.setTitle('Published while connected');
    await waitFor(() => expect(server.title()).toBe('Published while connected'));

    server.drop();
    await waitFor(() => expect(server.onLiveError).toHaveBeenCalledOnce());
    server.setTitle('Published during the gap', false);
    await server.open();
    expect(server.controls).toEqual([
      { id: '1', kind: 'subscribe', topic },
      {
        id: '1',
        kind: 'subscribe',
        lastEventId: 'event-1',
        topic,
        ...(cursors && { resume: 'epoch:1' }),
      },
    ]);
    await waitFor(() => expect(server.title()).toBe('Published during the gap'));
    expect(server.read).toHaveBeenCalledTimes(2);
    dispose();
  },
);

test.each(['write', 'delete', 'stale miss', 'live update'])(
  'a delayed recovery respects a newer change (%s)',
  async (change) => {
    const server = setup();
    const dispose = server.watch();
    const snapshot = Promise.withResolvers<Array<Post>>();
    let second: (() => void) | undefined;
    try {
      await server.open();
      server.setTitle('Initial');
      await waitFor(() => expect(server.title()).toBe('Initial'));
      server.drop();
      server.setTitle('Snapshot', false);
      server.read.mockReturnValueOnce(snapshot.promise);
      await server.open();
      await waitFor(() => expect(server.read).toHaveBeenCalledTimes(2));

      if (change === 'live update') {
        second = server.watch(TitleView);
        await waitFor(() => expect(server.controls.at(-1)?.id).toBe('2'));
        server.setTitle('Newer', true, '2');
        await waitFor(() => expect(server.title()).toBe('Newer'));
      } else if (change === 'delete') {
        server.client.deleteRecord('Post', 'post-1');
      } else {
        server.client.write('Post', { id: 'post-1', title: 'Newer' }, new Set(['title']));
      }
      snapshot.resolve(
        change === 'stale miss' ? [] : [{ __typename: 'Post', id: 'post-1', title: 'Snapshot' }],
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(server.title()).toBe(change === 'delete' ? undefined : 'Newer');
    } finally {
      second?.();
      dispose();
    }
  },
);

test('a missing record on recovery ends the subscription', async () => {
  const server = setup();
  const dispose = server.watch();
  try {
    await server.open();
    server.setTitle('Initial');
    await waitFor(() => expect(server.title()).toBe('Initial'));
    server.drop();
    server.setTitle('Deleted', false);
    server.read.mockResolvedValueOnce([]);
    await server.open();
    await waitFor(() => expect(server.controls.at(-1)?.kind).toBe('unsubscribe'));
    expect(server.title()).toBeUndefined();
  } finally {
    dispose();
  }
});

test.each(['record', 'list'])(
  'a failed %s refresh retries on the next clean reconnect until it succeeds',
  async (kind) => {
    const server = setup();
    const recover = vi.fn(async () => {});
    const list = kind === 'list';
    const dispose = list
      ? server.transport.subscribeConnection!('posts', 'Post', undefined, ['title'], undefined, {
          onError: server.onLiveError,
          onEvent: vi.fn(),
          onRecover: recover,
        })
      : server.watch();
    const refresh = list ? recover : server.read;
    try {
      await server.open();
      server.drop();
      server.setTitle('Missed', false);
      const error = new Error('Temporary failure');
      refresh.mockRejectedValueOnce(error);
      await server.open();
      await waitFor(() => expect(server.onLiveError).toHaveBeenCalledWith(error));
      expect(refresh).toHaveBeenCalledOnce();

      server.drop();
      await server.open();
      expect(refresh).toHaveBeenCalledTimes(2);
      if (!list) {
        expect(server.title()).toBe('Missed');
      }

      server.drop();
      await server.open();
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  },
);

test('a clean reconnect needs no reads and two missed list topics need one recovery', async () => {
  const server = setup();
  const onRecover = vi.fn();
  const dispose = server.transport.subscribeConnection!(
    'posts',
    'Post',
    undefined,
    ['title'],
    undefined,
    { onEvent: vi.fn(), onRecover },
  );
  await server.open();
  server.drop();
  await server.open();
  expect(onRecover).not.toHaveBeenCalled();
  server.drop();
  server.setTitle('Changed', false);
  await server.open();
  await waitFor(() => expect(onRecover).toHaveBeenCalledOnce());
  expect(server.controls).toHaveLength(6);
  dispose();
});

test.each(['initial', 'reconnect', 'revoked'])(
  'reports a refused subscription once and allows a new reader (%s)',
  async (when) => {
    const server = setup();
    if (when === 'initial') {
      server.setDenied(true);
    }
    const dispose = server.watch();
    await server.open();
    if (when === 'reconnect') {
      server.drop();
      server.setTitle('Inaccessible', false);
      server.setDenied(true);
      await server.open();
    } else if (when === 'revoked') {
      server.revoke();
    }
    await waitFor(() =>
      expect(server.onLiveError).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'FORBIDDEN' }),
      ),
    );
    expect(server.onLiveError).toHaveBeenCalledTimes(when === 'reconnect' ? 2 : 1);
    expect(server.read).not.toHaveBeenCalled();
    server.setDenied(false);
    const next = server.watch();
    dispose();
    await server.open();
    expect(server.controls.at(-1)?.id).toBe('2');
    next();
  },
);

test.each(['record', 'list'])('a terminal %s refusal lets a new reader subscribe', async (kind) => {
  const server = setup(true, 'BAD_REQUEST');
  const watch =
    kind === 'record'
      ? server.watch
      : () =>
          server.client.subscribeLiveListView(PostView, {
            field: 'posts',
            key: 'posts',
            owner: 'posts',
            procedure: 'posts',
            root: true,
            type: 'Post',
          });
  server.setDenied(true);
  const first = watch();
  await server.open();
  await waitFor(() =>
    expect(server.onLiveError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: 'BAD_REQUEST' }),
    ),
  );
  server.setDenied(false);
  const next = watch();
  first();
  try {
    await server.open();
    expect(server.controls).toContainEqual(expect.objectContaining({ id: '2', kind: 'subscribe' }));
  } finally {
    next();
  }
});

test('an owner list refetches on a broadcast insert and loads a node for an exact insert', async () => {
  const server = setup();
  const onEvent = vi.fn();
  const dispose = server.transport.subscribeConnection!(
    'User.posts',
    'Post',
    { id: 'alice' },
    ['title'],
    undefined,
    { onEvent },
  );
  try {
    await server.open();
    const insert = (subscriptionId: string) =>
      server.send('message', {
        data: { id: 'post-1', nodeType: 'Post' },
        subscriptionId,
        topic: server.controls.find(({ id }) => id === subscriptionId)?.topic,
        type: 'appendNode',
      });
    insert('1:global');
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'invalidate' });
    expect(server.read).not.toHaveBeenCalled();
    insert('1');
    await waitFor(() => expect(onEvent).toHaveBeenCalledTimes(2));
    expect(onEvent.mock.calls[1][0]).toMatchObject({
      edge: { node: { id: 'post-1' } },
      type: 'appendNode',
    });
    expect(server.read).toHaveBeenCalledOnce();
  } finally {
    dispose();
  }
});

test('losing the broadcast topic keeps the scoped list live until its own access is revoked', async () => {
  const server = setup();
  const onError = vi.fn();
  const onRecover = vi.fn();
  const dispose = server.transport.subscribeConnection!(
    'posts',
    'Post',
    undefined,
    ['title'],
    undefined,
    { onError, onEvent: vi.fn(), onRecover },
  );
  await server.open();
  server.revoke('1:global');
  expect(onError).not.toHaveBeenCalled();
  server.drop();
  server.setTitle('Changed', false);
  await server.open();
  expect(server.controls.map(({ id }) => id)).toEqual(['1', '1:global', '1']);
  expect(onRecover).toHaveBeenCalledOnce();
  onError.mockClear();
  server.revoke();
  expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'FORBIDDEN' }));
  dispose();
});

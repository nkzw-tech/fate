import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { createConnectionReader } from '../list.ts';
import { mutation } from '../mutation.ts';
import { withOptimisticSnapshot } from '../optimistic-snapshot.ts';
import { clientRoot } from '../root.ts';
import { dataView, list } from '../server/dataView.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createFateServer } from '../server/http.ts';
import { createLiveEventBus } from '../server/live.ts';
import type { Transport } from '../transport.ts';
import { ConnectionTag, type ConnectionMetadata } from '../types.ts';
import { view } from '../view.ts';
import { singleSource } from './fixtures/single-source.ts';
import waitFor from './waitFor.ts';

type Comment = { __typename: 'Comment'; id: string; text: string };
type Post = { __typename: 'Post'; comments: Array<Comment>; id: string; title: string };

const complete = ['1', '2', '3', '4'];
const withArrival = [...complete, '5'];
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

const CommentView = view<Comment>()({ id: true, text: true });
const connectionSelection = {
  items: { cursor: true, node: CommentView },
  pagination: { hasNext: true, hasPrevious: true, nextCursor: true, previousCursor: true },
} as const;
const metadataOf = (connection: { items: ReadonlyArray<unknown> }) =>
  (connection as typeof connection & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag];
const comment = (id: string): Comment => ({ __typename: 'Comment', id, text: `Comment ${id}` });

/**
 * A client that has loaded comments 1 and 2, as a root list or nested in a post. The server then
 * gains the `missed` comments without a live event.
 */
const setup = async ({
  after,
  first = 10,
  missed = ['3', '4'],
  nested,
  stored = ['1', '2'],
  versioned = false,
}: {
  after?: string;
  first?: number;
  missed?: ReadonlyArray<string>;
  nested: boolean;
  stored?: ReadonlyArray<string>;
  versioned?: boolean;
}) => {
  const server = { empty: false, ids: [...stored], revision: 1 };
  let held: { reads: 'after' | 'before'; released: Promise<void> } | undefined;
  const read = (args: Record<string, unknown> | undefined) => {
    const { after, first: size } = args as { after?: string; first: number };
    const start = after === undefined ? 0 : server.ids.indexOf(after) + 1;
    const ids = server.ids.slice(start, start + size);
    const hasNext = start + size < server.ids.length;
    const connection = {
      items: ids.map((id) => ({ cursor: id, node: comment(id) })),
      pagination: {
        hasNext,
        hasPrevious: start > 0,
        nextCursor: hasNext ? ids.at(-1) : undefined,
        previousCursor: start > 0 ? ids[0] : undefined,
      },
    };
    return { connection: server.empty ? null : connection, revision: server.revision };
  };
  const fetchComments = vi.fn(async (args: Record<string, unknown> | undefined) => {
    const hold = held;
    held = undefined;
    if (hold?.reads === 'before') {
      const response = read(args);
      await hold.released;
      return response;
    }
    await hold?.released;
    return read(args);
  });
  const fetchPost = async (args: Record<string, unknown> | undefined) => {
    const { connection, revision } = await fetchComments(
      args?.comments as Record<string, unknown> | undefined,
    );
    const post = { comments: connection, id: 'post', title: 'old' };
    return versioned ? withOptimisticSnapshot(post, { revision }) : post;
  };
  const subscribeConnection = vi.fn<NonNullable<Transport['subscribeConnection']>>(() => () => {});
  const mutate = vi.fn();
  mutate.mockImplementation(async (_name, { id }: { id: string }) => comment(id));
  const roots = {
    comments: clientRoot<Comment, 'Comment'>('Comment'),
    post: clientRoot<Post, 'Post'>('Post'),
  };
  const mutations = { add: mutation<Comment, { id: string }, Comment>('Comment') };
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: {
      fetchById: async (_type, _ids, _select, args) => [await fetchPost(args)],
      fetchList: async (_name, _select, args) => (await fetchComments(args)).connection,
      mutate,
      subscribeConnection,
    },
    types: [
      { fields: { comments: { listOf: 'Comment' }, title: 'scalar' }, type: 'Post' },
      { fields: { text: 'scalar' }, type: 'Comment' },
    ],
  });

  const args = after === undefined ? { first } : { after, first };
  const PostView = view<Post>()({
    comments: { args, ...connectionSelection },
    id: true,
    title: true,
  });
  const listRequest = { comments: { args, list: connectionSelection } };
  const refresh = (): Promise<unknown> =>
    nested
      ? client.request({ post: { id: 'post', view: PostView } }, { mode: 'network-only' })
      : client.request(listRequest, { mode: 'network-only' });
  await refresh();
  const connection = async () =>
    nested
      ? (await client.readView(PostView, client.ref<Post>('Post', 'post', PostView))).data!.comments
      : client.getRequestResult(listRequest).comments;
  const ids = async () => (await connection()).items.map(({ node }) => node.id);
  const metadata = metadataOf(await connection());
  cleanups.push(client.subscribeLiveListView(CommentView, metadata));
  const handlers = subscribeConnection.mock.calls[0][5];
  expect(await ids()).toEqual(['1', '2']);

  server.ids.push(...missed);
  server.revision++;

  return {
    add: async (id: string, implicit = false) => {
      server.ids.push(id);
      server.revision++;
      await client.mutations.add({
        input: { id },
        insert: implicit ? 'after' : { into: await connection(), position: 'after' },
        view: CommentView,
      });
    },
    append: (id: string) => {
      server.ids.push(id);
      server.revision++;
      handlers.onEvent({
        edge: { cursor: id, node: comment(id) },
        nodeType: 'Comment',
        type: 'appendNode',
      });
    },
    cachedList: () => client.store.getListState(metadata.key),
    connection,
    /** Delay the next read. The server reads the list `before` or `after` the delay. */
    delete: (id: string) => {
      server.ids.splice(server.ids.indexOf(id), 1);
      client.deleteRecord('Comment', id);
    },
    empty: (empty = true) => {
      server.empty = empty;
    },
    hold: (reads: 'after' | 'before' = 'after') => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const calls = fetchComments.mock.calls.length;
      held = { reads, released: promise };
      return {
        release: resolve,
        started: () => waitFor(() => expect(fetchComments).toHaveBeenCalledTimes(calls + 1)),
      };
    },
    ids,
    insertAfter: (id: string, targetCursor: string) => {
      server.ids.splice(server.ids.indexOf(targetCursor) + 1, 0, id);
      server.revision++;
      handlers.onEvent({
        edge: { cursor: id, node: comment(id) },
        nodeType: 'Comment',
        targetCursor,
        type: 'insertEdgeAfter',
      });
    },
    invalidate: async () => client.invalidate([await connection()]),
    loadMore: () => createConnectionReader(client, metadata).load(CommentView, 'forward'),
    mutate,
    prepend: (id: string) => {
      server.ids.unshift(id);
      server.revision++;
      handlers.onEvent({
        edge: { cursor: id, node: comment(id) },
        nodeType: 'Comment',
        type: 'prependNode',
      });
    },
    reader: () => createConnectionReader(client, metadata),
    reads: () => fetchComments.mock.calls.length,
    recover: async () => handlers.onRecover!(new AbortController().signal),
    refresh,
    remove: (id: string) => {
      if (server.ids.includes(id)) {
        server.ids.splice(server.ids.indexOf(id), 1);
      }
      server.revision++;
      handlers.onEvent({ id, nodeType: 'Comment', type: 'deleteEdge' });
    },
    replace: (ids: Array<string>) => {
      server.ids = ids;
      ++server.revision;
    },
    setTitle: () =>
      client.write('Post', { id: 'post', title: 'fresh' }, new Set(['title']), undefined, 'none'),
    title: () => client.store.read('Post:post')?.title,
    transaction: (apply: () => void) => client.store.transaction(apply),
  };
};

type ListScenario = Awaited<ReturnType<typeof setup>>;

/** Start `read`, let `change` happen before its response arrives, and return the final list. */
const during = async (
  scenario: ListScenario,
  read: () => Promise<unknown>,
  change: () => unknown,
  reads?: 'after' | 'before',
) => {
  const { release, started } = scenario.hold(reads);
  const reading = read();
  await started();
  await change();
  release();
  await reading;
  return scenario.ids();
};

describe.each([
  { kind: 'root', nested: false },
  { kind: 'nested', nested: true },
])('$kind list', ({ nested }) => {
  test('a refresh and a reconnect recovery restore missed items', async () => {
    const refreshing = await setup({ nested });
    await refreshing.refresh();
    expect(await refreshing.ids()).toEqual(complete);

    const recovering = await setup({ nested });
    await recovering.recover();
    expect(await recovering.ids()).toEqual(complete);
  });

  test('a refresh replays only committed membership changes', async () => {
    const scenario = await setup({ nested });
    const result = await during(
      scenario,
      scenario.refresh,
      () => {
        scenario.transaction(() => scenario.append('5'));
        expect(() =>
          scenario.transaction(() => {
            scenario.remove('2');
            throw new Error('rollback');
          }),
        ).toThrow('rollback');
      },
      'before',
    );
    expect(result).toEqual(withArrival);
  });

  test('an item that arrives before or after a refresh joins the refreshed list', async () => {
    const before = await setup({ nested });
    before.append('5');
    await before.refresh();
    expect(await before.ids()).toEqual(withArrival);

    const after = await setup({ nested });
    await after.refresh();
    await after.add('5');
    expect(await after.ids()).toEqual(withArrival);
  });

  test('a refresh applies when a live item arrives during it', async () => {
    const scenario = await setup({ nested });
    expect(await during(scenario, scenario.refresh, () => scenario.append('5'))).toEqual(
      withArrival,
    );
  });

  // The response doesn't contain the new item, so applying it as it is would lose the item instead.
  test('a refresh read before a live item arrives keeps that item', async () => {
    const scenario = await setup({ nested });
    expect(await during(scenario, scenario.refresh, () => scenario.append('5'), 'before')).toEqual(
      withArrival,
    );
  });

  test('a refresh applies when an insert mutation confirms during it', async () => {
    const scenario = await setup({ nested });
    expect(await during(scenario, scenario.refresh, () => scenario.add('5'))).toEqual(withArrival);
  });

  test('a live append followed by a confirmed mutation retains delivery order', async () => {
    const scenario = await setup({ nested });
    const result = await during(
      scenario,
      scenario.refresh,
      async () => {
        scenario.append('5');
        await scenario.add('6');
      },
      'before',
    );
    expect(result).toEqual([...withArrival, '6']);
  });

  test('a reconnect recovery applies when a live item arrives during it', async () => {
    const scenario = await setup({ nested });
    expect(await during(scenario, scenario.recover, () => scenario.append('5'))).toEqual(
      withArrival,
    );
  });

  test('an item removed during a refresh does not come back', async () => {
    const scenario = await setup({ nested });
    expect(await during(scenario, scenario.refresh, () => scenario.remove('2'), 'before')).toEqual([
      '1',
      '3',
      '4',
    ]);
  });

  test('a removal also suppresses an edge which was outside the cached page', async () => {
    const scenario = await setup({ nested });
    expect(await during(scenario, scenario.refresh, () => scenario.remove('4'), 'before')).toEqual([
      '1',
      '2',
      '3',
    ]);
  });

  test('a run of removals stops at a later insertion of the same row', async () => {
    const scenario = await setup({ nested });
    const result = await during(
      scenario,
      scenario.refresh,
      () => {
        scenario.remove('1');
        scenario.remove('3');
        scenario.append('1');
        scenario.remove('4');
      },
      'before',
    );
    expect(result).toEqual(['2', '1']);
  });

  test('replay preserves relative order without another request', async () => {
    const scenario = await setup({ nested });
    expect(
      await during(
        scenario,
        scenario.refresh,
        () => {
          scenario.insertAfter('6', '2');
          scenario.remove('1');
          scenario.append('5');
        },
        'before',
      ),
    ).toEqual(['2', '6', '3', '4', '5']);
    expect(scenario.reads()).toBe(2);
  });

  test('a targeted insert cannot move a newer row ahead of a later prepend when its anchor disappears', async () => {
    const scenario = await setup({ nested });
    await during(scenario, scenario.refresh, () => {
      scenario.prepend('5');
      scenario.insertAfter('6', '5');
      scenario.remove('5');
      scenario.prepend('7');
    });
    await waitFor(async () => expect(await scenario.ids()).toEqual(['7', '6', ...complete]));
  });

  test('a missing destination cursor during replay triggers reconciliation', async () => {
    const scenario = await setup({ nested });
    scenario.replace(['1', '3', '4']);
    await during(
      scenario,
      scenario.refresh,
      () => {
        scenario.replace(complete.slice());
        scenario.insertAfter('6', '2');
      },
      'before',
    );
    await waitFor(async () => expect(await scenario.ids()).toEqual(['1', '2', '6', '3', '4']));
  });

  test('a later authoritative read may drop previously confirmed edits', async () => {
    const scenario = await setup({ nested });
    await during(scenario, scenario.refresh, () => scenario.append('5'), 'before');
    scenario.replace(['1', '3']);
    await scenario.refresh();
    expect(await scenario.ids()).toEqual(['1', '3']);
  });

  test('a newer refresh wins even when an edit preceded it', async () => {
    const scenario = await setup({ nested });
    const { release, started } = scenario.hold('before');
    const stale = scenario.recover();
    await started();
    scenario.append('5');
    scenario.replace(['1', '6']);
    await scenario.refresh();
    release();
    await stale;
    expect(await scenario.ids()).toEqual(['1', '6']);
  });

  test('deleting an entity keeps unrelated new members from the pending refresh', async () => {
    const scenario = await setup({ nested });
    expect(await during(scenario, scenario.refresh, () => scenario.delete('1'), 'before')).toEqual([
      '2',
      '3',
      '4',
    ]);
  });

  test('a delayed response cannot restore old removals after the edit limit', async () => {
    const scenario = await setup({ nested });
    const result = await during(
      scenario,
      scenario.refresh,
      () => {
        scenario.remove('1');
        for (let i = 0; i < 1000; i++) {
          scenario.remove('missing');
        }
      },
      'before',
    );
    expect(result).not.toContain('1');
    await scenario.refresh();
    expect(await scenario.ids()).toEqual(['2', '3', '4']);
  });

  test.each(['refresh', 'recover'] as const)(
    'a late null response preserves newer membership during %s',
    async (read) => {
      const scenario = await setup({ nested });
      scenario.empty();
      expect(await during(scenario, scenario[read], () => scenario.append('5'), 'before')).toEqual([
        '1',
        '2',
        '5',
      ]);
    },
  );

  const paged = { first: 2, missed: [], nested, stored: complete };

  test('a mutation promotes a hidden live row without retaining it twice', async () => {
    const scenario = await setup(paged);
    scenario.append('5');
    scenario.append('6');
    expect(scenario.cachedList()?.liveAfterIds).toEqual(['Comment:5', 'Comment:6']);
    scenario.replace([...withArrival]);
    await scenario.add('6');
    expect(scenario.cachedList()?.pendingAfterIds).toEqual(['Comment:6']);
    expect(scenario.cachedList()?.liveAfterIds).toEqual(['Comment:5']);
    expect(await scenario.ids()).toEqual(['1', '2', '6']);
  });

  test('a null cursor response preserves the invalidated window', async () => {
    const scenario = await setup({ ...paged, after: '0', stored: ['0', ...complete] });
    await scenario.invalidate();
    scenario.empty();
    await scenario.refresh();
    expect(await scenario.ids()).toEqual(['1', '2']);
    expect(scenario.cachedList()?.stale).toBe(true);
  });

  test('a mounted reader drops its original rows and pagination when the connection becomes null', async () => {
    const scenario = await setup(paged);
    const reader = scenario.reader();
    const changed = vi.fn(() => reader.getSnapshot());
    cleanups.push(reader.subscribe(changed));
    expect(reader.getSnapshot()?.pagination?.hasNext).toBe(true);
    scenario.empty();
    await scenario.refresh();
    expect(changed.mock.results.at(-1)?.value).toMatchObject({
      ids: [],
      pagination: { hasNext: false, hasPrevious: false },
    });
    expect(reader.getSnapshot()).toBe(reader.getSnapshot());
    scenario.append('5');
    expect(reader.getSnapshot()?.ids).toEqual([]);
    expect(scenario.cachedList()).toBeUndefined();
    scenario.empty(false);
    await scenario.refresh();
    expect(reader.getSnapshot()?.ids).toEqual(['Comment:1', 'Comment:2']);
  });

  test('a refresh reopening a null list reconciles arrivals during the read', async () => {
    const scenario = await setup({ nested });
    scenario.empty();
    await scenario.refresh();
    scenario.empty(false);
    expect(await during(scenario, scenario.refresh, () => scenario.append('5'), 'before')).toEqual(
      withArrival,
    );
  });

  test('a pending insertion cannot reopen a list cleared by a newer read', async () => {
    const scenario = await setup(paged);
    const response = Promise.withResolvers<Comment>();
    scenario.mutate.mockReturnValueOnce(response.promise);
    const mutation = scenario.add('5');
    await waitFor(() => expect(scenario.mutate).toHaveBeenCalledOnce());
    scenario.empty();
    await scenario.refresh();
    response.resolve(comment('5'));
    await mutation;
    expect(scenario.cachedList()).toBeUndefined();
    expect(await scenario.connection()).toBeNull();
  });

  test('a reconnect returning null clears the previous connection', async () => {
    const scenario = await setup({ nested });
    scenario.empty();
    await scenario.recover();
    expect(await scenario.connection()).toBeNull();
    expect(scenario.cachedList()).toBeUndefined();
  });

  test('a refresh returning null prevents a pending page from restoring old rows', async () => {
    const scenario = await setup(paged);
    const { release, started } = scenario.hold('before');
    const page = scenario.loadMore();
    await started();
    scenario.empty();
    await scenario.refresh();
    release();
    await page;
    expect(await scenario.connection()).toBeNull();
    expect(scenario.cachedList()).toBeUndefined();
  });

  test('"Load more" adds its page', async () => {
    const scenario = await setup(paged);
    await scenario.loadMore();
    expect(await scenario.ids()).toEqual(complete);
  });

  test('"Load more" adds its page when a live item arrives during it', async () => {
    const scenario = await setup(paged);
    expect(await during(scenario, scenario.loadMore, () => scenario.prepend('0'))).toEqual(
      complete,
    );
  });
});

test('replaying list edits does not roll back newer owner fields', async () => {
  const scenario = await setup({ nested: true });
  await during(
    scenario,
    scenario.refresh,
    () => {
      scenario.setTitle();
      scenario.append('5');
    },
    'before',
  );
  expect(await scenario.ids()).toEqual(withArrival);
  expect(scenario.title()).toBe('fresh');
});

test('an implicit mutation insertion during a root refresh is preserved', async () => {
  const scenario = await setup({ nested: false });
  expect(await during(scenario, scenario.refresh, () => scenario.add('5', true), 'before')).toEqual(
    withArrival,
  );
});

test('a versioned owner refresh applies when a live item arrives during it', async () => {
  const scenario = await setup({ nested: true, versioned: true });
  expect(await during(scenario, scenario.refresh, () => scenario.append('5'))).toEqual(withArrival);
});

/** The same list, over HTTP and the native event stream of a real server. */
const setupServer = async () => {
  const commentView = dataView<{ id: string; text: string }>('Comment')({ id: true, text: true });
  const source = { id: 'id', view: commentView };
  const rows = ['1', '2'].map(comment);
  const bus = createLiveEventBus();
  const server = createFateServer({
    live: bus,
    roots: { comments: list(commentView) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([
        [
          source,
          {
            byIds: async ({ ids }) => rows.filter(({ id }) => ids.includes(id)),
            connection: async ({ take }) => rows.slice(0, take),
          },
        ],
      ]),
    },
  });
  const onLiveError = vi.fn();
  let held: Promise<void> | undefined;
  let reads = 0;
  let subscribed = false;
  const roots = { comments: clientRoot<Comment, 'Comment'>('Comment') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    onLiveError,
    roots,
    transport: createHTTPTransport({
      fetch: async (url, init) => {
        const request = new Request(url, init);
        if (request.url.endsWith('/live')) {
          const response = await server.handleLiveRequest(request);
          subscribed ||= request.method === 'POST';
          return response;
        }
        reads++;
        await held;
        return server.handleRequest(request);
      },
      url: 'http://fate.test/fate',
    }),
    types: [{ fields: { text: 'scalar' }, type: 'Comment' }],
  });
  const request = { comments: { args: { first: 10 }, list: connectionSelection } };
  await client.request(request);
  const connection = () => client.getRequestResult(request).comments;
  const ids = () => connection().items.map(({ node }) => node.id);
  const metadata = metadataOf(connection());
  cleanups.push(client.subscribeLiveListView(CommentView, metadata));
  await waitFor(() => expect(subscribed).toBe(true));
  expect(ids()).toEqual(['1', '2']);
  rows.push(comment('3'), comment('4'));

  return {
    append: async (id: string) => {
      rows.push(comment(id));
      bus.connection('comments').appendNode('Comment', id);
      await waitFor(() => expect(ids()).toContain(id));
    },
    hold: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      held = promise;
      const previous = reads;
      return { release: resolve, started: () => waitFor(() => expect(reads).toBe(previous + 1)) };
    },
    ids,
    invalidate: () => bus.connection('comments').invalidate(),
    onLiveError,
    revisit: () => client.request(request, { mode: 'stale-while-revalidate' }),
  };
};

describe.each(['revisit', 'invalidate'] as const)('over a real server, %s', (read) => {
  test('restores missed items', async () => {
    const scenario = await setupServer();
    await scenario[read]();
    await waitFor(() => expect(scenario.ids()).toEqual(complete));
    expect(scenario.onLiveError).not.toHaveBeenCalled();
  });

  test('restores missed items when a live item arrives before the response', async () => {
    const scenario = await setupServer();
    const { release, started } = scenario.hold();
    await scenario[read]();
    await started();
    await scenario.append('5');
    release();
    await waitFor(() => expect(scenario.ids()).toEqual(withArrival));
  });
});

import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { argumentFieldKey } from '../field-key.ts';
import {
  decodeClientHydrationState,
  decodeHydrationValue,
  encodeHydrationValue,
  type FateDehydratedState,
} from '../hydration.ts';
import { mutation } from '../mutation.ts';
import { createNodeRef, getNodeRefId } from '../node-ref.ts';
import { readOptimisticField, withOptimisticSnapshot } from '../optimistic-snapshot.ts';
import { toEntityId } from '../ref.ts';
import { clientRoot, clientValueRoot } from '../root.ts';
import { getListKey, parseListKey, Store } from '../store.ts';
import type { AnyRecord, FateRoots, SelectionOf, ViewSnapshot } from '../types.ts';
import { view } from '../view.ts';

type Post = {
  __typename: 'Post';
  comments: Array<Comment>;
  content: string;
  id: string;
  title: string;
};

type Comment = {
  __typename: 'Comment';
  id: string;
};

const unwrap = <T extends ViewSnapshot<any, any>>(value: PromiseLike<T> & { value?: T }) => {
  if (!value.value) {
    throw new Error(`Expected a fulfilled view.`);
  }
  return value.value.data;
};

const jsonRoundTrip = <T>(value: T): T => {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- Verify JSON transport compatibility.
  return JSON.parse(JSON.stringify(value)) as T;
};

const types = [
  {
    fields: { comments: { listOf: 'Comment' }, content: 'scalar', title: 'scalar' },
    type: 'Post',
  },
  { type: 'Comment' },
] as const;

const createHydrationClient = () =>
  createClient({ roots: {}, transport: { fetchById: vi.fn() }, types });

const createMetadataClient = () =>
  createClient({
    roots: {},
    transport: { fetchById: vi.fn() },
    types: [{ fields: { metadata: 'scalar', stats: { embedded: 'Stats' } }, type: 'Post' }],
  });

const emptyHydrationState = () => ({
  rootLists: [],
  rootRequests: [],
  store: { coverage: [], lists: [], records: [] },
});

const hydrationState = (data: unknown, scope?: string) =>
  ({
    data: encodeHydrationValue(data),
    scope:
      scope ??
      createClient({ roots: {}, transport: { fetchById: vi.fn() }, types }).dehydrate().scope,
    version: 1,
  }) as const;

test('hydrates normalized records and field coverage without refetching', async () => {
  const PostView = view<Post>()({ content: true, id: true, title: true });
  const server = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById: vi.fn() },
    types,
  });

  server.write(
    'Post',
    { __typename: 'Post', content: 'Content', id: 'post-1', title: 'Title' },
    new Set(['content', 'id', 'title']),
  );

  const fetchById = vi.fn();
  const browser = createClient({
    roots: { post: clientRoot('Post') },
    transport: { fetchById },
    types,
  });
  browser.hydrate(jsonRoundTrip(server.dehydrate()));

  const request = { post: { id: 'post-1', view: PostView } };
  const { post } = await browser.request(request);
  const data = unwrap(
    browser.readView<Post, SelectionOf<typeof PostView>, typeof PostView>(PostView, post),
  );

  expect(data).toMatchObject({ content: 'Content', title: 'Title' });
  expect(fetchById).not.toHaveBeenCalled();
});

test.each([true, false])(
  'hydrates selected optional query fields omitted by JSON without refetching (configuredFields=%s)',
  async (configuredFields) => {
    type Page = { __typename: 'Page'; id: string; title: string; tz?: string };

    const PageView = view<Page>()({ id: true, title: true, tz: true });
    const roots = { page: clientRoot<Page, 'Page'>('Page') };
    const types = [
      {
        fields: configuredFields ? ({ title: 'scalar', tz: 'scalar' } as const) : undefined,
        type: 'Page',
      },
    ] as const;
    const record = jsonRoundTrip({
      __typename: 'Page',
      id: 'page-1',
      title: 'Page',
      tz: undefined,
    });
    expect(record).not.toHaveProperty('tz');

    const server = createClient({
      roots,
      transport: { fetchById: vi.fn(), fetchQuery: vi.fn().mockResolvedValue(record) },
      types,
    });
    const request = { page: { view: PageView } };
    await server.request(request);

    const fetchById = vi.fn();
    const fetchQuery = vi.fn().mockResolvedValue(record);
    const browser = createClient({
      roots,
      transport: { fetchById, fetchQuery },
      types,
    });
    browser.hydrate(jsonRoundTrip(server.dehydrate()));

    const { page } = await browser.request(request);
    expect(fetchQuery).not.toHaveBeenCalled();
    expect(fetchById).not.toHaveBeenCalled();
    const { data } = await browser.readView<Page, SelectionOf<typeof PageView>, typeof PageView>(
      PageView,
      page,
    );
    expect(data).toMatchObject({ id: 'page-1', title: 'Page' });
    expect(data.tz).toBeUndefined();
  },
);

test('hydrates root queries, nullable queries, and paginated root lists', async () => {
  type User = { __typename: 'User'; id: string; name: string };

  const UserView = view<User>()({ id: true, name: true });
  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    items: { cursor: true, node: PostView },
    pagination: { hasNext: true, nextCursor: true },
  } as const;
  const roots = {
    posts: clientRoot('Post'),
    session: clientRoot<User | null, 'User'>('User'),
    viewer: clientRoot<User, 'User'>('User'),
  };
  const server = createClient({
    roots,
    transport: {
      fetchById: vi.fn(),
      fetchList: vi.fn().mockResolvedValue({
        items: [{ cursor: 'cursor-1', node: { __typename: 'Post', id: 'post-1', title: 'One' } }],
        pagination: { hasNext: false, hasPrevious: false },
      }),
      fetchQuery: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ __typename: 'User', id: 'user-1', name: 'Kiwi' }),
    },
    types: [...types, { fields: { name: 'scalar' }, type: 'User' }],
  });
  const request = {
    posts: { args: { first: 1 }, list: PostConnectionView },
    session: { view: UserView },
    viewer: { view: UserView },
  };

  await server.request(request);

  const fetchList = vi.fn();
  const fetchQuery = vi.fn();
  const browser = createClient({
    roots,
    transport: { fetchById: vi.fn(), fetchList, fetchQuery },
    types: [...types, { fields: { name: 'scalar' }, type: 'User' }],
  });
  browser.hydrate(jsonRoundTrip(server.dehydrate()));

  const result = (await browser.request(request)) as {
    posts: {
      items: ReadonlyArray<{ node: { id: string } }>;
      pagination?: { hasNext: boolean };
    };
    session: null;
    viewer: { id: string };
  };

  expect(result.posts.items.map(({ node }) => node.id)).toEqual(['post-1']);
  expect(result.posts.pagination?.hasNext).toBe(false);
  expect(result.session).toBeNull();
  expect(result.viewer.id).toBe('user-1');
  expect(fetchList).not.toHaveBeenCalled();
  expect(fetchQuery).not.toHaveBeenCalled();
});

test('preserves existing browser fields by default and supports authoritative replacement', () => {
  const PostView = view<Post>()({ content: true, id: true, title: true });
  const server = createHydrationClient();
  server.write(
    'Post',
    { __typename: 'Post', content: 'Server content', id: 'post-1', title: 'Server title' },
    new Set(['content', 'id', 'title']),
  );
  const state = server.dehydrate();

  const browser = createHydrationClient();
  browser.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Browser title' },
    new Set(['id', 'title']),
  );
  browser.hydrate(state);

  const ref = browser.ref('Post', 'post-1', PostView);
  expect(unwrap(browser.readView(PostView, ref))).toMatchObject({
    content: 'Server content',
    title: 'Browser title',
  });

  browser.hydrate(state, { merge: 'replace' });
  expect(unwrap(browser.readView(PostView, ref))).toMatchObject({
    content: 'Server content',
    title: 'Server title',
  });
});

test('lets a snapshot replace data restored from disk but keeps data written since', () => {
  const postId = toEntityId('Post', 'post-1');
  const otherId = toEntityId('Post', 'post-2');
  const listKey = getListKey(postId, 'comments');
  const server = createHydrationClient();
  server.write(
    'Post',
    {
      __typename: 'Post',
      comments: [{ __typename: 'Comment', id: 'server' }],
      content: 'Server content',
      id: 'post-1',
      title: 'Server title',
    },
    new Set(['comments.id', 'content', 'id', 'title']),
  );
  server.write(
    'Post',
    { __typename: 'Post', id: 'post-2', title: 'Server other' },
    new Set(['id', 'title']),
  );
  const snapshot = hydrationState({
    ...(decodeHydrationValue(server.dehydrate().data) as object),
    rootRequests: [['post', postId]],
  });

  const browser = createHydrationClient();
  // Fetched in this session before the disk read finished.
  browser.write(
    'Post',
    { __typename: 'Post', id: 'post-2', title: 'Fetched other' },
    new Set(['id', 'title']),
  );
  browser.restorePersistenceData({
    rootLists: [],
    rootRequests: [['post', otherId]],
    store: {
      coverage: [
        [postId, ['comments.id', 'content', 'id', 'title']],
        [otherId, ['id', 'title']],
      ],
      lists: [[listKey, { ids: [toEntityId('Comment', 'saved')] } as never]],
      records: [
        [
          postId,
          {
            __typename: 'Post',
            comments: [createNodeRef(toEntityId('Comment', 'saved'))],
            content: 'Saved content',
            id: 'post-1',
            title: 'Saved title',
          },
        ],
        [otherId, { __typename: 'Post', id: 'post-2', title: 'Saved other' }],
      ],
    },
  });
  // Written in this session after the disk read.
  browser.write(
    'Post',
    { __typename: 'Post', content: 'Edited', id: 'post-1' },
    new Set(['content']),
  );

  browser.hydrate(snapshot);
  expect(browser.store.read(postId)).toMatchObject({ content: 'Edited', title: 'Server title' });
  expect(browser.store.read(otherId)).toMatchObject({ title: 'Fetched other' });
  expect(browser.store.getListState(listKey)?.ids).toEqual([toEntityId('Comment', 'server')]);
  const { rootRequests } = decodeHydrationValue(browser.dehydrate().data) as {
    rootRequests: Array<[string, string]>;
  };
  expect(rootRequests).toEqual([['post', postId]]);
});

test.each([
  { diskRevision: 1, order: 'disk first' },
  { diskRevision: 1, order: 'page first' },
  { diskRevision: 1, order: 'edited after restore' },
  { diskRevision: 3, order: 'disk first' },
  { diskRevision: 3, order: 'page first' },
])(
  'merges partial embedded fields without reviving old keys in whole JSON values ($order, disk revision $diskRevision)',
  ({ diskRevision, order }) => {
    const localized = argumentFieldKey('metadata', 'locale:en');
    const snapshot = (revision: number, stats: AnyRecord) => {
      const source = createMetadataClient();
      const value = { [revision]: true };
      source.write(
        'Post',
        withOptimisticSnapshot(
          { id: '1', [localized]: value, metadata: value, stats },
          { revision },
        ),
        new Set(['id', 'metadata', localized, ...Object.keys(stats).map((key) => 'stats.' + key)]),
      );
      return source.dehydrate();
    };
    const disk = snapshot(diskRevision, { likes: 1 });
    const page = snapshot(2, { comments: 2 });
    const browser = createMetadataClient();
    const restore = () =>
      browser.restorePersistenceData(decodeClientHydrationState(disk.data, undefined, true));
    if (order === 'page first') {
      browser.hydrate(page);
      restore();
    } else {
      restore();
      if (order === 'edited after restore') {
        browser.write(
          'Post',
          withOptimisticSnapshot({ id: '1', metadata: { 4: true } }, { revision: 4 }),
          new Set(['id', 'metadata']),
        );
      }
      browser.hydrate(page);
    }
    const record = browser.store.read('Post:1')!;
    const latest = Math.max(2, diskRevision);
    const main = order === 'edited after restore' ? 4 : latest;
    expect(record.metadata).toEqual({ [main]: true });
    expect(record[localized]).toEqual({ [latest]: true });
    expect(readOptimisticField(record, 'metadata')?.revision).toBe(main);
    expect(readOptimisticField(record, localized)?.revision).toBe(latest);
    expect(record.stats).toEqual({ comments: 2, likes: 1 });
  },
);

const statsSnapshot = (...writes: Array<[number, AnyRecord, ...Array<string>]>) => {
  const source = createMetadataClient();
  for (const [revision, stats, ...paths] of writes) {
    source.write(
      'Post',
      withOptimisticSnapshot({ id: '1', stats }, { revision }),
      new Set(['id', ...paths]),
    );
  }
  return source.dehydrate();
};

const mergeStats = (order: string, disk: FateDehydratedState, page: FateDehydratedState) => {
  const browser = createMetadataClient();
  const restore = () =>
    browser.restorePersistenceData(decodeClientHydrationState(disk.data, undefined, true));
  if (order === 'page first') {
    browser.hydrate(page);
    restore();
  } else {
    restore();
    browser.hydrate(page);
  }
  return browser.store.read('Post:1')!;
};

test.each(['disk first', 'page first'])(
  'keeps a nested JSON value whole alongside a restored sibling (%s)',
  (order) => {
    const disk = statsSnapshot([
      1,
      { json: { old: true }, sibling: 1 },
      'stats.json',
      'stats.sibling',
    ]);
    const page = statsSnapshot([2, { json: { fresh: true } }, 'stats.json']);
    const record = mergeStats(order, disk, page);
    expect(record.stats).toEqual({ json: { fresh: true }, sibling: 1 });
    expect(readOptimisticField(record, 'stats.json')?.revision).toBe(2);
    expect(readOptimisticField(record, 'stats.sibling')?.revision).toBe(1);
  },
);

test.each([
  { diskRevision: 1, order: 'disk first' },
  { diskRevision: 1, order: 'page first' },
  { diskRevision: 3, order: 'disk first' },
  { diskRevision: 3, order: 'page first' },
])(
  'reconciles a whole object with a versioned partial update ($order, disk revision $diskRevision)',
  ({ diskRevision, order }) => {
    const disk = statsSnapshot([diskRevision, { old: true }, 'stats']);
    const page = statsSnapshot([2, { fresh: true }, 'stats.fresh']);
    const record = mergeStats(order, disk, page);
    expect(record.stats).toEqual(diskRevision === 1 ? { fresh: true, old: true } : { old: true });
    expect(readOptimisticField(record, 'stats.fresh')?.revision).toBe(Math.max(2, diskRevision));
    expect(readOptimisticField(record, 'stats.old')?.revision).toBe(diskRevision);
  },
);

test.each(['disk first', 'page first'])(
  'keeps only newer children when replacing a versioned parent (%s)',
  (order) => {
    const disk = statsSnapshot([4, { disk: true }, 'stats']);
    const page = statsSnapshot([1, { old: true }, 'stats'], [5, { fresh: true }, 'stats.fresh']);
    const record = mergeStats(order, disk, page);
    expect(record.stats).toEqual({ disk: true, fresh: true });
    expect(readOptimisticField(record, 'stats.fresh')?.revision).toBe(5);
    expect(readOptimisticField(record, 'stats.disk')?.revision).toBe(4);
  },
);

test.each(['disk first', 'page first'])(
  'respects a newer intermediate parent in a multi-revision snapshot (%s)',
  (order) => {
    const disk = statsSnapshot(
      [1, { json: { x: 'old' }, sibling: true }, 'stats'],
      [4, { json: { x: 'disk' } }, 'stats.json'],
    );
    const page = statsSnapshot(
      [0, { lost: true }, 'stats'],
      [2, { json: { x: 'page' } }, 'stats.json.x'],
    );
    const record = mergeStats(order, disk, page);
    expect(record.stats).toEqual({ json: { x: 'disk' }, sibling: true });
    expect(readOptimisticField(record, 'stats.json.x')?.revision).toBe(4);
  },
);

test('lets a snapshot win inside a restored nested field and keeps paths only disk has', () => {
  const postId = toEntityId('Post', 'post-1');
  const server = createMetadataClient();
  server.write(
    'Post',
    { __typename: 'Post', id: 'post-1', metadata: { author: 'Server' } },
    new Set(['id', 'metadata.author']),
  );

  const browser = createMetadataClient();
  browser.restorePersistenceData({
    rootLists: [],
    rootRequests: [],
    store: {
      coverage: [[postId, ['id', 'metadata.author', 'metadata.published']]],
      lists: [],
      records: [
        [
          postId,
          { __typename: 'Post', id: 'post-1', metadata: { author: 'Saved', published: true } },
        ],
      ],
      stale: [[postId, ['metadata.author', 'metadata.published']]],
    },
  });
  browser.hydrate(server.dehydrate());

  expect(browser.store.read(postId)?.metadata).toEqual({ author: 'Server', published: true });
  expect(browser.store.missingForSelection(postId, new Set(['metadata.published']))).toEqual(
    new Set(),
  );
  expect(browser.store.hasStalePath(postId, 'metadata.author')).toBe(false);
  expect(browser.store.hasStalePath(postId, 'metadata.published')).toBe(true);
});

test('keeps fields invalidated after disk restore stale until a fresh read', async () => {
  const postId = toEntityId('Post', 'post-1');
  const fetchById = vi
    .fn()
    .mockResolvedValue([{ __typename: 'Post', id: 'post-1', title: 'Fresh' }]);
  const roots = { post: clientRoot('Post') };
  const browser = createClient({ roots, transport: { fetchById }, types });
  const server = createClient({ roots, transport: { fetchById: vi.fn() }, types });
  const paths = ['content', 'id', 'title'];
  server.write(
    'Post',
    { content: 'Server content', id: 'post-1', title: 'Server' },
    new Set(paths),
  );
  browser.restorePersistenceData({
    ...emptyHydrationState(),
    store: {
      coverage: [[postId, paths]],
      lists: [],
      records: [
        [postId, { __typename: 'Post', content: 'Saved content', id: 'post-1', title: 'Saved' }],
      ],
    },
  });
  browser.store.invalidateRecord(postId, (path) => path === 'title');
  browser.hydrate(server.dehydrate());

  expect(browser.store.read(postId)?.content).toBe('Server content');
  expect(browser.store.hasStalePath(postId, 'title')).toBe(true);
  const PostView = view<Post>()({ title: true });
  await browser.request({ post: { id: 'post-1', view: PostView } });
  expect(fetchById).toHaveBeenCalledOnce();
  expect(browser.store.read(postId)?.title).toBe('Fresh');
});

test('clears staleness of restored fields a snapshot replaces', () => {
  const postId = toEntityId('Post', 'post-1');
  const server = createHydrationClient();
  server.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Server' },
    new Set(['id', 'title']),
  );

  const browser = createHydrationClient();
  browser.restorePersistenceData({
    rootLists: [],
    rootRequests: [],
    store: {
      coverage: [[postId, ['id', 'title']]],
      lists: [],
      records: [[postId, { __typename: 'Post', id: 'post-1', title: 'Saved' }]],
      stale: [[postId, ['title']]],
    },
  });
  expect(browser.store.hasStalePath(postId, 'title')).toBe(true);
  browser.hydrate(server.dehydrate());

  expect(browser.store.read(postId)).toMatchObject({ title: 'Server' });
  expect(browser.store.hasStaleRecord(postId)).toBe(false);
});

test.each(['refetch', 'rewrite', 'rollback', 'optimistic'])(
  'tracks which restored fields have confirmed writes after a %s',
  async (action) => {
    const postId = toEntityId('Post', 'post-1');
    const roots = { post: clientRoot('Post') };
    const saved = { __typename: 'Post', id: 'post-1', title: 'Saved' };
    const makeClient = () =>
      createClient({ roots, transport: { fetchById: async () => [saved] }, types });
    const snapshot = (title: string) => {
      const source = makeClient();
      source.write(
        'Post',
        { ...saved, content: title, title },
        new Set(['id', 'title', 'content']),
      );
      return source.dehydrate();
    };
    const browser = makeClient();
    browser.restorePersistenceData(
      decodeClientHydrationState(snapshot('Saved').data, undefined, true),
    );
    const write = (title: string) =>
      browser.write('Post', { ...saved, title }, new Set(['id', 'title']));
    let settle: (() => void) | undefined;
    if (action === 'refetch') {
      await browser.request(
        { post: { id: 'post-1', view: view<Post>()({ title: true }) } },
        { mode: 'network-only' },
      );
    } else if (action === 'rewrite') {
      write('Changed');
      write('Saved');
    } else if (action === 'rollback') {
      expect(() =>
        browser.store.transaction(() => {
          write('Changed');
          throw new Error('rollback');
        }),
      ).toThrow('rollback');
    } else {
      settle = browser.store.optimisticUpdate(() => write('Pending'));
    }
    browser.hydrate(snapshot('Server'));
    settle?.();

    expect(browser.store.read(postId)).toMatchObject({
      content: 'Server',
      title: action === 'refetch' || action === 'rewrite' ? 'Saved' : 'Server',
    });
  },
);

test('a fresh query can confirm the same restored root ID and scalar value', async () => {
  const roots = { flag: clientValueRoot<boolean>(), viewer: clientRoot<Post, 'Post'>('Post') };
  const makeClient = (id: string, flag: boolean) =>
    createClient({
      roots,
      transport: {
        fetchById: vi.fn(),
        fetchQuery: async (name) => (name === 'flag' ? flag : { __typename: 'Post', id }),
      },
      types,
    });
  const request = { flag: { value: true }, viewer: { view: view<Post>()({ id: true }) } } as const;
  const disk = makeClient('post-1', false);
  const server = makeClient('post-2', true);
  await disk.request(request);
  await server.request(request);
  const browser = makeClient('post-1', false);
  const saved = decodeClientHydrationState(disk.dehydrate().data, undefined, true);
  browser.restorePersistenceData(saved);
  await browser.request(request, { mode: 'network-only' });
  browser.hydrate(server.dehydrate());

  expect(browser.getPersistenceQuery(saved.rootRequests[0][0])).toBe(toEntityId('Post', 'post-1'));
  expect(browser.getPersistenceValue(saved.rootValues![0][0])).toBe(false);
});

test('lets a snapshot replace a restored root value', () => {
  const browser = createHydrationClient();
  browser.restorePersistenceData({ ...emptyHydrationState(), rootValues: [['value', 'Saved']] });
  browser.hydrate(hydrationState({ ...emptyHydrationState(), rootValues: [['value', 'Server']] }));
  expect(browser.getPersistenceValue('value')).toBe('Server');
});

test('keeps lists and root requests set after data was restored from disk', async () => {
  const roots = { viewer: clientRoot<Post, 'Post'>('Post') };
  const ViewerView = view<Post>()({ id: true, title: true });
  const fetched = { __typename: 'Post', id: 'post-2', title: 'Fetched' };
  const makeClient = () =>
    createClient({
      roots,
      transport: { fetchById: vi.fn(), fetchQuery: vi.fn().mockResolvedValue(fetched) },
      types,
    });
  const request = { viewer: { view: ViewerView } };
  const server = makeClient();
  await server.request(request);
  const { rootRequests } = decodeHydrationValue(server.dehydrate().data) as {
    rootRequests: Array<[string, string]>;
  };
  const [[viewerKey]] = rootRequests;
  const listKey = getListKey(toEntityId('Post', 'post-2'), 'comments');
  const snapshot = hydrationState(
    {
      ...emptyHydrationState(),
      rootRequests: [[viewerKey, toEntityId('Post', 'post-3')]],
      store: {
        coverage: [[toEntityId('Post', 'post-3'), ['id', 'title']]],
        lists: [[listKey, { ids: [toEntityId('Comment', 'server')] }]],
        records: [
          [toEntityId('Post', 'post-3'), { __typename: 'Post', id: 'post-3', title: 'Server' }],
        ],
      },
    },
    server.dehydrate().scope,
  );

  const browser = makeClient();
  browser.restorePersistenceData({
    rootLists: [],
    rootRequests: [[viewerKey, toEntityId('Post', 'post-1')]],
    store: {
      coverage: [[toEntityId('Post', 'post-1'), ['id', 'title']]],
      lists: [[listKey, { ids: [toEntityId('Comment', 'saved')] } as never]],
      records: [
        [toEntityId('Post', 'post-1'), { __typename: 'Post', id: 'post-1', title: 'Saved' }],
      ],
    },
  });
  // Fetched in this session after the disk read.
  await browser.request(request, { mode: 'network-only' });
  browser.store.setList(listKey, { ids: [toEntityId('Comment', 'fetched')] } as never);

  browser.hydrate(snapshot);
  expect(browser.getPersistenceQuery(viewerKey)).toBe(toEntityId('Post', 'post-2'));
  expect(browser.store.getListState(listKey)?.ids).toEqual([toEntityId('Comment', 'fetched')]);
});

test('preserves nested browser scalar fields while merging hydrated fields', () => {
  const server = createMetadataClient();
  server.write(
    'Post',
    {
      __typename: 'Post',
      id: 'post-1',
      metadata: { author: 'Server', published: true, updatedAt: new Date('2026-06-01T00:00:00Z') },
    },
    new Set(['id', 'metadata.author', 'metadata.published']),
  );

  const browser = createMetadataClient();
  const browserDate = new Date('2026-06-02T00:00:00Z');
  browser.write(
    'Post',
    { __typename: 'Post', id: 'post-1', metadata: { author: 'Browser', updatedAt: browserDate } },
    new Set(['id', 'metadata.author']),
  );
  browser.hydrate(server.dehydrate());

  expect(browser.store.read(toEntityId('Post', 'post-1'))?.metadata).toEqual({
    author: 'Browser',
    published: true,
    updatedAt: browserDate,
  });
});

test('preserves prototype-named fields without changing merged record prototypes', () => {
  const server = createMetadataClient();
  const browser = createMetadataClient();
  const metadata: AnyRecord = { server: true };
  Object.defineProperty(metadata, '__proto__', { enumerable: true, value: 'browser' });

  server.write(
    'Post',
    { __typename: 'Post', id: 'post-1', metadata: { hydrated: true } },
    new Set(['id', 'metadata.hydrated']),
  );
  browser.write(
    'Post',
    { __typename: 'Post', id: 'post-1', metadata },
    new Set(['id', 'metadata.server']),
  );
  browser.hydrate(server.dehydrate());

  const merged = browser.store.read(toEntityId('Post', 'post-1'))?.metadata as AnyRecord;
  expect(merged).toMatchObject({ hydrated: true, server: true });
  expect(merged.__proto__).toBe('browser');
  expect(Object.getPrototypeOf(merged)).toBeNull();
});

test('rebuilds relation and list indexes while hydrating', () => {
  const server = createClient({
    roots: {},
    transport: { fetchById: vi.fn() },
    types,
  });
  server.write(
    'Post',
    {
      __typename: 'Post',
      comments: [{ __typename: 'Comment', id: 'comment-1' }],
      id: 'post-1',
    },
    new Set(['comments.id', 'id']),
  );

  const browser = createClient({
    roots: {},
    transport: { fetchById: vi.fn() },
    types,
  });
  browser.hydrate(server.dehydrate());
  browser.deleteRecord('Comment', 'comment-1');

  const postId = toEntityId('Post', 'post-1');
  expect(browser.store.getListState(getListKey(postId, 'comments'))?.ids).toEqual([]);
  expect(browser.store.read(postId)?.comments).toEqual([]);
});

test('hydrates list windows and root-list registrations used by mutation insertion', async () => {
  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = {
    items: { cursor: true, node: PostView },
    pagination: { hasNext: true, hasPrevious: true, nextCursor: true, previousCursor: true },
  } as const;
  const roots = { posts: clientRoot('Post') };
  const server = createClient({
    roots,
    transport: {
      fetchById: vi.fn(),
      fetchList: vi.fn().mockResolvedValue({
        items: [{ cursor: 'cursor-1', node: { __typename: 'Post', id: 'post-1', title: 'One' } }],
        pagination: {
          hasNext: true,
          hasPrevious: true,
          nextCursor: 'cursor-next',
          previousCursor: 'cursor-previous',
        },
      }),
    },
    types,
  });

  await server.request({ posts: { args: { first: 1 }, list: PostConnectionView } });
  const [[listKey]] = server.store.dehydrate().lists;
  server.store.setList(listKey, {
    backwardPageLimit: 1,
    cursors: ['cursor-1'],
    forwardPageLimit: 1,
    ids: [toEntityId('Post', 'post-1')],
    liveAfterIds: [toEntityId('Post', 'post-live-after')],
    liveBeforeIds: [toEntityId('Post', 'post-live-before')],
    pagination: {
      hasNext: true,
      hasPrevious: true,
      nextCursor: 'cursor-next',
      previousCursor: 'cursor-previous',
    },
    pendingAfterIds: [toEntityId('Post', 'post-pending-after')],
    pendingBeforeIds: [toEntityId('Post', 'post-pending-before')],
  });

  const browser = createClient({ roots, transport: { fetchById: vi.fn() }, types });
  browser.hydrate(jsonRoundTrip(server.dehydrate()));

  expect(browser.store.getListState(listKey)).toEqual(server.store.getListState(listKey));

  browser.write(
    'Post',
    { __typename: 'Post', id: 'post-2', title: 'Two' },
    new Set(['id', 'title']),
    undefined,
    'after',
  );
  expect(browser.store.getListState(listKey)?.pendingAfterIds).toContain(
    toEntityId('Post', 'post-2'),
  );
});

test('replaying replacement hydration is idempotent and only notifies durable changes', () => {
  const server = createHydrationClient();
  const browser = createHydrationClient();
  const postId = toEntityId('Post', 'post-1');
  const listKey = getListKey(postId, 'comments');
  const recordSubscriber = vi.fn();
  const listSubscriber = vi.fn();
  browser.store.subscribe(postId, recordSubscriber);
  browser.store.subscribeList(listKey, listSubscriber);

  server.write(
    'Post',
    { __typename: 'Post', comments: [], id: 'post-1', title: 'One' },
    new Set(['comments.id', 'id', 'title']),
  );
  const first = jsonRoundTrip(server.dehydrate());
  browser.hydrate(first, { merge: 'replace' });
  browser.hydrate(first, { merge: 'replace' });

  expect(recordSubscriber).toHaveBeenCalledTimes(1);
  expect(listSubscriber).toHaveBeenCalledTimes(1);

  server.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Two' },
    new Set(['id', 'title']),
  );
  browser.hydrate(jsonRoundTrip(server.dehydrate()), { merge: 'replace' });

  expect(recordSubscriber).toHaveBeenCalledTimes(2);
  expect(listSubscriber).toHaveBeenCalledTimes(1);
});

test('replacement hydration removes durable browser state missing from the snapshot', () => {
  const browser = createClient({ roots: {}, transport: { fetchById: vi.fn() }, types });
  const postId = toEntityId('Post', 'post-1');
  const listKey = getListKey(postId, 'comments');
  browser.write(
    'Post',
    { __typename: 'Post', comments: [], id: 'post-1', title: 'One' },
    new Set(['comments.id', 'id', 'title']),
  );

  browser.hydrate(hydrationState(emptyHydrationState()), { merge: 'replace' });

  expect(browser.store.read(postId)).toBeUndefined();
  expect(browser.store.getListState(listKey)).toBeUndefined();
  expect(browser.store.missingForSelection(postId, new Set(['title']))).toEqual(new Set(['title']));
});

test('preserves existing browser list windows and notifies when coverage expands', () => {
  const server = createClient({ roots: {}, transport: { fetchById: vi.fn() }, types });
  const browser = createClient({ roots: {}, transport: { fetchById: vi.fn() }, types });
  const postId = toEntityId('Post', 'post-1');
  const listKey = getListKey(postId, 'comments');
  const recordSubscriber = vi.fn();

  server.write(
    'Post',
    { __typename: 'Post', content: 'Same', id: 'post-1' },
    new Set(['content', 'id']),
  );
  server.store.setList(listKey, { ids: [toEntityId('Comment', 'server')] });

  browser.write('Post', { __typename: 'Post', content: 'Same', id: 'post-1' }, new Set(['id']));
  browser.store.setList(listKey, { ids: [toEntityId('Comment', 'browser')] });
  browser.store.subscribe(postId, recordSubscriber);

  browser.hydrate(server.dehydrate());

  expect(browser.store.getListState(listKey)?.ids).toEqual([toEntityId('Comment', 'browser')]);
  expect(browser.store.missingForSelection(postId, new Set(['content']))).toEqual(new Set());
  expect(recordSubscriber).toHaveBeenCalledTimes(1);
});

test('preserves browser root query results by default and replaces them explicitly', async () => {
  type User = { __typename: 'User'; id: string; name: string };

  const UserView = view<User>()({ id: true, name: true });
  const roots = { viewer: clientRoot<User, 'User'>('User') };
  const types = [{ fields: { name: 'scalar' }, type: 'User' }] as const;
  const request = { viewer: { view: UserView } };
  const server = createClient({
    roots,
    transport: {
      fetchById: vi.fn(),
      fetchQuery: vi.fn().mockResolvedValue({ __typename: 'User', id: 'server', name: 'Server' }),
    },
    types,
  });
  const browser = createClient({
    roots,
    transport: {
      fetchById: vi.fn(),
      fetchQuery: vi.fn().mockResolvedValue({ __typename: 'User', id: 'browser', name: 'Browser' }),
    },
    types,
  });
  await server.request(request);
  await browser.request(request);

  browser.hydrate(server.dehydrate());
  expect(((await browser.request(request)) as { viewer: { id: string } }).viewer.id).toBe(
    'browser',
  );

  browser.hydrate(server.dehydrate(), { merge: 'replace' });
  expect(((await browser.request(request)) as { viewer: { id: string } }).viewer.id).toBe('server');
});

test('notifies subscribers after replacement root queries are fully hydrated', async () => {
  type User = { __typename: 'User'; id: string; name: string };

  const UserView = view<User>()({ id: true, name: true });
  const roots = { viewer: clientRoot<User, 'User'>('User') };
  const types = [{ fields: { name: 'scalar' }, type: 'User' }] as const;
  const request = { viewer: { view: UserView } };
  const server = createClient({
    roots,
    transport: {
      fetchById: vi.fn(),
      fetchQuery: vi.fn().mockResolvedValue({ __typename: 'User', id: 'server', name: 'Server' }),
    },
    types,
  });
  const browser = createClient({
    roots,
    transport: {
      fetchById: vi.fn(),
      fetchQuery: vi.fn().mockResolvedValue({ __typename: 'User', id: 'browser', name: 'Browser' }),
    },
    types,
  });
  await server.request(request);
  await browser.request(request);

  const subscriber = vi.fn(() => {
    expect((browser.getRequestResult(request).viewer as { id: string }).id).toBe('server');
  });
  browser.store.subscribe(toEntityId('User', 'browser'), subscriber);
  browser.hydrate(server.dehydrate(), { merge: 'replace' });

  expect(subscriber).toHaveBeenCalledTimes(1);
});

test('notifies list subscribers after replacement root-list registrations are fully hydrated', async () => {
  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = { items: { node: PostView } } as const;
  const roots = { posts: clientRoot('Post') };
  const server = createClient({
    roots,
    transport: {
      fetchById: vi.fn(),
      fetchList: vi.fn().mockResolvedValue({
        items: [{ node: { __typename: 'Post', id: 'post-1', title: 'One' } }],
        pagination: { hasNext: false, hasPrevious: false },
      }),
    },
    types,
  });
  await server.request({ posts: { list: PostConnectionView } });
  const [[listKey]] = server.store.dehydrate().lists;

  const browser = createClient({ roots, transport: { fetchById: vi.fn() }, types });
  let inserted = false;
  browser.store.subscribeList(listKey, () => {
    if (inserted) {
      return;
    }
    inserted = true;
    browser.write(
      'Post',
      { __typename: 'Post', id: 'post-2', title: 'Two' },
      new Set(['id', 'title']),
      undefined,
      'after',
    );
  });

  browser.hydrate(server.dehydrate(), { merge: 'replace' });

  expect(browser.store.getListState(listKey)?.ids).toContain(toEntityId('Post', 'post-2'));
});

test('round-trips supported scalar values and internal references', () => {
  const value: AnyRecord = {
    bigint: BigInt(10),
    date: new Date('2026-06-02T12:00:00.000Z'),
    infinity: Infinity,
    nan: Number.NaN,
    negativeInfinity: -Infinity,
    negativeZero: -0,
    ref: createNodeRef('Post:post-1'),
    undefined,
  };
  Object.defineProperty(value, '__proto__', {
    enumerable: true,
    value: 'prototype-key',
  });

  const decoded = decodeHydrationValue(jsonRoundTrip(encodeHydrationValue(value))) as AnyRecord;

  expect(decoded.bigint).toBe(BigInt(10));
  expect(decoded.date).toEqual(value.date);
  expect(decoded.infinity).toBe(Infinity);
  expect(decoded.nan).toBeNaN();
  expect(decoded.negativeInfinity).toBe(-Infinity);
  expect(Object.is(decoded.negativeZero, -0)).toBe(true);
  expect(getNodeRefId(decoded.ref as ReturnType<typeof createNodeRef>)).toBe('Post:post-1');
  expect('undefined' in decoded).toBe(true);
  expect(decoded.undefined).toBeUndefined();
  expect(decoded.__proto__).toBe('prototype-key');
  expect(Object.getPrototypeOf(decoded)).toBeNull();
});

test('derives stable direct-client scopes without locale-sensitive ordering', () => {
  const first = createClient({
    roots: { '\u00e4': clientRoot('\u00e4'), z: clientRoot('z') },
    transport: { fetchById: vi.fn() },
    types: [{ fields: { '\u00e4': 'scalar', z: 'scalar' }, type: '\u00e4' }, { type: 'z' }],
  });
  const second = createClient({
    roots: { '\u00e4': clientRoot('\u00e4'), z: clientRoot('z') },
    transport: { fetchById: vi.fn() },
    types: [{ type: 'z' }, { fields: { '\u00e4': 'scalar', z: 'scalar' }, type: '\u00e4' }],
  });

  expect(first.dehydrate().scope).toBe(second.dehydrate().scope);
  expect(JSON.parse(first.dehydrate().scope)).toEqual({
    roots: [
      ['z', 'z'],
      ['\u00e4', '\u00e4'],
    ],
    types: [
      { fields: [], type: 'z' },
      {
        fields: [
          ['z', 'scalar'],
          ['\u00e4', 'scalar'],
        ],
        type: '\u00e4',
      },
    ],
  });
});

test('rejects unsafe hydration values, unknown versions, and optimistic state', () => {
  expect(() => encodeHydrationValue({ map: new Map() })).toThrow(/unsupported 'Map'/);
  expect(() => encodeHydrationValue({ set: new Set() })).toThrow(/unsupported 'Set'/);
  expect(() => encodeHydrationValue({ invalid: new Date('invalid') })).toThrow(/invalid Date/);
  expect(() => encodeHydrationValue({ invalid: { [Symbol.toStringTag]: 'Date' } })).toThrow(
    /symbol-keyed property/,
  );
  expect(() => encodeHydrationValue({ value: Symbol('symbol') })).toThrow(/unsupported 'symbol'/);
  expect(() => encodeHydrationValue({ value: () => undefined })).toThrow(/unsupported 'function'/);
  expect(() => encodeHydrationValue(Array(1))).toThrow(/Sparse arrays/);

  const circular: AnyRecord = {};
  circular.circular = circular;
  expect(() => encodeHydrationValue(circular)).toThrow(/Circular references/);

  let tooDeep: AnyRecord = {};
  const deepRoot = tooDeep;
  for (let index = 0; index < 65; index += 1) {
    const next: AnyRecord = {};
    tooDeep.next = next;
    tooDeep = next;
  }
  expect(() => encodeHydrationValue(deepRoot)).toThrow(/Maximum depth/);

  const client = createClient({
    roots: {},
    transport: { fetchById: vi.fn() },
    types,
  });
  expect(() => client.hydrate({ data: ['null'], version: 2 } as never)).toThrow(
    /Unsupported hydration state version/,
  );
  expect(() =>
    client.hydrate({ data: ['null'], scope: client.dehydrate().scope, version: 1 }, {
      merge: 'invalid',
    } as never),
  ).toThrow(/Unsupported hydration merge mode/);

  const settle = client.store.optimisticUpdate(() => {});
  expect(() => client.dehydrate()).toThrow(/optimistic updates are active/);
  expect(() => client.hydrate(hydrationState(emptyHydrationState()))).not.toThrow();
  settle();

  expect(() => decodeHydrationValue(['null', 'unexpected'])).toThrow(/Invalid hydration payload/);
  expect(() => decodeHydrationValue(['unknown'])).toThrow(/Invalid hydration payload/);
  expect(() => decodeHydrationValue(['bigint', '01'])).toThrow(/Invalid hydration payload/);
  expect(() => decodeHydrationValue(['number', Number.NaN])).toThrow(/Invalid hydration payload/);
  expect(() => decodeHydrationValue(['array', Array(1)] as never)).toThrow(
    /Invalid hydration payload/,
  );
  expect(() =>
    decodeHydrationValue([
      'object',
      [
        ['duplicate', ['null']],
        ['duplicate', ['null']],
      ],
    ]),
  ).toThrow(/Invalid hydration payload/);
});

test('rejects mismatched scopes, pending requests, and snapshots over configured limits', async () => {
  const deferred =
    Promise.withResolvers<Array<{ __typename: string; id: string; title: string }>>();
  const pending = createClient({
    hydrationScope: 'posts-v1',
    roots: {},
    transport: { fetchById: vi.fn(() => deferred.promise) },
    types,
  });
  const snapshot = createClient({
    hydrationScope: 'posts-v1',
    roots: {},
    transport: { fetchById: vi.fn() },
    types,
  }).dehydrate();
  const pendingView = view<Post>()({ id: true, title: true });
  const read = pending.readView(pendingView, pending.ref('Post', 'post-1', pendingView));
  const hydrateDuringNormalization = deferred.promise.then(() => {
    expect(() => pending.hydrate(snapshot, { merge: 'replace' })).toThrow(/requests are pending/);
    expect(() => pending.hydrate(snapshot)).not.toThrow();
  });

  expect(() => pending.dehydrate()).toThrow(/requests are pending/);
  expect(() => pending.hydrate(snapshot, { merge: 'replace' })).toThrow(/requests are pending/);
  expect(() => pending.hydrate(snapshot)).not.toThrow();
  deferred.resolve([{ __typename: 'Post', id: 'post-1', title: 'Resolved' }]);
  await Promise.all([read, hydrateDuringNormalization]);

  const otherScope = createClient({
    hydrationScope: 'posts-v2',
    roots: {},
    transport: { fetchById: vi.fn() },
    types,
  });
  expectTypeOf(snapshot).toEqualTypeOf<FateDehydratedState<'posts-v1'>>();
  const hydrateWrongScope = () => {
    // @ts-expect-error Snapshots with different literal scopes are rejected statically.
    otherScope.hydrate(snapshot);
  };
  expectTypeOf(hydrateWrongScope).toBeFunction();
  expect(() => otherScope.hydrate(snapshot as never)).toThrow(/scope does not match/);

  const limited = createClient({
    hydrationLimits: { maxCollectionLength: 2, maxNodes: 10, maxStringLength: 20 },
    roots: {},
    transport: { fetchById: vi.fn() },
    types,
  });
  const limitedScope = createClient({
    roots: {},
    transport: { fetchById: vi.fn() },
    types,
  }).dehydrate().scope;
  expect(() => limited.hydrate(hydrationState(emptyHydrationState(), limitedScope))).toThrow(
    /Invalid hydration payload/,
  );
  expect(() => encodeHydrationValue(['one', 'two'], { maxCollectionLength: 1 })).toThrow(
    /Maximum collection length/,
  );
  expect(() => encodeHydrationValue('long', { maxStringLength: 3 })).toThrow(
    /Maximum string length/,
  );
  expect(() => encodeHydrationValue(['one'], { maxNodes: 1 })).toThrow(/Maximum node count/);
  expect(() => decodeHydrationValue(['string', 'long'], { maxStringLength: 3 })).toThrow(
    /Invalid hydration payload/,
  );
  expect(
    encodeHydrationValue(['one'], {
      maxCollectionLength: undefined,
      maxNodes: undefined,
      maxStringLength: undefined,
    }),
  ).toEqual(encodeHydrationValue(['one']));
  expect(() => encodeHydrationValue(null, { maxNodes: 0 })).toThrow(/positive integer/);
  expect(() =>
    createClient({
      hydrationLimits: { maxNodes: 0 },
      roots: {},
      transport: { fetchById: vi.fn() },
      types,
    }),
  ).toThrow(/positive integer/);
  expect(() =>
    createClient({
      hydrationScope: '',
      roots: {},
      transport: { fetchById: vi.fn() },
      types,
    }),
  ).toThrow(/non-empty string/);
});

test('rejects replacing hydration while paginated connection loading is pending', async () => {
  const deferred = Promise.withResolvers<{
    items: Array<never>;
    pagination: { hasNext: boolean; hasPrevious: boolean };
  }>();
  const client = createClient({
    roots: {},
    transport: { fetchById: vi.fn(), fetchList: vi.fn(() => deferred.promise) },
    types,
  });
  const snapshot = client.dehydrate();
  const PostView = view<Post>()({ id: true, title: true });
  const loading = client.loadConnection(
    PostView,
    {
      field: 'posts',
      key: 'posts',
      owner: 'posts',
      procedure: 'posts',
      root: true,
      type: 'Post',
    },
    {},
  );

  expect(() => client.hydrate(snapshot, { merge: 'replace' })).toThrow(/requests are pending/);
  expect(() => client.hydrate(snapshot)).not.toThrow();
  deferred.resolve({ items: [], pagination: { hasNext: false, hasPrevious: false } });
  await loading;
});

test('rejects replacing hydration while root queries, root lists, and mutations are pending', async () => {
  type User = { __typename: 'User'; id: string; name: string };

  const UserView = view<User>()({ id: true, name: true });
  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = { items: { node: PostView } } as const;
  const queryDeferred = Promise.withResolvers<User>();
  const listDeferred = Promise.withResolvers<{
    items: Array<{ cursor: string | undefined; node: unknown }>;
    pagination: { hasNext: boolean; hasPrevious: boolean };
  }>();
  const mutationDeferred = Promise.withResolvers<unknown>();
  const client = createClient({
    roots: {
      posts: clientRoot('Post'),
      viewer: clientRoot<User, 'User'>('User'),
    },
    transport: {
      fetchById: vi.fn(),
      fetchList: vi.fn(() => listDeferred.promise),
      fetchQuery: vi.fn(() => queryDeferred.promise),
      mutate: vi.fn(() => mutationDeferred.promise) as never,
    },
    types: [...types, { fields: { name: 'scalar' }, type: 'User' }],
  });
  const snapshot = client.dehydrate();
  const query = client.request({ viewer: { view: UserView } });
  const list = client.request({ posts: { list: PostConnectionView } });
  const mutation = client.executeMutation('updatePost', {}, new Set());

  expect(() => client.hydrate(snapshot, { merge: 'replace' })).toThrow(/requests are pending/);
  expect(() => client.hydrate(snapshot)).not.toThrow();
  expect(() => client.dehydrate()).toThrow(/requests are pending/);

  queryDeferred.resolve({ __typename: 'User', id: 'user-1', name: 'User' });
  listDeferred.resolve({
    items: [
      {
        cursor: undefined,
        node: { __typename: 'Post', comments: [], content: '', id: 'post-1', title: 'One' },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  });
  mutationDeferred.resolve({});
  await Promise.all([query, list, mutation]);

  expect(() => client.hydrate(snapshot, { merge: 'replace' })).not.toThrow();
});

test('releases pending hydration guards after rejected and synchronous mutation failures', async () => {
  const deferred = Promise.withResolvers<unknown>();
  const rejected = createClient({
    roots: {},
    transport: { fetchById: vi.fn(), mutate: vi.fn(() => deferred.promise) as never },
    types,
  });
  const rejectedSnapshot = rejected.dehydrate();
  const rejection = rejected.executeMutation('updatePost', {}, new Set());

  expect(() => rejected.hydrate(rejectedSnapshot, { merge: 'replace' })).toThrow(
    /requests are pending/,
  );
  deferred.reject(new Error('failure'));
  await expect(rejection).rejects.toThrow('failure');
  expect(() => rejected.hydrate(rejectedSnapshot, { merge: 'replace' })).not.toThrow();

  const synchronous = createClient({
    roots: {},
    transport: {
      fetchById: vi.fn(),
      mutate: vi.fn(() => {
        throw new Error('synchronous failure');
      }) as never,
    },
    types,
  });
  const synchronousSnapshot = synchronous.dehydrate();

  await expect(synchronous.executeMutation('updatePost', {}, new Set())).rejects.toThrow(
    'synchronous failure',
  );
  expect(() => synchronous.hydrate(synchronousSnapshot, { merge: 'replace' })).not.toThrow();
});

test('hydrates missing data while requests are pending and lets in-flight responses win', async () => {
  const PostView = view<Post>()({ id: true, title: true });
  const server = createHydrationClient();
  server.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Snapshot' },
    new Set(['id', 'title']),
  );
  server.write(
    'Post',
    { __typename: 'Post', id: 'post-2', title: 'Only in snapshot' },
    new Set(['id', 'title']),
  );
  const snapshot = jsonRoundTrip(server.dehydrate());

  const deferred = Promise.withResolvers<Array<AnyRecord>>();
  const fetchById = vi.fn(() => deferred.promise);
  const browser = createClient({ roots: {}, transport: { fetchById }, types });
  const pending = browser.readView(PostView, browser.ref('Post', 'post-1', PostView));

  expect(() => browser.hydrate(snapshot)).not.toThrow();
  expect(unwrap(browser.readView(PostView, browser.ref('Post', 'post-2', PostView)))).toMatchObject(
    { title: 'Only in snapshot' },
  );

  deferred.resolve([{ __typename: 'Post', id: 'post-1', title: 'Response' }]);
  await pending;

  expect(unwrap(browser.readView(PostView, browser.ref('Post', 'post-1', PostView)))).toMatchObject(
    { title: 'Response' },
  );
  expect(unwrap(browser.readView(PostView, browser.ref('Post', 'post-2', PostView)))).toMatchObject(
    { title: 'Only in snapshot' },
  );
  expect(fetchById).toHaveBeenCalledTimes(1);
});

test('keeps responses that already landed when hydrating while other requests are pending', async () => {
  const PostView = view<Post>()({ id: true, title: true });
  const server = createHydrationClient();
  server.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Snapshot' },
    new Set(['id', 'title']),
  );
  const snapshot = jsonRoundTrip(server.dehydrate());

  const other = Promise.withResolvers<Array<AnyRecord>>();
  const fetchById = vi
    .fn()
    .mockResolvedValueOnce([{ __typename: 'Post', id: 'post-1', title: 'Response' }])
    .mockReturnValueOnce(other.promise);
  const browser = createClient({ roots: {}, transport: { fetchById }, types });

  await browser.readView(PostView, browser.ref('Post', 'post-1', PostView));
  const pending = browser.readView(PostView, browser.ref('Post', 'post-3', PostView));

  browser.hydrate(snapshot);
  expect(unwrap(browser.readView(PostView, browser.ref('Post', 'post-1', PostView)))).toMatchObject(
    { title: 'Response' },
  );

  other.resolve([{ __typename: 'Post', id: 'post-3', title: 'Other' }]);
  await pending;
  expect(unwrap(browser.readView(PostView, browser.ref('Post', 'post-1', PostView)))).toMatchObject(
    { title: 'Response' },
  );
});

test('lets an in-flight root query override a hydrated root request', async () => {
  type User = { __typename: 'User'; id: string; name: string };

  const UserView = view<User>()({ id: true, name: true });
  const roots = { viewer: clientRoot<User, 'User'>('User') };
  const userTypes = [{ fields: { name: 'scalar' }, type: 'User' }] as const;
  const server = createClient({
    hydrationScope: 'users',
    roots,
    transport: {
      fetchById: vi.fn(),
      fetchQuery: vi.fn().mockResolvedValue({ __typename: 'User', id: 'user-1', name: 'Snapshot' }),
    },
    types: userTypes,
  });
  await server.request({ viewer: { view: UserView } });
  const snapshot = jsonRoundTrip(server.dehydrate());

  const deferred = Promise.withResolvers<User>();
  const browser = createClient({
    hydrationScope: 'users',
    roots,
    transport: { fetchById: vi.fn(), fetchQuery: vi.fn(() => deferred.promise) },
    types: userTypes,
  });
  const request = browser.request({ viewer: { view: UserView } });

  browser.hydrate(snapshot);
  deferred.resolve({ __typename: 'User', id: 'user-2', name: 'Response' });
  const { viewer } = await request;

  expect(
    unwrap(browser.readView<User, SelectionOf<typeof UserView>, typeof UserView>(UserView, viewer)),
  ).toMatchObject({ id: 'user-2', name: 'Response' });
});

for (const outcome of ['commit', 'rollback'] as const) {
  test(`hydrates beneath an active optimistic update until it ${outcome === 'commit' ? 'commits' : 'rolls back'}`, async () => {
    type User = { __typename: 'User'; id: string; name: string; score: number };
    const userId = toEntityId('User', '1');
    const response = Promise.withResolvers<Partial<User>>();
    const mutations = { edit: mutation<User, { id: string }, Partial<User>>('User') };
    const userTypes = [{ fields: { name: 'scalar', score: 'scalar' }, type: 'User' }] as const;
    const browser = createClient<[FateRoots, typeof mutations]>({
      hydrationScope: 'users',
      mutations,
      roots: {},
      transport: { fetchById: vi.fn(), mutate: vi.fn(() => response.promise) as never },
      types: userTypes,
    });
    const server = createClient({
      hydrationScope: 'users',
      roots: {},
      transport: { fetchById: vi.fn() },
      types: userTypes,
    });
    browser.write(
      'User',
      { __typename: 'User', id: '1', name: 'Initial' },
      new Set(['id', 'name']),
    );
    server.write(
      'User',
      { __typename: 'User', id: '1', name: 'Server', score: 5 },
      new Set(['id', 'name', 'score']),
    );

    const edit = browser.mutations.edit({ input: { id: '1' }, optimistic: { name: 'Pending' } });
    const result = outcome === 'rollback' ? edit.catch(() => undefined) : edit;
    expect(browser.store.read(userId)?.name).toBe('Pending');

    const listener = vi.fn();
    browser.store.subscribe(userId, listener);
    browser.hydrate(jsonRoundTrip(server.dehydrate()));

    expect(listener).toHaveBeenCalled();
    expect(browser.store.read(userId)).toMatchObject({ name: 'Pending', score: 5 });
    // The browser's confirmed name is preserved; the snapshot fills the gap.
    expect(browser.store.readConfirmed(userId)?.record).toMatchObject({
      name: 'Initial',
      score: 5,
    });

    if (outcome === 'commit') {
      response.resolve({ id: '1', name: 'Saved' });
    } else {
      response.reject(new Error('failed'));
    }
    await result;

    expect(browser.store.hasOptimisticUpdates).toBe(false);
    expect(browser.store.read(userId)).toMatchObject({
      name: outcome === 'commit' ? 'Saved' : 'Initial',
      score: 5,
    });
  });
}

test('replacement hydration beneath an optimistic update rolls back to the snapshot', () => {
  const postId = toEntityId('Post', 'post-1');
  const browser = createClient({
    hydrationScope: 'posts',
    roots: {},
    transport: { fetchById: vi.fn() },
    types,
  });
  const server = createClient({
    hydrationScope: 'posts',
    roots: {},
    transport: { fetchById: vi.fn() },
    types,
  });
  browser.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Initial' },
    new Set(['id', 'title']),
  );
  server.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Server' },
    new Set(['id', 'title']),
  );

  const settle = browser.store.optimisticUpdate(() =>
    browser.write('Post', { id: 'post-1', title: 'Pending' }, new Set(['id', 'title'])),
  );
  const listener = vi.fn();
  browser.store.subscribe(postId, listener);
  browser.hydrate(server.dehydrate(), { merge: 'replace' });
  expect(browser.store.read(postId)?.title).toBe('Pending');
  // Nothing visible changed, so readers are not woken up.
  expect(listener).not.toHaveBeenCalled();

  settle();
  expect(browser.store.read(postId)?.title).toBe('Server');
  expect(listener).toHaveBeenCalled();
});

const createPostClients = () => {
  const options = {
    hydrationScope: 'posts',
    roots: {},
    transport: { fetchById: vi.fn() },
    types,
  } as const;
  return { browser: createClient(options), server: createClient(options) };
};

test('rolling back an optimistic deletion after hydration restores the record', () => {
  const postId = toEntityId('Post', 'post-1');
  const { browser, server } = createPostClients();
  browser.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Initial' },
    new Set(['id', 'title']),
  );
  server.write(
    'Post',
    { __typename: 'Post', id: 'post-2', title: 'Other' },
    new Set(['id', 'title']),
  );
  browser.store.subscribe(postId, () => {});

  const settle = browser.store.optimisticUpdate(() => browser.deleteRecord('Post', 'post-1'));
  expect(browser.store.isRecordDeleted(postId)).toBe(true);
  browser.hydrate(server.dehydrate());
  expect(browser.store.read(postId)).toBeUndefined();

  settle();
  expect(browser.store.read(postId)?.title).toBe('Initial');
  expect(browser.store.isRecordDeleted(postId)).toBe(false);
});

test('publishes confirmed changes that an optimistic update hides', () => {
  const postId = toEntityId('Post', 'post-1');
  const server = new Store();
  server.merge(postId, { __typename: 'Post', id: 'post-1', title: 'Server' }, ['id', 'title']);
  const onChange = vi.fn();
  const browser = new Store(undefined, onChange);
  browser.merge(postId, { __typename: 'Post', id: 'post-1' }, ['id']);

  const settle = browser.optimisticUpdate(() =>
    browser.merge(postId, { title: 'Pending' }, ['title']),
  );
  onChange.mockClear();
  browser.hydrate(server.dehydrate(), 'preserve-existing');

  expect(browser.read(postId)?.title).toBe('Pending');
  expect(browser.confirmedRecord(postId)?.title).toBe('Server');
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ key: postId, kind: 'record' }),
    undefined,
  );
  settle();
  expect(browser.read(postId)?.title).toBe('Server');
});

test('publishes a confirmed record that an optimistic deletion hides', () => {
  const postId = toEntityId('Post', 'post-1');
  const server = new Store();
  server.merge(postId, { __typename: 'Post', id: 'post-1', title: 'Server' }, ['id', 'title']);
  const onChange = vi.fn();
  const browser = new Store(undefined, onChange);

  const settle = browser.optimisticUpdate(() => browser.deleteRecord(postId));
  onChange.mockClear();
  browser.hydrate(server.dehydrate(), 'preserve-existing');

  expect(browser.read(postId)).toBeUndefined();
  expect(browser.confirmedRecord(postId)?.title).toBe('Server');
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ key: postId, kind: 'record' }),
    undefined,
  );
  settle();
  expect(browser.read(postId)?.title).toBe('Server');
});

test('reports links on newly hydrated records and when a later snapshot removes them', () => {
  const post = toEntityId('Post', 'p1');
  const user = toEntityId('User', 'u1');
  const server = new Store();
  server.merge(user, { id: 'u1', name: 'Ada' }, ['id', 'name']);
  server.merge(post, { author: createNodeRef(user), id: 'p1' }, ['author', 'id']);
  const onChange = vi.fn();
  const browser = new Store(undefined, onChange);
  browser.hydrate(server.dehydrate(), 'replace');
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ key: user, referencesChanged: false }),
    undefined,
  );
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ key: post, referencesChanged: true }),
    undefined,
  );

  onChange.mockClear();
  server.merge(post, { author: null }, ['author']);
  browser.hydrate(server.dehydrate(), 'replace');
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ key: post, referencesChanged: true }),
    undefined,
  );
});

test('reports confirmed reference changes that an optimistic update hides', () => {
  const postId = toEntityId('Post', 'p1');
  const server = new Store();
  server.merge(
    postId,
    { __typename: 'Post', author: createNodeRef(toEntityId('User', 'u3')), id: 'p1', likes: 5 },
    ['author', 'id', 'likes'],
  );
  const onChange = vi.fn();
  const browser = new Store(undefined, onChange);
  browser.merge(postId, { __typename: 'Post', id: 'p1', title: 'Title' }, ['id', 'title']);

  const settle = browser.optimisticUpdate(() =>
    browser.merge(postId, { author: createNodeRef(toEntityId('User', 'u2')) }, ['author']),
  );
  onChange.mockClear();
  browser.hydrate(server.dehydrate(), 'preserve-existing');

  // `likes` is visible, so this goes through the visible change path.
  expect(browser.read(postId)?.likes).toBe(5);
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ key: postId, kind: 'record', referencesChanged: true }),
    undefined,
  );
  settle();
});

test('publishes confirmed list changes that an optimistic update hides', () => {
  const postId = toEntityId('Post', 'post-1');
  const listKey = getListKey(postId, 'comments');
  const [c1, c2, c9] = ['c1', 'c2', 'c9'].map((id) => toEntityId('Comment', id));
  const server = new Store();
  server.setList(listKey, { ids: [c1, c2] });
  const onChange = vi.fn();
  const browser = new Store(undefined, onChange);

  const settle = browser.optimisticUpdate(() => browser.setList(listKey, { ids: [c9] }));
  onChange.mockClear();
  browser.hydrate(server.dehydrate(), 'preserve-existing');

  expect(browser.getList(listKey)).toEqual([c9]);
  expect(browser.readConfirmedList(listKey)?.ids).toEqual([c1, c2]);
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ key: listKey, kind: 'list' }),
    parseListKey(listKey),
  );
  settle();
  expect(browser.getList(listKey)).toEqual([c1, c2]);
});

test('publishes a new confirmed list hidden by an optimistic removal', () => {
  const listKey = getListKey(toEntityId('Post', 'post-1'), 'comments');
  const comment = toEntityId('Comment', 'c1');
  const server = new Store();
  server.setList(listKey, { ids: [comment] });
  const onChange = vi.fn();
  const browser = new Store(undefined, onChange);
  const settle = browser.optimisticUpdate(() => browser.restoreList(listKey, undefined));
  onChange.mockClear();

  browser.hydrate(server.dehydrate(), 'preserve-existing');

  expect(browser.getList(listKey)).toBeUndefined();
  expect(browser.readConfirmedList(listKey)?.ids).toEqual([comment]);
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ key: listKey, kind: 'list' }),
    parseListKey(listKey),
  );
  settle();
  expect(browser.getList(listKey)).toEqual([comment]);
});

test('replacement hydration reports the previous confirmed list for hidden list changes', () => {
  const postId = toEntityId('Post', 'post-1');
  const listKey = getListKey(postId, 'comments');
  const [c0, c1, c2, c9] = ['c0', 'c1', 'c2', 'c9'].map((id) => toEntityId('Comment', id));
  const server = new Store();
  server.setList(listKey, { ids: [c1, c2] });
  const onChange = vi.fn();
  const browser = new Store(undefined, onChange);
  browser.setList(listKey, { ids: [c0] });

  const settle = browser.optimisticUpdate(() => browser.setList(listKey, { ids: [c9] }));
  onChange.mockClear();
  browser.hydrate(server.dehydrate(), 'replace');

  expect(browser.getList(listKey)).toEqual([c9]);
  expect(onChange).toHaveBeenCalledWith(
    { hydrated: true, key: listKey, kind: 'list', previousList: { ids: [c0] } },
    parseListKey(listKey),
  );
  settle();
  expect(browser.getList(listKey)).toEqual([c1, c2]);
});

const createStaleSnapshot = () => {
  const postId = toEntityId('Post', 'p1');
  const server = new Store();
  server.merge(postId, { __typename: 'Post', id: 'p1', title: 'Server' }, ['id', 'title']);
  server.invalidateRecord(postId);
  return { postId, snapshot: server.dehydrate() };
};

for (const layered of [false, true]) {
  test(`restores snapshot staleness for fields the confirmed base lacks (layered: ${layered})`, () => {
    const { postId, snapshot } = createStaleSnapshot();
    const browser = new Store();
    browser.merge(postId, { __typename: 'Post', id: 'p1' }, ['id']);
    const settle = layered
      ? browser.optimisticUpdate(() => browser.merge(postId, { title: 'Pending' }, ['title']))
      : () => {};

    browser.hydrate(snapshot, 'preserve-existing');
    settle();

    expect(browser.read(postId)?.title).toBe('Server');
    expect(browser.hasStalePath(postId, 'title')).toBe(true);
  });

  test(`keeps fresh confirmed fields fresh when hydrating stale snapshots (layered: ${layered})`, () => {
    const { postId, snapshot } = createStaleSnapshot();
    const browser = new Store();
    browser.merge(postId, { __typename: 'Post', id: 'p1', title: 'Fresh' }, ['id', 'title']);
    const settle = layered
      ? browser.optimisticUpdate(() => browser.deleteRecord(postId))
      : () => {};

    browser.hydrate(snapshot, 'preserve-existing');
    settle();

    expect(browser.read(postId)?.title).toBe('Fresh');
    expect(browser.hasStalePath(postId, 'title')).toBeFalsy();
  });
}

test('hydration replays optimistic layers with fresh write tracking', () => {
  const postId = toEntityId('Post', 'post-1');
  const server = new Store();
  server.merge(postId, { __typename: 'Post', id: 'post-1', locked: true }, ['id', 'locked']);
  const browser = new Store();
  browser.merge(postId, { __typename: 'Post', id: 'post-1', title: 'Initial' }, ['id', 'title']);

  browser.optimisticUpdate(() => browser.merge(postId, { title: 'A' }, ['title']));
  // The newer update stops writing the title once the record is locked.
  const settleB = browser.optimisticUpdate(() => {
    if (!browser.read(postId)?.locked) {
      browser.merge(postId, { title: 'B' }, ['title']);
    }
  });
  expect(browser.read(postId)?.title).toBe('B');

  browser.hydrate(server.dehydrate(), 'preserve-existing');
  expect(browser.read(postId)?.title).toBe('A');

  // Stale writes from before hydration would keep 'B' over the pending 'A'.
  settleB(() => {});
  expect(browser.read(postId)?.title).toBe('A');
});

for (const outcome of ['commit', 'rollback'] as const) {
  test(`hydrates a list beneath an optimistic insertion (${outcome})`, () => {
    const postId = toEntityId('Post', 'post-1');
    const listKey = getListKey(postId, 'comments');
    const [c1, c2, c3] = ['c1', 'c2', 'c3'].map((id) => toEntityId('Comment', id));
    const { browser, server } = createPostClients();
    browser.write('Post', { __typename: 'Post', id: 'post-1' }, new Set(['id']));
    server.write('Post', { __typename: 'Post', id: 'post-1' }, new Set(['id']));
    server.store.setList(listKey, { ids: [c1, c2] });

    const insert = () =>
      browser.store.setList(listKey, {
        ids: [...(browser.store.getList(listKey) ?? []), c3],
      });
    const settle = browser.store.optimisticUpdate(insert);
    expect(browser.store.getList(listKey)).toEqual([c3]);

    const listener = vi.fn();
    browser.store.subscribeList(listKey, listener);
    browser.hydrate(server.dehydrate());
    expect(browser.store.getList(listKey)).toEqual([c1, c2, c3]);
    expect(listener).toHaveBeenCalled();

    if (outcome === 'commit') {
      settle(insert);
      expect(browser.store.getList(listKey)).toEqual([c1, c2, c3]);
    } else {
      settle();
      expect(browser.store.getList(listKey)).toEqual([c1, c2]);
    }
  });

  test(`replaces a list beneath an optimistic removal (${outcome})`, () => {
    const postId = toEntityId('Post', 'post-1');
    const listKey = getListKey(postId, 'comments');
    const [c1, c2] = ['c1', 'c2'].map((id) => toEntityId('Comment', id));
    const { browser, server } = createPostClients();
    for (const client of [browser, server]) {
      client.write('Post', { __typename: 'Post', id: 'post-1' }, new Set(['id']));
    }
    browser.store.setList(listKey, { ids: [c1] });
    server.store.setList(listKey, { ids: [c1, c2] });

    const remove = () =>
      browser.store.setList(listKey, {
        ids: (browser.store.getList(listKey) ?? []).filter((id) => id !== c1),
      });
    const settle = browser.store.optimisticUpdate(remove);
    expect(browser.store.getList(listKey)).toEqual([]);

    browser.hydrate(server.dehydrate(), { merge: 'replace' });
    expect(browser.store.getList(listKey)).toEqual([c2]);

    if (outcome === 'commit') {
      settle(remove);
      expect(browser.store.getList(listKey)).toEqual([c2]);
    } else {
      settle();
      expect(browser.store.getList(listKey)).toEqual([c1, c2]);
    }
  });
}

test('applies snapshot tombstones to the confirmed base beneath optimistic updates', () => {
  const postId = toEntityId('Post', 'post-1');
  const listKey = getListKey(postId, 'comments');
  const [c1, c2] = ['c1', 'c2'].map((id) => toEntityId('Comment', id));
  const { browser, server } = createPostClients();
  for (const client of [browser, server]) {
    client.write('Comment', { __typename: 'Comment', id: 'c2' }, new Set(['id']));
  }
  browser.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Initial' },
    new Set(['id', 'title']),
  );
  browser.store.setList(listKey, { ids: [c1, c2] });
  server.deleteRecord('Comment', 'c2', 1);

  const settle = browser.store.optimisticUpdate(() =>
    browser.write('Post', { id: 'post-1', title: 'Pending' }, new Set(['id', 'title'])),
  );
  browser.hydrate(server.dehydrate());
  expect(browser.store.getList(listKey)).toEqual([c1]);
  expect(browser.store.read(postId)?.title).toBe('Pending');

  settle();
  expect(browser.store.getList(listKey)).toEqual([c1]);
  expect(browser.store.isRecordDeleted(c2)).toBe(true);
  expect(browser.store.read(postId)?.title).toBe('Initial');
});

test.each(['preserve-existing', 'replace'] as const)(
  'keeps client roots intact when the store rejects %s hydration',
  (merge) => {
    const browser = createHydrationClient();
    browser.restorePersistenceData({ ...emptyHydrationState(), rootValues: [['value', 'Saved']] });
    const incoming = hydrationState({
      ...emptyHydrationState(),
      rootValues: [['value', 'Server']],
    });

    expect(() => browser.store.transaction(() => browser.hydrate(incoming, { merge }))).toThrow(
      /Cannot hydrate during a store update/,
    );
    expect(browser.getPersistenceValue('value')).toBe('Saved');
  },
);

test('rejects hydration during a store update', () => {
  const { browser } = createPostClients();
  const state = browser.store.dehydrate();
  expect(() => browser.store.transaction(() => browser.store.hydrate(state, 'replace'))).toThrow(
    /Cannot hydrate during a store update/,
  );
  const settle = browser.store.optimisticUpdate(() => {});
  expect(() => browser.store.update(() => browser.store.hydrate(state, 'replace'))).toThrow(
    /Cannot hydrate during a store update/,
  );
  settle();
});

for (const merge of ['preserve-existing', 'replace'] as const) {
  test(`replays pending optimistic inserts into hydrated root lists (merge: ${merge})`, async () => {
    type ListPost = { __typename: 'Post'; id: string; title: string };
    const ListPostView = view<ListPost>()({ id: true, title: true });
    const roots = { posts: clientRoot<Array<ListPost>, 'Post'>('Post') };
    const mutations = { createPost: mutation<ListPost, { title: string }, ListPost>('Post') };
    const response = Promise.withResolvers<ListPost>();
    const createListClient = () =>
      createClient<[typeof roots, typeof mutations]>({
        hydrationScope: 'list-posts',
        mutations,
        roots,
        transport: {
          fetchById: vi.fn(),
          fetchList: async () => ({
            items: [{ cursor: 'post-1', node: { id: 'post-1', title: 'First' } }],
            pagination: { hasNext: false, hasPrevious: false },
          }),
          mutate: vi.fn(() => response.promise) as never,
        },
        types: [{ fields: { title: 'scalar' }, type: 'Post' }],
      });
    const server = createListClient();
    await server.request({ posts: { list: { items: { node: ListPostView } } } });
    const [[listKey]] = server.store.dehydrate().lists;

    const browser = createListClient();
    let settle: (commit?: () => void) => void;
    let pending: Promise<unknown> | undefined;
    if (merge === 'preserve-existing') {
      pending = browser.mutations
        .createPost({
          input: { title: 'Second' },
          insert: 'after',
          optimistic: { id: 'optimistic:p2', title: 'Second' },
        })
        .catch(() => undefined);
      settle = () => response.reject(new Error('failed'));
    } else {
      // Replacement cannot run while the mutation request is pending.
      settle = browser.store.optimisticUpdate(() =>
        browser.write(
          'Post',
          { __typename: 'Post', id: 'optimistic:p2', title: 'Second' },
          new Set(['id', 'title']),
          undefined,
          'after',
        ),
      );
    }

    browser.hydrate(jsonRoundTrip(server.dehydrate()), { merge });
    expect(browser.store.getList(listKey)).toEqual([
      toEntityId('Post', 'post-1'),
      toEntityId('Post', 'optimistic:p2'),
    ]);

    settle();
    await pending;
    expect(browser.store.getList(listKey)).toEqual([toEntityId('Post', 'post-1')]);
  });
}

test('rejects malformed snapshots atomically', () => {
  const browser = createClient({ roots: {}, transport: { fetchById: vi.fn() }, types });
  const postId = toEntityId('Post', 'post-1');
  browser.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Existing' },
    new Set(['id', 'title']),
  );

  expect(() =>
    browser.hydrate(hydrationState({ ...emptyHydrationState(), missingIds: [['User', null]] })),
  ).toThrow(/Invalid hydration payload/);

  const malformed = emptyHydrationState();
  malformed.store.lists.push([
    'posts',
    { cursors: ['cursor-1', 'cursor-2'], ids: [toEntityId('Post', 'post-2')] },
  ] as never);

  expect(() => browser.hydrate(hydrationState(malformed))).toThrow(/Invalid hydration payload/);
  expect(browser.store.read(postId)?.title).toBe('Existing');

  const duplicateRecords = emptyHydrationState();
  duplicateRecords.store.records.push(
    [postId, { title: 'First' }] as never,
    [postId, { title: 'Second' }] as never,
  );
  expect(() => browser.hydrate(hydrationState(duplicateRecords))).toThrow(
    /Invalid hydration payload/,
  );
  expect(browser.store.read(postId)?.title).toBe('Existing');

  const duplicateIds = emptyHydrationState();
  duplicateIds.store.lists.push([
    'posts',
    { ids: [toEntityId('Post', 'post-2'), toEntityId('Post', 'post-2')] },
  ] as never);
  expect(() => browser.hydrate(hydrationState(duplicateIds))).toThrow(/Invalid hydration payload/);
  expect(browser.store.read(postId)?.title).toBe('Existing');

  const fractionalLimit = emptyHydrationState();
  fractionalLimit.store.lists.push(['posts', { forwardPageLimit: 1.5, ids: [] }] as never);
  expect(() => browser.hydrate(hydrationState(fractionalLimit))).toThrow(
    /Invalid hydration payload/,
  );
  expect(browser.store.read(postId)?.title).toBe('Existing');

  const unknownListField = emptyHydrationState();
  unknownListField.store.lists.push(['posts', { ids: [], unexpected: true }] as never);
  expect(() => browser.hydrate(hydrationState(unknownListField))).toThrow(
    /Invalid hydration payload/,
  );

  const malformedCoverage = emptyHydrationState();
  malformedCoverage.store.coverage.push([postId, ['metadata..title']] as never);
  expect(() => browser.hydrate(hydrationState(malformedCoverage))).toThrow(
    /Invalid hydration payload/,
  );

  const duplicateCoverage = emptyHydrationState();
  duplicateCoverage.store.coverage.push([postId, ['title', 'title']] as never);
  expect(() => browser.hydrate(hydrationState(duplicateCoverage))).toThrow(
    /Invalid hydration payload/,
  );

  const unknownPaginationField = emptyHydrationState();
  unknownPaginationField.store.lists.push([
    'posts',
    {
      ids: [],
      pagination: { hasNext: false, hasPrevious: false, unexpected: true },
    },
  ] as never);
  expect(() => browser.hydrate(hydrationState(unknownPaginationField))).toThrow(
    /Invalid hydration payload/,
  );

  expect(() =>
    browser.hydrate(hydrationState({ ...emptyHydrationState(), unexpected: true })),
  ).toThrow(/Invalid hydration payload/);
  expect(() =>
    browser.hydrate(
      hydrationState({
        ...emptyHydrationState(),
        store: { ...emptyHydrationState().store, unexpected: true },
      }),
    ),
  ).toThrow(/Invalid hydration payload/);
  expect(browser.store.read(postId)?.title).toBe('Existing');
});

test('reentrant hydration keeps pending reads from overwriting later subscriber edits', async () => {
  const server = createHydrationClient();
  server.write('Post', { id: '1', title: 'From SSR' }, new Set(['id', 'title']));
  const deferred = Promise.withResolvers<Array<AnyRecord>>();
  const browser = createClient({
    roots: {},
    transport: { fetchById: () => deferred.promise },
    types,
  });
  const PostView = view<Post>()({ id: true, title: true });
  const pending = browser.readView(PostView, browser.ref('Post', '1', PostView));
  const stop = browser.store.subscribe(toEntityId('Post', '1'), () => {
    stop();
    browser.deleteRecord('Post', '1');
  });
  browser.hydrate(server.dehydrate());
  expect(browser.store.read(toEntityId('Post', '1'))).toBeUndefined();
  deferred.resolve([{ __typename: 'Post', id: '1', title: 'Old response' }]);
  await expect(pending).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(browser.store.read(toEntityId('Post', '1'))).toBeUndefined();
});

test('a nested hydration leaves outer notifications unable to obsolete a pending response', async () => {
  const server = createHydrationClient();
  server.write('Post', { id: '1', title: 'First' }, new Set(['id', 'title']));
  server.write('Post', { id: '2', title: 'From SSR' }, new Set(['id', 'title']));
  const nested = createHydrationClient().dehydrate();
  const deferred = Promise.withResolvers<Array<AnyRecord>>();
  const browser = createClient({
    roots: {},
    transport: { fetchById: () => deferred.promise },
    types,
  });
  const PostView = view<Post>()({ id: true, title: true });
  const pending = browser.readView(PostView, browser.ref('Post', '2', PostView));
  browser.store.subscribe(toEntityId('Post', '1'), () => browser.hydrate(nested));
  browser.hydrate(server.dehydrate());
  deferred.resolve([{ __typename: 'Post', id: '2', title: 'From network' }]);
  await pending;
  expect(browser.store.read(toEntityId('Post', '2'))?.title).toBe('From network');
});

test('hydration readers return the same refs as the hydrated client', () => {
  type User = { __typename: 'User'; id: string; name: string };
  type Article = { __typename: 'Post'; author: User; id: string; title: string };
  const UserView = view<User>()({ id: true, name: true });
  const ArticleView = view<Article>()({ author: UserView, id: true, title: true });
  const articleTypes = [
    { fields: { author: { type: 'User' }, title: 'scalar' }, type: 'Post' },
    { fields: { name: 'scalar' }, type: 'User' },
  ] as const;
  const create = () =>
    createClient({
      roots: { post: clientRoot('Post') },
      transport: { fetchById: vi.fn() },
      types: articleTypes,
    });

  const server = create();
  server.write(
    'Post',
    {
      __typename: 'Post',
      author: { __typename: 'User', id: 'user-1', name: 'Ada' },
      id: 'post-1',
      title: 'Title',
    },
    new Set(['author.id', 'author.name', 'id', 'title']),
  );
  const state = jsonRoundTrip(server.dehydrate());

  const browser = create();
  browser.hydrate(state);
  const reader = browser.createHydrationReader(state);

  const request = { post: { id: 'post-1', view: ArticleView } };
  const fromReader = reader.observeRequestResult(request).getSnapshot();
  const fromBrowser = browser.observeRequestResult(request).getSnapshot();
  expect(fromReader.post).toBeDefined();
  expect(fromReader.post).toBe(fromBrowser.post);

  const read = (client: typeof browser) =>
    unwrap(
      client.readViewForRender<Article, SelectionOf<typeof ArticleView>, typeof ArticleView>(
        ArticleView,
        fromBrowser.post!,
      ),
    );
  const readerData = read(reader);
  const browserData = read(browser);
  expect(readerData.author).toBeDefined();
  expect(readerData.author).toBe(browserData.author);
});

const createFeaturedClient = () =>
  createClient({
    roots: { featured: clientRoot('Post'), post: clientRoot('Post') },
    transport: { fetchById: vi.fn() },
    types,
  });

const createSnapshotMismatch = () => {
  const server = createFeaturedClient();
  server.write(
    'Post',
    { __typename: 'Post', id: 'post-1', title: 'Prefetched' },
    new Set(['id', 'title']),
  );
  const state = jsonRoundTrip(server.dehydrate());
  const browser = createFeaturedClient();
  browser.hydrate(state);
  const reader = browser.createHydrationReader(state);
  return {
    observeRequestForRender: (request: Parameters<typeof browser.observeRequestResult>[0]) =>
      browser.observeRequestForRender(request, reader, false).getServerSnapshot(),
    observeRequestResult: (request: Parameters<typeof browser.observeRequestResult>[0]) =>
      reader.observeRequestResult(request).getSnapshot(),
  };
};

const hydrationError = (read: () => unknown) => {
  try {
    read();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('Expected the hydration reader to throw.');
};

test('names the root and the fields a hydration snapshot lacks', () => {
  // The server prefetched `post` with `title`, but the page also selects `content`.
  const PostView = view<Post>()({ content: true, id: true, title: true });
  const request = { post: { id: 'post-1', view: PostView } };
  for (const read of Object.values(createSnapshotMismatch())) {
    const message = hydrationError(() => read(request));
    expect(message).toContain('hydration snapshot is missing');
    expect(message).toContain('post');
    expect(message).toContain('content');
  }
});

test('names a root the server did not prefetch', () => {
  // The page asks for `featured`, a root the server never prefetched.
  const PostView = view<Post>()({ id: true, title: true });
  const request = {
    featured: { id: 'post-2', view: PostView },
    post: { id: 'post-1', view: PostView },
  };
  for (const read of Object.values(createSnapshotMismatch())) {
    const message = hydrationError(() => read(request));
    expect(message).toContain('featured');
    expect(message).toContain('post-2');
  }
});

test('ends the hydration snapshot error with a hint to match the prefetched request', () => {
  // The usual cause is a page request that differs from the loader's, so say so.
  const PostView = view<Post>()({ content: true, id: true, title: true });
  for (const read of Object.values(createSnapshotMismatch())) {
    const message = hydrationError(() => read({ post: { id: 'post-1', view: PostView } }));
    expect(message).toMatch(/prefetch/i);
  }
});

test('reports incomplete queries and list rows alongside missing roots without exposing argument values', async () => {
  const post = { __typename: 'Post', id: 'p1', title: 'One' };
  const client = createClient({
    roots: {
      flag: clientValueRoot<boolean>(),
      latest: clientRoot('Post'),
      posts: clientRoot('Post'),
      search: clientRoot('Post'),
    },
    transport: {
      fetchById: vi.fn(),
      fetchList: vi.fn().mockResolvedValue({
        items: [{ node: post }],
        pagination: { hasNext: false, hasPrevious: false },
      }),
      fetchQuery: vi.fn().mockResolvedValue(post),
    },
    types,
  });
  const title = view<Post>()({ title: true });
  const detail = view<Post>()({
    comments: view<Comment>()({ id: true }),
    content: true,
    title: true,
  });
  await client.request({ latest: { view: title }, posts: { list: title } });
  const reader = client.createHydrationReader(jsonRoundTrip(client.dehydrate()));
  const message = hydrationError(() =>
    reader
      .observeRequestResult({
        flag: { value: true },
        latest: { view: detail },
        posts: { list: detail },
        search: { args: { term: 'private search' }, list: title },
      })
      .getSnapshot(),
  );
  expect(message).toMatch(/latest.*p1.*content/);
  expect(message).toMatch(/posts.*p1.*content/);
  expect(message).toContain('comments.id');
  expect(message).toContain('flag');
  expect(message).toMatch(/search.*term/);
  expect(message).not.toContain('private search');
});

test('hydrated records share coverage until a write adds or replaces fields', () => {
  const server = createMetadataClient();
  for (const id of ['Post:1', 'Post:2', 'Post:3']) {
    server.store.merge(id, { stats: { a: 1, b: 2 } }, ['stats.a', 'stats.b']);
  }
  const client = createMetadataClient();
  client.hydrate(jsonRoundTrip(server.dehydrate()));
  const { store } = client;
  expect(store.coverageMask('Post:1')).toBe(store.coverageMask('Post:2'));
  expect(store.coverageMask('Post:2')).toBe(store.coverageMask('Post:3'));

  const shared = store.coverageMask('Post:2');
  const next = createMetadataClient();
  next.store.merge('Post:1', { extra: 1 }, ['extra']);
  client.hydrate(jsonRoundTrip(next.dehydrate()));
  expect(store.coverageMask('Post:2')).toBe(shared);
  expect(store.coverageMask('Post:3')).toBe(shared);
  store.merge('Post:2', { stats: { c: 3 } }, ['stats.c'], ['stats']);
  expect(store.hasCoverage('Post:1', 'extra')).toBe(true);
  expect(store.hasCoverage('Post:2', 'stats.a')).toBe(false);
  expect(store.hasCoverage('Post:2', 'stats.c')).toBe(true);
  expect(store.hasCoverage('Post:3', 'extra')).toBe(false);
  expect(store.hasCoverage('Post:3', 'stats.a')).toBe(true);
  expect(store.hasCoverage('Post:3', 'stats.c')).toBe(false);
});

test('validates the entire coverage list when only the last field differs', () => {
  const empty = emptyHydrationState();
  const state = (field: string) =>
    encodeHydrationValue({
      ...empty,
      store: {
        ...empty.store,
        coverage: [
          ['Post:1', ['id', 'title']],
          ['Post:2', ['id', field]],
        ],
      },
    });
  const decoded = decodeClientHydrationState(state('content'));
  expect(decoded.store.coverage[1][1]).toEqual(['id', 'content']);
  for (const invalid of ['id', 'stats..count']) {
    expect(() => decodeClientHydrationState(state(invalid))).toThrow(/Invalid hydration payload/);
  }
});

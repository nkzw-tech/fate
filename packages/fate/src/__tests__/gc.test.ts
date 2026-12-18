import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { getFieldKey } from '../field-key.ts';
import { FateMutations, mutation } from '../mutation.ts';
import { toEntityId } from '../ref.ts';
import { clientRoot } from '../root.ts';
import { getSelectionPlan } from '../selection.ts';
import { AnyRecord, ConnectionMetadata, ConnectionTag, FateRoots, Request } from '../types.ts';
import { view } from '../view.ts';

type GCClient = ReturnType<typeof createClient<[FateRoots, FateMutations]>> & {
  gc(): void;
  retain(request: Request): { dispose(): void };
};

const createGCClient = (
  options: Parameters<typeof createClient>[0] & { gcReleaseBufferSize: number },
) => createClient(options as Parameters<typeof createClient>[0]) as GCClient;

const flushGarbageCollection = () => Promise.resolve();

test('repeated GC observes new writes, silent hydration and changed retention roots', () => {
  const selected = view<{
    __typename: 'User';
    friend: { __typename: 'User'; name: string };
    name: string;
  }>()({ friend: { name: true }, name: true });
  const client = createClient({
    gcReleaseBufferSize: 0,
    roots: { user: clientRoot('User') },
    types: [{ fields: { friend: { type: 'User' } }, type: 'User' }],
  });
  client.write(
    'User',
    { friend: { id: '2', name: 'Two' }, id: '1', name: 'One' },
    new Set(['name', 'friend.name']),
  );
  const retained = client.retain({ user: { id: '1', view: selected } });
  client.gc();
  client.gc();
  client.write('User', { friend: { id: '3', name: 'Three' }, id: '1' }, new Set(['friend.name']));
  client.gc();
  expect(client.store.read('User:2')).toBeUndefined();
  expect(client.store.read('User:3')?.name).toBe('Three');
  client.gc();
  client.store.hydrate(
    {
      coverage: [['User:orphan', ['name']]],
      lists: [],
      records: [['User:orphan', { name: 'Orphan' }]],
    },
    'preserve-existing',
    { deferNotifications: true },
  );
  client.gc();
  expect(client.store.read('User:orphan')).toBeUndefined();
  retained.dispose();
  client.gc();
  expect([...client.store.recordIds()]).toEqual([]);
});

test('gc collects released argument variants on a retained entity', async () => {
  type Post = { __typename: 'Post'; id: string; title: string };
  type User = {
    __typename: 'User';
    id: string;
    label: string;
    missing?: string;
    posts: Array<Post>;
  };
  const PostView = view<Post>()({ id: true, title: true });
  const UserView = view<User>()(({ search }: { search: string }) => ({
    id: true,
    label: { args: { search } },
    missing: { args: { search } },
    posts: { args: { search }, items: { node: PostView } },
  }));
  const client = createClient({
    gcReleaseBufferSize: 0,
    roots: { user: clientRoot<User, 'User'>('User') },
    types: [
      { fields: { label: 'scalar', posts: { listOf: 'Post' } }, type: 'User' },
      { fields: { title: 'scalar' }, type: 'Post' },
    ],
  });
  const write = (search: string) => {
    const selection = UserView({ search });
    const plan = getSelectionPlan(selection, null);
    const request = { user: { id: '1', view: selection } };
    const retain = client.retain(request);
    client.write(
      'User',
      { id: '1', label: search, posts: [{ id: search, title: search }] },
      plan.paths,
      plan,
    );
    return { plan, request, retain };
  };
  const kept = write('kept');
  const { user } = await client.request(kept.request);
  const snapshot = await client.readView(UserView, user);
  for (let index = 0; index < 12; index++) {
    const released = write(String(index));
    released.retain.dispose();
    await flushGarbageCollection();
    expect(client.store.hasCoverage('User:1', getFieldKey('missing', released.plan))).toBe(false);
  }

  expect(client.store.getListsForField('User:1', 'posts').map(([, list]) => list.ids)).toEqual([
    ['Post:kept'],
  ]);
  expect([...client.store.recordIds()].sort()).toEqual(['Post:kept', 'User:1']);
  expect(
    Object.keys(client.store.read('User:1')!).filter((key) => key.startsWith('label(')),
  ).toHaveLength(1);
  expect(await client.readView(UserView, user)).toBe(snapshot);
  expect(snapshot.data).toMatchObject({
    label: 'kept',
    posts: { items: [{ node: { id: 'kept' } }] },
  });

  const observed = write('observed');
  const field = getFieldKey('posts', observed.plan);
  const unsubscribe = client.store.subscribe('User:1', new Set([field]), vi.fn());
  observed.retain.dispose();
  await flushGarbageCollection();
  expect(client.store.read('Post:observed')).toBeDefined();
  expect(client.store.hasCoverage('User:1', `${field}.id`)).toBe(true);
  unsubscribe();
  client.gc();
  expect(client.store.read('Post:observed')).toBeUndefined();
  expect(client.store.hasCoverage('User:1', `${field}.id`)).toBe(false);
  kept.retain.dispose();
});

test(`'gc' collects unretained root list records and list state`, async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const fetchList = vi.fn(async (_name, _select, args) => ({
    items: [
      {
        cursor: undefined,
        node: {
          __typename: 'Post',
          id: `post-${String(args?.tag)}`,
          title: String(args?.tag),
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  }));

  const client = createGCClient({
    gcReleaseBufferSize: 0,
    roots: { posts: clientRoot('Post') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const PostConnectionView = { items: { node: PostView } };
  const request = { posts: { args: { tag: 'A' }, list: PostConnectionView } };
  const retained = client.retain(request);
  const { posts } = await client.request(request);
  const metadata = (posts as AnyRecord)[ConnectionTag as any] as ConnectionMetadata;

  expect(client.store.read(toEntityId('Post', 'post-A'))).toMatchObject({ title: 'A' });
  expect(client.store.getListState(metadata.key)?.ids).toEqual([toEntityId('Post', 'post-A')]);

  retained.dispose();
  await flushGarbageCollection();

  expect(client.store.read(toEntityId('Post', 'post-A'))).toBeUndefined();
  expect(client.store.getListState(metadata.key)).toBeUndefined();
});

test(`'gc' keeps records reachable from retained selections`, async () => {
  type User = { __typename: 'User'; id: string; name: string };
  type Post = { __typename: 'Post'; author: User; id: string; title: string };

  const fetchList = vi.fn(async () => ({
    items: [
      {
        cursor: undefined,
        node: {
          __typename: 'Post',
          author: { __typename: 'User', id: 'user-1', name: 'Kiwi' },
          id: 'post-1',
          title: 'Retained',
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  }));

  const client = createGCClient({
    gcReleaseBufferSize: 0,
    roots: { posts: clientRoot('Post') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [
      { fields: { author: { type: 'User' }, title: 'scalar' }, type: 'Post' },
      { fields: { name: 'scalar' }, type: 'User' },
    ],
  });

  const UserView = view<User>()({ id: true, name: true });
  const PostView = view<Post>()({ author: UserView, id: true, title: true });
  const request = { posts: { list: PostView } };
  client.retain(request);

  await client.request(request);
  client.store.merge(
    toEntityId('Post', 'post-stray'),
    { __typename: 'Post', id: 'post-stray', title: 'Stray' },
    ['__typename', 'id', 'title'],
  );

  client.gc();

  expect(client.store.read(toEntityId('Post', 'post-1'))).toMatchObject({ title: 'Retained' });
  expect(client.store.read(toEntityId('User', 'user-1'))).toMatchObject({ name: 'Kiwi' });
  expect(client.store.read(toEntityId('Post', 'post-stray'))).toBeUndefined();
});

test(`'gc' keeps released operations in the release buffer until it overflows`, async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const fetchList = vi.fn(async (_name, _select, args) => ({
    items: [
      {
        cursor: undefined,
        node: {
          __typename: 'Post',
          id: `post-${String(args?.tag)}`,
          title: String(args?.tag),
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  }));

  const client = createGCClient({
    gcReleaseBufferSize: 1,
    roots: { posts: clientRoot('Post') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchList,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const requestA = { posts: { args: { tag: 'A' }, list: PostView } };
  const requestB = { posts: { args: { tag: 'B' }, list: PostView } };

  const retainedA = client.retain(requestA);
  await client.request(requestA);
  retainedA.dispose();
  await flushGarbageCollection();

  expect(client.store.read(toEntityId('Post', 'post-A'))).toMatchObject({ title: 'A' });

  const retainedB = client.retain(requestB);
  await client.request(requestB);
  retainedB.dispose();
  await flushGarbageCollection();

  expect(client.store.read(toEntityId('Post', 'post-A'))).toBeUndefined();
  expect(client.store.read(toEntityId('Post', 'post-B'))).toMatchObject({ title: 'B' });
});

test(`'request' refetches fulfilled cache-first handles after gc collects their data`, async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const fetchById = vi.fn(async () => [
    {
      __typename: 'Post',
      id: 'post-1',
      title: 'Detail',
    },
  ]);
  const fetchList = vi.fn(async () => ({
    items: [
      {
        cursor: undefined,
        node: {
          __typename: 'Post',
          id: 'post-1',
          title: 'Home',
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  }));

  const client = createGCClient({
    gcReleaseBufferSize: 1,
    roots: { post: clientRoot('Post'), posts: clientRoot('Post') },
    transport: {
      fetchById,
      fetchList,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const homeRequest = { posts: { list: PostView } };
  const postRequest = { post: { id: 'post-1', view: PostView } };

  const homeRetain = client.retain(homeRequest);
  const firstHome = await client.request(homeRequest);
  homeRetain.dispose();
  await flushGarbageCollection();

  expect(firstHome.posts.map((post) => post.id)).toEqual(['post-1']);
  expect(fetchList).toHaveBeenCalledTimes(1);

  const postRetain = client.retain(postRequest);
  await client.request(postRequest);
  postRetain.dispose();
  await flushGarbageCollection();

  expect(client.store.getListState('posts')).toBeUndefined();

  const secondHomeRetain = client.retain(homeRequest);
  const secondHome = await client.request(homeRequest);
  secondHomeRetain.dispose();
  await flushGarbageCollection();

  expect(secondHome.posts.map((post) => post.id)).toEqual(['post-1']);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test(`'requestForRender' refetches fulfilled cache-first handles after gc collects their data`, async () => {
  type Post = { __typename: 'Post'; id: string; title: string };

  const fetchById = vi.fn(async () => [
    {
      __typename: 'Post',
      id: 'post-1',
      title: 'Detail',
    },
  ]);
  const fetchList = vi.fn(async () => ({
    items: [
      {
        cursor: undefined,
        node: {
          __typename: 'Post',
          id: 'post-1',
          title: 'Home',
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  }));

  const client = createGCClient({
    gcReleaseBufferSize: 1,
    roots: { post: clientRoot('Post'), posts: clientRoot('Post') },
    transport: {
      fetchById,
      fetchList,
    },
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });

  const PostView = view<Post>()({ id: true, title: true });
  const homeRequest = { posts: { list: PostView } };
  const postRequest = { post: { id: 'post-1', view: PostView } };

  const homeRetain = client.retain(homeRequest);
  const firstHome = await client.requestForRender(homeRequest);
  homeRetain.dispose();
  await flushGarbageCollection();

  expect(firstHome.posts.map((post) => post.id)).toEqual(['post-1']);
  expect(fetchList).toHaveBeenCalledTimes(1);

  const postRetain = client.retain(postRequest);
  await client.request(postRequest);
  postRetain.dispose();
  await flushGarbageCollection();

  expect(client.store.getListState('posts')).toBeUndefined();

  const secondHomeRetain = client.retain(homeRequest);
  const secondHome = await client.requestForRender(homeRequest);
  secondHomeRetain.dispose();
  await flushGarbageCollection();

  expect(secondHome.posts.map((post) => post.id)).toEqual(['post-1']);
  expect(fetchList).toHaveBeenCalledTimes(2);
});

test(`'gc' does not notify swept child records while their parent is being released`, async () => {
  type Tag = { __typename: 'Tag'; id: string; name: string };
  type Post = {
    __typename: 'Post';
    id: string;
    tags: Array<Tag>;
    title: string;
  };

  const fetchById = vi.fn(async () => []);
  const fetchList = vi.fn(async () => ({
    items: [
      {
        cursor: undefined,
        node: {
          __typename: 'Post',
          id: 'post-1',
          tags: {
            items: [
              {
                node: {
                  __typename: 'Tag',
                  id: 'tag-1',
                  name: 'normalized-cache',
                },
              },
            ],
          },
          title: 'Launch',
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  }));

  const client = createGCClient({
    gcReleaseBufferSize: 0,
    roots: { posts: clientRoot('Post') },
    transport: {
      fetchById,
      fetchList,
    },
    types: [
      { fields: { tags: { listOf: 'Tag' }, title: 'scalar' }, type: 'Post' },
      { fields: { name: 'scalar' }, type: 'Tag' },
    ],
  });

  const TagView = view<Tag>()({
    id: true,
    name: true,
  });
  const PostView = view<Post>()({
    id: true,
    tags: {
      items: {
        node: TagView,
      },
    },
    title: true,
  });

  const request = { posts: { list: PostView } };
  const retained = client.retain(request);
  await client.request(request);

  const postRef = client.ref('Post', 'post-1', PostView);
  const tagRef = client.ref('Tag', 'tag-1', TagView);
  client.readView(PostView, postRef);
  client.readView(TagView, tagRef);

  const onTagChange = vi.fn(() => {
    client.readView(TagView, tagRef).then(undefined, () => undefined);
  });
  client.store.subscribe(toEntityId('Tag', 'tag-1'), onTagChange);

  retained.dispose();
  await flushGarbageCollection();

  expect(onTagChange).not.toHaveBeenCalled();
  expect(fetchById).not.toHaveBeenCalledWith('Tag', ['tag-1'], expect.any(Set), undefined);
});

test(`'gc' waits for the next route retain before sweeping released buffered operations`, async () => {
  type EventAttendee = { __typename: 'EventAttendee'; id: string; status: string };
  type Event = {
    __typename: 'Event';
    attendees: Array<EventAttendee>;
    id: string;
    name: string;
  };
  type Post = { __typename: 'Post'; id: string; title: string };

  const fetchById = vi.fn(async () => [
    {
      __typename: 'Post',
      id: 'post-1',
      title: 'Detail',
    },
  ]);
  const fetchList = vi.fn(async () => ({
    items: [
      {
        cursor: undefined,
        node: {
          __typename: 'Event',
          attendees: {
            items: [
              {
                node: {
                  __typename: 'EventAttendee',
                  id: 'attendee-1',
                  status: 'going',
                },
              },
            ],
          },
          id: 'event-1',
          name: 'Launch',
        },
      },
    ],
    pagination: { hasNext: false, hasPrevious: false },
  }));

  const client = createGCClient({
    gcReleaseBufferSize: 1,
    roots: { events: clientRoot('Event'), post: clientRoot('Post') },
    transport: {
      fetchById,
      fetchList,
    },
    types: [
      { fields: { attendees: { listOf: 'EventAttendee' }, name: 'scalar' }, type: 'Event' },
      { fields: { status: 'scalar' }, type: 'EventAttendee' },
      { fields: { title: 'scalar' }, type: 'Post' },
    ],
  });

  const EventAttendeeView = view<EventAttendee>()({
    id: true,
    status: true,
  });
  const EventView = view<Event>()({
    attendees: {
      items: {
        node: EventAttendeeView,
      },
    },
    id: true,
    name: true,
  });
  const PostView = view<Post>()({ id: true, title: true });

  const homeRequest = { events: { list: EventView } };
  const detailRequest = { post: { id: 'post-1', view: PostView } };

  const firstHomeRetain = client.retain(homeRequest);
  await client.request(homeRequest);
  firstHomeRetain.dispose();
  await flushGarbageCollection();

  const detailRetain = client.retain(detailRequest);
  await client.request(detailRequest);

  const renderedHome = await client.request(homeRequest);
  detailRetain.dispose();
  const nextHomeRetain = client.retain(homeRequest);
  await flushGarbageCollection();

  const eventSnapshot = client.readView(EventView, renderedHome.events[0]!);
  expect(eventSnapshot.status).toBe('fulfilled');
  const attendeeRef =
    eventSnapshot.status === 'fulfilled'
      ? ((eventSnapshot.value.data as AnyRecord).attendees as { items: Array<{ node: any }> })
          .items[0]?.node
      : undefined;
  expect(client.store.read(toEntityId('EventAttendee', 'attendee-1'))).toMatchObject({
    status: 'going',
  });
  client.readView(EventAttendeeView, attendeeRef!);

  expect(fetchById).not.toHaveBeenCalledWith(
    'EventAttendee',
    ['attendee-1'],
    expect.any(Set),
    undefined,
  );

  nextHomeRetain.dispose();
  await flushGarbageCollection();
});

test(`'gc' tracks root query args as distinct retained roots`, async () => {
  type User = { __typename: 'User'; id: string; name: string };

  const fetchQuery = vi.fn(async (_name, _select, args) => ({
    __typename: 'User',
    id: `user-${String(args?.viewer)}`,
    name: String(args?.viewer),
  }));

  const client = createGCClient({
    gcReleaseBufferSize: 0,
    roots: { viewer: clientRoot('User') },
    transport: {
      async fetchById() {
        return [];
      },
      fetchQuery,
    },
    types: [{ fields: { name: 'scalar' }, type: 'User' }],
  });

  const UserView = view<User>()({ id: true, name: true });
  const requestA = { viewer: { args: { viewer: 'A' }, view: UserView } };
  const requestB = { viewer: { args: { viewer: 'B' }, view: UserView } };

  client.retain(requestA);
  await client.request(requestA);
  await client.request(requestB);
  client.gc();

  expect(client.store.read(toEntityId('User', 'user-A'))).toMatchObject({ name: 'A' });
  expect(client.store.read(toEntityId('User', 'user-B'))).toBeUndefined();
  expect(client.getRequestResult(requestA).viewer).toMatchObject({ id: 'user-A' });
});

test('gc releases completed request handles while retaining buffered operations', async () => {
  type User = { __typename: 'User'; id: string; name: string };
  const Name = view<User>()({ name: true });
  const client = createClient({
    gcReleaseBufferSize: 1,
    roots: { user: clientRoot<User, 'User'>('User') },
    transport: { fetchById: async (_type, ids) => ids.map((id) => ({ id, name: 'Ada' })) },
    types: [{ type: 'User' }],
  });
  const a = { user: { id: '1', view: Name } };
  const b = { user: { id: '2', view: Name } };
  const retainedA = client.retain(a);
  const handleA = client.prepareRequestForRender(a, undefined).promise;
  await handleA;
  retainedA.dispose();
  client.gc();
  expect(client.prepareRequestForRender(a, undefined).promise).toBe(handleA);
  const retainedB = client.retain(b);
  await client.request(b);
  retainedB.dispose();
  client.gc();
  const next = client.prepareRequestForRender(a, undefined).promise;
  expect(next).not.toBe(handleA);
  await next;
});

test('gc preserves pending Suspense handles before a retainer commits', async () => {
  type User = { __typename: 'User'; id: string; name: string };
  const Name = view<User>()({ name: true });
  const pending = Promise.withResolvers<Array<{ id: string; name: string }>>();
  const fetchById = vi.fn(() => pending.promise);
  const client = createClient({
    gcReleaseBufferSize: 0,
    roots: { user: clientRoot<User, 'User'>('User') },
    transport: { fetchById },
    types: [{ type: 'User' }],
  });
  const request = { user: { id: '1', view: Name } };
  const first = client.prepareRequestForRender(request, undefined).promise;
  client.gc();
  expect(client.prepareRequestForRender(request, undefined).promise).toBe(first);
  pending.resolve([{ id: '1', name: 'Ada' }]);
  await first;
  expect(fetchById).toHaveBeenCalledTimes(1);
});

test('gc evicts unretained negative query results and preserves retained ones', async () => {
  type User = { __typename: 'User'; id: string; name: string };
  const Name = view<User>()({ name: true });
  const fetchQuery = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ id: '1', name: 'Ada' });
  const client = createClient({
    gcReleaseBufferSize: 0,
    roots: { user: clientRoot<User | null, 'User'>('User') },
    transport: { fetchById: async () => [], fetchQuery },
    types: [{ type: 'User' }],
  });
  const request = { user: { args: { slug: 'one' }, view: Name } };
  const retained = client.retain(request);
  expect((await client.request(request)).user).toBeNull();
  client.gc();
  expect((await client.request(request)).user).toBeNull();
  expect(fetchQuery).toHaveBeenCalledTimes(1);
  retained.dispose();
  client.gc();
  expect((await client.request(request)).user).toMatchObject({ id: '1' });
  expect(fetchQuery).toHaveBeenCalledTimes(2);
});
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('released request handles do not retain collected list state', () => {
  execFileSync(
    process.execPath,
    [
      '--expose-gc',
      '--no-warnings',
      '--import',
      '@oxc-node/core/register',
      fileURLToPath(new URL('./fixtures/request-retention.ts', import.meta.url)),
    ],
    { timeout: 10_000 },
  );
});

test('retained entities do not keep unused parameterized refs alive', () => {
  execFileSync(
    process.execPath,
    [
      '--expose-gc',
      '--no-warnings',
      '--import',
      '@oxc-node/core/register',
      fileURLToPath(new URL('./fixtures/view-ref-retention.ts', import.meta.url)),
    ],
    { timeout: 10_000 },
  );
});

test('ordinary mutations do not accumulate identity redirects after garbage collection', async () => {
  type User = { __typename: 'User'; id: string; name: string };
  const mutations = { edit: mutation<User, { id: string }, { id: string; name: string }>('User') };
  const roots = {};
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: {
      fetchById: async () => [],
      mutate: vi.fn().mockImplementation(async (_key: string, input: { id: string }) => ({
        ...input,
        name: 'Saved',
      })),
    },
    types: [{ type: 'User' }],
  });
  for (let index = 0; index < 1000; index++) {
    await client.mutations.edit({ input: { id: String(index) } });
  }
  client.gc();
  expect(client.store.dehydrate().records).toHaveLength(0);
  expect(client['optimisticEntityResolutions'].size).toBe(0);
});

for (const kind of ['view', 'fragment', 'cache-only', 'deferred']) {
  test(`optimistic redirects survive live ${kind} refs and are collected after their release`, () => {
    execFileSync(
      process.execPath,
      [
        '--expose-gc',
        '--no-warnings',
        '--import',
        '@oxc-node/core/register',
        fileURLToPath(new URL('./fixtures/optimistic-redirect-retention.ts', import.meta.url)),
        kind,
      ],
      { timeout: 10_000 },
    );
  });
}

for (const reuseId of [false, true]) {
  test(`live optimistic refs follow chained redirects after GC (reuse ID: ${reuseId})`, async () => {
    type User = { __typename: 'User'; id: string; name: string };
    const Name = view<User>()({ name: true });
    const finalId = reuseId ? 'temporary' : 'final';
    const fetchById = vi.fn(async () => [{ id: finalId, name: 'Saved' }]);
    const client = createClient({ roots: {}, transport: { fetchById }, types: [{ type: 'User' }] });
    const ref = client.ref('User', 'temporary', Name);
    client.resolveOptimisticEntity('User:temporary', 'User:intermediate');
    client.resolveOptimisticEntity('User:intermediate', `User:${finalId}`);
    client.gc();
    expect((await client.readView<User, { name: true }, typeof Name>(Name, ref)).data.name).toBe(
      'Saved',
    );
    expect(fetchById).toHaveBeenCalledWith('User', [finalId], new Set(['name']), undefined);
  });
}

test('GC does not cache a sweep interrupted by silent hydration from a subscriber', () => {
  const client = createClient({ types: [{ type: 'User' }] });
  client.store.setList('unused', { ids: [] });
  const stop = client.store.subscribeList('unused', () => {
    client.store.hydrate(
      {
        coverage: [['User:orphan', ['name']]],
        lists: [],
        records: [['User:orphan', { name: 'Orphan' }]],
      },
      'preserve-existing',
      { deferNotifications: true },
    );
  });
  client.gc();
  expect(client.store.read('User:orphan')).toBeDefined();
  client.gc();
  expect(client.store.read('User:orphan')).toBeUndefined();
  stop();
});

const rowView = view<{ __typename: 'Row'; id: string; title: string }>()({ title: true });
const row = (id: string) => ({ row: { id, view: rowView } });
const setupRows = (gcReleaseBufferSize = 1) => {
  const client = createClient({
    gcReleaseBufferSize,
    roots: { row: clientRoot('Row') },
    types: [{ type: 'Row' }],
  });
  const write = (id: string) => client.write('Row', { id, title: id }, new Set(['title']));
  const mount = (id: string) =>
    client
      .observeRequest(row(id), { mode: 'cache-only', retention: 'mounted' })
      .subscribe(() => {});
  return { client, mount, write };
};

test('mounted observers pin data until the last reader leaves without displacing a buffered request', async () => {
  const { client, mount, write } = setupRows();
  write('a');
  client.retain(row('a')).dispose();
  const first = mount('b');
  const second = mount('b');
  write('b');
  first();
  client.gc();
  expect(client.store.read('Row:b')).toBeDefined();
  second();
  await flushGarbageCollection();
  expect(client.store.read('Row:a')).toBeDefined();
  expect(client.store.read('Row:b')).toBeUndefined();
});

test.each([true, false])('a shared ordinary retainer wins (mounted first: %s)', (first) => {
  const { client, mount, write } = setupRows();
  write('a');
  const stop = first ? mount('a') : undefined;
  const hold = client.retain(row('a'));
  const leave = stop ?? mount('a');
  if (first) {
    hold.dispose();
    leave();
  } else {
    leave();
    hold.dispose();
  }
  client.gc();
  expect(client.store.read('Row:a')).toBeDefined();
});

test('a mounted reader cannot promote an older buffered request over a newer release', () => {
  const { client, mount, write } = setupRows();
  write('a');
  client.retain(row('a')).dispose();
  const stop = mount('a');
  write('b');
  client.retain(row('b')).dispose();
  client.gc();
  expect(client.store.read('Row:a')).toBeDefined();
  stop();
  client.gc();
  expect(client.store.read('Row:a')).toBeUndefined();
  expect(client.store.read('Row:b')).toBeDefined();
});

test('mounted releases batch automatic collection without waiting for a buffered eviction', async () => {
  const { client, mount, write } = setupRows(3);
  const gc = vi.spyOn(client, 'gc');
  for (const id of ['1', '2', '3', '4', '5', '6']) {
    write(id);
    mount(id)();
    await flushGarbageCollection();
  }
  expect(gc).toHaveBeenCalledTimes(2);
  expect([...client.store.recordIds()]).toEqual([]);
});

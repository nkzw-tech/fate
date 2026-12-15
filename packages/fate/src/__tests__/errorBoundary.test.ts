import { buildSchema, graphql } from 'graphql';
import { expect, test, vi, expectTypeOf } from 'vite-plus/test';
import { createGraphQLArgumentSchema } from '../codegen/graphql.ts';
import { FieldFailure, projectFields } from '../field-errors.ts';
import {
  alias,
  type EntityOf,
  clientSchema,
  dataView,
  memo,
  defer,
  errorBoundary,
  view,
  viewFor,
  type ViewData,
  type ViewSelection,
  type FieldResult,
  createClient,
  createGraphQLTransport,
  clientRoot,
  clientValueRoot,
  toEntityId,
} from '../index.ts';
import { deserializePlan, serializePlan } from '../persistence-codec.ts';
import { createPersistence } from '../persistence.ts';
import { createRequestDescriptor, getReadKey } from '../request-descriptor.ts';
import { getSelectionPlan } from '../selection.ts';
import type { Transport } from '../transport.ts';
import { memoryStorage } from './persistenceStorage.ts';

type User = {
  __typename: 'User';
  bio: string | null;
  friend: User | null;
  friends: Array<User>;
  id: string;
  name: string;
};
const Strict = view<User>()({ bio: true, name: true });
const Result = view<User>()({ bio: errorBoundary(true), name: true });
const Nullable = view<User>()({ bio: errorBoundary(true, { fallback: null }), name: true });
test('boundaries preserve wire selections and distinguish a legitimate null', () => {
  expectTypeOf<ViewData<User, ViewSelection<typeof Result>>['bio']>().toEqualTypeOf<
    FieldResult<string | null>
  >();
  expectTypeOf<ViewData<User, ViewSelection<typeof Nullable>>['bio']>().toEqualTypeOf<
    string | null
  >();
  const nested = view<User>()({
    friend: errorBoundary({ description: alias('bio', errorBoundary(true)) }),
    name: defer(errorBoundary(true)),
  });
  const plan = getSelectionPlan(nested, null);
  expect([...plan.paths]).toEqual(['friend.description:bio']);
  expect([...plan.boundaries!]).toEqual([
    ['friend', 'result'],
    ['friend.description:bio', 'result'],
  ]);
  expect(plan.deferred).toHaveLength(1);
  expect(getSelectionPlan(Strict, null).boundaries).toBeUndefined();
});

const types = [
  {
    fields: {
      bio: 'scalar',
      friend: { type: 'User' },
      friends: { listOf: 'User' },
      name: 'scalar',
    },
    type: 'User',
  },
] as const;
const user = { __typename: 'User', bio: null, id: 'User-1', name: 'Ada' };
const failure = {
  extensions: { code: 'UNAVAILABLE', private: true },
  message: 'Unavailable',
  path: ['f1', 'bio'],
};
const setup = (
  initial: unknown = { data: { f1: user }, errors: [failure] },
  storage?: ReturnType<typeof memoryStorage>,
) => {
  let response = initial;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(response));
  const onFieldError = vi.fn();
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: { viewer: { type: 'User' } },
    types,
    url: '/graphql',
  });
  const roots = { viewer: clientRoot('User') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    onFieldError,
    persistence: storage && createPersistence({ key: 'viewer', storage }),
    roots,
    transport,
    types,
  });
  return {
    client,
    fetch,
    onFieldError,
    respond: (value: unknown) => {
      response = value;
    },
  };
};
test('GraphQL handles a failed field once, keeps its sibling and recovers after refresh', async () => {
  const { client, fetch, onFieldError, respond } = setup();
  const { viewer } = await client.request({ viewer: { view: Result } });
  const errors = [{ code: 'UNAVAILABLE', message: 'Unavailable', path: ['bio'] }];
  expect((await client.readView(Result, viewer!)).data).toMatchObject({
    bio: { errors, ok: false },
    name: 'Ada',
  });
  const other = await client.request({ viewer: { view: Nullable } });
  expect((await client.readView(Nullable, other.viewer!)).data.bio).toBe(null);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(onFieldError).toHaveBeenCalledExactlyOnceWith(errors[0]);
  respond({ data: { f2: user } });
  await client.request({ viewer: { view: Result } }, { mode: 'network-only' });
  expect((await client.readView(Result, viewer!)).data.bio).toEqual({ ok: true, value: null });
});
test('the closest enclosing boundary includes masked child views', async () => {
  const error = { ...failure, path: ['f1', 'friend', 'bio'] };
  const { client } = setup({
    data: { f1: { ...user, friend: { ...user, id: 'User-2' } } },
    errors: [error],
  });
  const Parent = view<User>()({ friend: errorBoundary(Strict) });
  const { viewer } = await client.request({ viewer: { view: Parent } });
  expect((await client.readView(Parent, viewer!)).data.friend).toMatchObject({
    errors: [{ path: ['friend', 'bio'] }],
    ok: false,
  });
});
test('unrelated errors and lost parents remain request failures', async () => {
  for (const response of [
    { data: { f1: user }, errors: [{ message: 'bad' }] },
    { data: { f1: null }, errors: [failure] },
    { data: { f1: { ...user, name: null } }, errors: [{ ...failure, path: ['f1', 'name'] }] },
  ]) {
    const { client } = setup(response);
    await expect(client.request({ viewer: { view: Result } })).rejects.toThrow();
  }
});

test.each([
  [true, 'cache-first'],
  [false, 'cache-first'],
  [true, 'network-only'],
  [false, 'network-only'],
] as const)(
  'strict and tolerant callers share work, strict first %s, initial mode %s',
  async (strictFirst, mode) => {
    const gate = Promise.withResolvers<Response>();
    const { client, fetch, onFieldError, respond } = setup();
    fetch.mockImplementationOnce(() => gate.promise);
    const strict = { viewer: { view: Strict } };
    const tolerant = { viewer: { view: Result } };
    const first = client.requestForRender(strictFirst ? strict : tolerant, { mode });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const second = client.requestForRender(strictFirst ? tolerant : strict);
    const rejection = expect(strictFirst ? first : second).rejects.toThrow('Unavailable');
    gate.resolve(Response.json({ data: { f1: user }, errors: [failure] }));
    await rejection;
    await (strictFirst ? second : first);
    await expect(client.request(strict)).rejects.toThrow('Unavailable');
    expect(onFieldError).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    respond({ data: { f2: { ...user, bio: 'ok' } } });
    await client.request(tolerant, { mode: 'network-only' });
    const { viewer } = await client.requestForRender(strict);
    expect((await client.readView(Strict, viewer!)).data.bio).toBe('ok');
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

test.each([false, true])(
  'a bounded alias joins a strict view read, aliased owner %s',
  async (aliasedOwner) => {
    const StrictView = aliasedOwner
      ? view<User>()({ about: alias('bio', true), name: true })
      : Strict;
    const Bounded = view<User>()({ description: alias('bio', errorBoundary(true)), name: true });
    const field = aliasedOwner ? 'about' : 'bio';
    const { client, fetch } = setup({
      data: { f1: [{ ...user, [field]: null }] },
      errors: [{ ...failure, path: ['f1', 0, field] }],
    });
    const [strict, bounded] = await Promise.allSettled([
      client.readView(StrictView, client.ref('User', '1', StrictView)),
      client.readView(Bounded, client.ref('User', '1', Bounded)),
    ]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(strict.status).toBe('rejected');
    expect(bounded).toMatchObject({
      status: 'fulfilled',
      value: {
        data: { description: { errors: [{ message: 'Unavailable' }], ok: false }, name: 'Ada' },
      },
    });
  },
);

test.each([true, false])(
  'entity refetches honor both readers, strict first %s',
  async (strictFirst) => {
    const types = [{ refetch: { args: { id: { field: 'id' } }, root: 'lookup' }, type: 'User' }];
    const fetch = vi.fn(async () => Response.json({ data: { f1: user }, errors: [failure] }));
    const client = createClient({
      roots: { secondary: clientRoot('User'), viewer: clientRoot('User') },
      transport: createGraphQLTransport({
        fetch,
        live: false,
        roots: { lookup: { type: 'User' } },
        types,
        url: '/graphql',
      }),
      types,
    });
    client.write('User', { id: '1' }, new Set(['id']));
    const strict = () => client.request({ viewer: { id: '1', view: Strict } });
    const bounded = () => client.request({ secondary: { id: '1', view: Result } });
    const outcomes = await Promise.allSettled(
      strictFirst ? [strict(), bounded()] : [bounded(), strict()],
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(outcomes[strictFirst ? 0 : 1]).toMatchObject({
      reason: { message: 'Unavailable' },
      status: 'rejected',
    });
    expect(outcomes[strictFirst ? 1 : 0].status).toBe('fulfilled');
  },
);

test.each([true, false])('three readers share one fetch, strict first %s', async (strictFirst) => {
  const { client, fetch } = setup();
  const Another = view<User>()({ bio: true, name: true });
  const read = (selection: typeof Result | typeof Strict) =>
    client.request({ viewer: { view: selection } });
  const gate = Promise.withResolvers<Response>();
  fetch.mockImplementationOnce(() => gate.promise);
  const first = read(strictFirst ? Strict : Result);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  const work = Promise.allSettled([first, read(strictFirst ? Result : Strict), read(Another)]);
  gate.resolve(Response.json({ data: { f1: user }, errors: [failure] }));
  const outcomes = await work;
  expect(fetch).toHaveBeenCalledOnce();
  expect(outcomes.map((result) => result.status)).toEqual(
    strictFirst ? ['rejected', 'fulfilled', 'rejected'] : ['fulfilled', 'rejected', 'rejected'],
  );
});

test.each([
  [true, false],
  [false, false],
  [true, true],
] as const)(
  'batched IDs keep their own policies, strict root first %s, joining a strict request %s',
  async (strictFirst, joining) => {
    const good = { ...user, bio: 'ok', id: 'User-2' };
    const { client, fetch } = setup({
      data: { f1: strictFirst ? [good, user] : [user, good] },
      errors: [{ ...failure, path: ['f1', strictFirst ? 1 : 0, 'bio'] }],
    });
    const goodRoot = { strict: alias('viewer', { id: '2', view: Strict }) };
    const bounded = alias('viewer', { id: '1', view: Result });
    const request = strictFirst ? { ...goodRoot, bounded } : { bounded, ...goodRoot };
    const allStrict = { ...goodRoot, bounded: alias('viewer', { id: '1', view: Strict }) };
    const pending = joining && client.request(allStrict);
    const mixed = client.request(request);
    await expect(pending || client.request(allStrict)).rejects.toThrow('Unavailable');
    const { bounded: ref } = await mixed;
    expect((await client.readView(Result, ref)).data.bio).toMatchObject({ ok: false });
    expect(fetch).toHaveBeenCalledOnce();
  },
);

test('compound reads match policies by root even in the opposite order', async () => {
  const { client, fetch } = setup({
    data: { f1: user, f2: { ...user, bio: 'ok', id: 'User-2' } },
    errors: [failure],
  });
  const second = { viewer2: alias('viewer', { args: { id: 2 }, view: Strict }) };
  const strict = { viewer: { view: Strict }, ...second };
  const bounded = { ...second, viewer: { view: Result } };
  const results = await Promise.allSettled([client.request(strict), client.request(bounded)]);
  expect(results.map((result) => result.status)).toEqual(['rejected', 'fulfilled']);
  expect(fetch).toHaveBeenCalledOnce();
  const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
  expect(body.query).not.toContain('f3:');
});

test('SSR preserves failures while disk records omit failed fields and their coverage', async () => {
  const { client } = setup();
  const { viewer } = await client.request({ viewer: { view: Result } });
  const serialized = JSON.stringify(client.dehydrate());
  const state = JSON.parse(serialized);
  const reader = client.createHydrationReader(state);
  expect((await reader.readView(Result, viewer!)).data.bio).toMatchObject({ ok: false });
  const restored = setup();
  restored.client.hydrate(state);
  await expect(restored.client.request({ viewer: { view: Strict } })).rejects.toThrow(
    'Unavailable',
  );
  expect(restored.fetch).not.toHaveBeenCalled();
  const disk = client.readRemotePersistenceRecord(toEntityId('User', '1'))!;
  expect(disk.record).not.toHaveProperty('bio');
  expect(disk.paths).not.toContain('bio');
  expect(disk.record.name).toBe('Ada');
  const plan = getSelectionPlan(Result, null);
  expect(deserializePlan(serializePlan(plan)).boundaries).toEqual(plan.boundaries);
});

test('live subscriptions share the same boundary paths regardless of order or fallback', () => {
  const subscribeById = vi.fn(() => () => {});
  const client = createClient({
    roots: {},
    transport: { fetchById: async () => [], subscribeById, supportsFieldErrors: true },
    types,
  });
  const shared = { name: errorBoundary(true) };
  const A = view<User>()({ bio: errorBoundary(true), ...shared });
  const B = view<User>()({ ...shared, bio: errorBoundary(true, { fallback: null }) });
  const a = client.subscribeLiveView(A, client.ref('User', '1', A));
  const b = client.subscribeLiveView(B, client.ref('User', '1', B));
  expect(subscribeById).toHaveBeenCalledOnce();
  const c = client.subscribeLiveView(Strict, client.ref('User', '1', Strict));
  expect(subscribeById).toHaveBeenCalledTimes(2);
  a();
  b();
  c();
});

test('live field failures update and recover without dropping the subscription', async () => {
  let handlers!: Parameters<NonNullable<Transport['subscribeById']>>[4];
  const onFieldError = vi.fn();
  const onLiveError = vi.fn();
  const client = createClient({
    onFieldError,
    onLiveError,
    roots: {},
    transport: {
      fetchById: async () => [],
      subscribeById: (_type, _id, _select, _args, h) => {
        handlers = h;
        return () => {};
      },
      supportsFieldErrors: true,
    },
    types,
  });
  const ref = client.ref('User', '1', Result);
  const dispose = client.subscribeLiveView(Result, ref);
  handlers.onData({ ...user, id: '1' }, undefined, [{ message: 'Unavailable', path: ['bio'] }]);
  expect((await client.readView(Result, ref)).data.bio).toMatchObject({ ok: false });
  expect(onFieldError).toHaveBeenCalledTimes(1);
  handlers.onData({ id: '1', name: 'New' }, ['name']);
  expect((await client.readView(Result, ref)).data.bio).toMatchObject({ ok: false });
  handlers.onData({ bio: 'Back', id: '1' }, ['bio']);
  expect((await client.readView(Result, ref)).data.bio).toEqual({ ok: true, value: 'Back' });
  expect(onLiveError).not.toHaveBeenCalled();
  handlers.onError?.(Error('disconnected'));
  await Promise.resolve();
  expect(onLiveError).toHaveBeenCalledTimes(1);
  expect((await client.readView(Result, ref)).data.bio).toEqual({ ok: true, value: 'Back' });
  dispose();
});

test('a deferred relationship catches a failed field in a mapped by-ID read', async () => {
  const transport = createGraphQLTransport({
    byId: { User: { field: 'user' } },
    fetch: async () =>
      Response.json({
        data: { f1: { friend: { ...user, id: 'User-2' }, id: 'User-1' } },
        errors: [{ ...failure, path: ['f1', 'friend', 'bio'] }],
      }),
    live: false,
    types,
    url: '/graphql',
  });
  const client = createClient({ roots: {}, transport, types });
  const Parent = view<User>()({ friend: defer(errorBoundary(Strict)), name: true });
  client.write('User', { id: '1', name: 'Ada' }, new Set(['name']));
  const { data } = await client.readView(Parent, client.ref('User', '1', Parent));
  expect((await client.readDeferred(data.friend)).data).toMatchObject({
    errors: [{ message: 'Unavailable' }],
    ok: false,
  });
});

const people = { items: { node: errorBoundary(Strict) } };
const peopleResponse = {
  edges: [{ node: { ...user, id: '2' } }, { node: { ...user, bio: 'OK', id: '3' } }],
};
test('connection boundaries isolate a failed node and recover on a later write', async () => {
  const Viewer = view<User>()({ friends: people });
  const { client } = setup({
    data: { f1: { ...user, friends: peopleResponse } },
    errors: [{ ...failure, path: ['f1', 'friends', 'edges', 0, 'node', 'bio'] }],
  });
  const { viewer } = await client.request({ viewer: { view: Viewer } });
  const read = async () =>
    (await client.readView(Viewer, viewer!)).data.friends.items.map(({ node }) => node);
  expect(await read()).toMatchObject([{ ok: false }, { ok: true, value: { id: '3' } }]);
  client.write('User', { ...user, bio: 'recovered', id: '2' }, new Set(['bio']));
  expect(await read()).toMatchObject([
    { ok: true, value: { id: '2' } },
    { ok: true, value: { id: '3' } },
  ]);
});
test('a failed row outside the selected window stays invisible to strict and bounded readers', async () => {
  const { client, fetch } = setup({
    data: { f1: { ...user, friends: { edges: [...peopleResponse.edges].reverse() } } },
    errors: [{ ...failure, path: ['f1', 'friends', 'edges', 1, 'node', 'bio'] }],
  });
  const Large = view<User>()({ friends: { ...people, args: { first: 2 } } });
  const first = { args: { first: 1 }, items: { node: Strict } };
  const Small = view<User>()({ friends: first });
  const Bounded = view<User>()({ friends: errorBoundary(first) });
  await client.request({ viewer: { view: Large } });
  const { viewer } = await client.request({ viewer: { view: Bounded } });
  expect((await client.readView(Bounded, viewer!)).data.friends).toMatchObject({
    ok: true,
    value: { items: [{ node: { id: '3' } }] },
  });
  await client.request({ viewer: { view: Small } });
  expect(fetch).toHaveBeenCalledOnce();
});

test.each([true, false])(
  'a row boundary catches errors that bubbled past a field boundary, root %s',
  async (root) => {
    const Row = view<User>()({ friend: { bio: errorBoundary(true) } });
    const selection = { items: { node: errorBoundary(Row) } };
    const Viewer = view<User>()({ friends: selection });
    const friends = { edges: [{ node: { ...user, friend: null, id: 'User-2' } }] };
    const path = [...(root ? [] : ['friends']), 'edges', 0, 'node', 'friend', 'bio'];
    const { client } = setup({
      data: { f1: root ? friends : { ...user, friends } },
      errors: [{ ...failure, path: ['f1', ...path] }],
    });
    const connection = root
      ? (await client.request({ viewer: { list: selection } })).viewer
      : (
          await client.readView(
            Viewer,
            (await client.request({ viewer: { view: Viewer } })).viewer!,
          )
        ).data.friends;
    expect(connection!.items[0].node).toMatchObject({ errors: [{ path }], ok: false });
  },
);

test('a root connection wraps each node independently', async () => {
  const { client } = setup({
    data: { f1: peopleResponse },
    errors: [{ ...failure, path: ['f1', 'edges', 0, 'node', 'bio'] }],
  });
  const { viewer } = await client.request({ viewer: { list: people } });
  expect(viewer!.items).toMatchObject([
    { node: { ok: false } },
    { node: { ok: true, value: { id: '3' } } },
  ]);
});

test('a restart refetches a persisted selection after a field failed', async () => {
  const storage = memoryStorage();
  const first = setup(undefined, storage);
  const request = { viewer: { view: Result } };
  try {
    await first.client.request(request, { persist: { maxAge: 60_000 } });
    await first.client.persistence!.flush();
  } finally {
    first.client.persistence!.dispose();
  }
  const second = setup({ data: { f1: { ...user, bio: 'OK' } } }, storage);
  try {
    const { viewer } = await second.client.request(request);
    expect((await second.client.readView(Result, viewer!)).data.bio).toEqual({
      ok: true,
      value: 'OK',
    });
    expect(second.fetch).toHaveBeenCalledTimes(1);
  } finally {
    second.client.persistence!.dispose();
  }
});

const readKey = (request: Parameters<typeof createRequestDescriptor>[0]) =>
  getReadKey(createRequestDescriptor(request, () => 'User'));

test('shared read keys preserve the root, arguments, selected fields and ordered IDs', () => {
  const query = readKey({ viewer: { args: { id: 1 }, view: Strict } });
  expect(readKey({ viewer: { args: { id: 1 }, view: Result } })).toBe(query);
  expect(readKey({ viewer: { args: { id: '1' }, view: Result } })).not.toBe(query);
  expect(readKey({ viewer: alias('author', { args: { id: 1 }, view: Result }) })).not.toBe(query);
  expect(
    readKey({ viewer: { args: { id: 1 }, view: view<User>()({ bio: errorBoundary(true) }) } }),
  ).not.toBe(query);
  expect(readKey({ viewer: { args: { first: 1 }, list: Strict } })).not.toBe(
    readKey({ viewer: { args: { first: 2 }, list: Result } }),
  );
  expect(readKey({ viewer: { ids: [1, 2], view: Strict } })).not.toBe(
    readKey({ viewer: { ids: [2, 1], view: Result } }),
  );
});

test('shared read keys delimit arbitrary IDs, paths and request names', () => {
  const notes = { ids: ['a', 'b'], view: Strict };
  const combined = { ids: ['["a","b"]'], view: Strict };
  expect(readKey({ notes })).not.toBe(readKey({ notes: combined }));
  const viewer = { id: '1:2:full', view: Strict };
  expect(readKey({ notes, viewer })).toBe(readKey({ notes, viewer }));
  expect(readKey({ notes, viewer })).not.toBe(
    readKey({ notes, 'viewer:1': { ...viewer, id: '2:full' } }),
  );
  expect(readKey({ data: { value: { 'a,b': true } } })).not.toBe(
    readKey({ data: { value: { a: true, b: true } } }),
  );
});

test('reader keys depend on boundary paths and modes, independent of field order', () => {
  const { client } = setup();
  const bio = errorBoundary(true);
  const name = errorBoundary(true, { fallback: null });
  const fields = { bio };
  const key = client.getRequestKey({ viewer: { value: { ...fields, name } } });
  expect(client.getRequestKey({ viewer: { value: { name, ...fields } } })).toBe(key);
  expect(client.getRequestKey({ viewer: { value: { bio, name: errorBoundary(true) } } })).not.toBe(
    key,
  );
  expect(client.getRequestKey({ viewer: { value: { bio, name: true } } })).not.toBe(key);
});

test('embedded arrays project field results independently for each element', async () => {
  type Viewer = User & { profiles: Array<{ __typename: 'Profile'; bio: string | null }> };
  const types = [
    { fields: { profiles: { embedded: 'Profile' } }, type: 'User' },
    { fields: { bio: 'scalar' }, type: 'Profile' },
  ] as const;
  const client = createClient({
    roots: { viewer: clientRoot<Viewer, 'User'>('User') },
    transport: createGraphQLTransport({
      fetch: async () =>
        Response.json({
          data: { f1: { ...user, profiles: [{ bio: 'ok' }, { bio: null }] } },
          errors: [{ ...failure, path: ['f1', 'profiles', 1, 'bio'] }],
        }),
      live: false,
      roots: { viewer: { type: 'User' } },
      types,
      url: '/graphql',
    }),
    types,
  });
  const Profiles = view<Viewer>()({ profiles: { bio: errorBoundary(true) } });
  const { viewer } = await client.request({ viewer: { view: Profiles } });
  const { data } = await client.readView(Profiles, viewer);
  expect(data.profiles).toMatchObject([
    { bio: { ok: true, value: 'ok' } },
    { bio: { errors: [{ path: ['profiles', 1, 'bio'] }], ok: false } },
  ]);
});

test('projecting a value leaves an opaque array named items untouched', async () => {
  const items = Object.freeze([{ node: { name: 'opaque' } }]);
  const roots = { profile: clientValueRoot<{ items: typeof items; name: string }>() };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: {
      fetchById: async () => [],
      fetchQuery: async () => ({ items, name: 'Ada' }),
      supportsFieldErrors: true,
    },
    types: [],
  });
  const { profile } = await client.request({
    profile: { value: { items: true, name: errorBoundary(true) } },
  });
  expect(profile.name).toEqual({ ok: true, value: 'Ada' });
  expect(profile.items).toBe(items);
  const { profile: summary } = await client.request({
    profile: { value: { name: errorBoundary(true) } },
  });
  expect(summary.name).toEqual({ ok: true, value: 'Ada' });
});

test('raw connection results scope failures to each node and its nested boundaries', () => {
  const node = errorBoundary({ bio: true, name: errorBoundary(true, { fallback: null }) });
  const plan = getSelectionPlan(view<User>()({ friends: { items: { node } } }), null);
  const errors = [{ message: 'unavailable', path: ['friends', 'items', 0, 'node', 'bio'] }];
  const failed = new FieldFailure(errors);
  const items = [
    { cursor: 'a', node: { bio: failed, name: 'Ada' } },
    { cursor: 'b', node: { bio: 'OK', name: failed } },
  ];
  expect(projectFields({ friends: { items } }, plan)).toEqual({
    friends: {
      items: [
        { cursor: 'a', node: { errors, ok: false } },
        { cursor: 'b', node: { ok: true, value: { bio: 'OK', name: null } } },
      ],
    },
  });
  expect(items[0].node.bio).toBe(failed);
});

test('strict value observers report cached field failures and recover on a successful write', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ data: { f1: { bio: null } }, errors: [failure] }))
    .mockResolvedValueOnce(Response.json({ data: { f2: { bio: 'ok' } } }));
  const client = createClient({
    roots: { profile: clientValueRoot<{ bio: string }>() },
    transport: createGraphQLTransport({
      fetch,
      live: false,
      roots: { profile: { embedded: true, type: 'User' } },
      types,
      url: '/graphql',
    }),
    types: [],
  });
  const observer = client.observeRequest(
    { profile: { value: { bio: true } } },
    { mode: 'cache-only' },
  );
  const notify = vi.fn();
  const stop = observer.subscribe(notify);
  try {
    const request = { profile: { value: { bio: errorBoundary(true) } } };
    await client.request(request);
    const failed = observer.getSnapshot();
    expect(failed).toMatchObject({
      data: undefined,
      error: { message: 'Unavailable' },
      status: 'error',
    });
    expect(observer.getSnapshot()).toBe(failed);
    await client.request(request, { mode: 'network-only' });
    expect(observer.getSnapshot()).toMatchObject({
      data: { profile: { bio: 'ok' } },
      error: undefined,
      status: 'ready',
    });
    expect(notify).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

test('value roots share raw data across different boundary modes', async () => {
  const roots = { profile: clientValueRoot<{ bio: string | null; name: string }>() };
  const fetch = vi.fn(async () =>
    Response.json({ data: { f1: { bio: null, name: 'Ada' } }, errors: [failure] }),
  );
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: createGraphQLTransport({
      fetch,
      live: false,
      roots: { profile: { embedded: true, type: 'User' } },
      types,
      url: '/graphql',
    }),
    types: [],
  });
  const { profile } = await client.request({
    profile: { value: { bio: errorBoundary(true), name: true } },
  });
  expectTypeOf(profile.bio).toEqualTypeOf<FieldResult<string | null>>();
  expect(profile).toMatchObject({ bio: { ok: false }, name: 'Ada' });
  await expect(client.request({ profile: { value: { bio: true, name: true } } })).rejects.toThrow(
    'Unavailable',
  );
  await expect(
    client.request({
      profile: { value: { bio: errorBoundary(true, { fallback: null }), name: true } },
    }),
  ).resolves.toEqual({ profile: { bio: null, name: 'Ada' } });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('two overlapping policies evaluate a shared response independently', async () => {
  const { client, fetch } = setup();
  const other = view<User>()({ bio: true, name: errorBoundary(true) });
  const [strict, tolerant] = await Promise.allSettled([
    client.request({ viewer: { view: other } }),
    client.request({ viewer: { view: Result } }),
  ]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(strict.status).toBe('rejected');
  expect(tolerant.status).toBe('fulfilled');
});
test('an inner boundary handles its own failure when its parent also has one', async () => {
  const Parent = view<User>()({ friend: errorBoundary({ bio: errorBoundary(true), name: true }) });
  const { client } = setup({
    data: { f1: { ...user, friend: { ...user, id: 'User-2' } } },
    errors: [{ ...failure, path: ['f1', 'friend', 'bio'] }],
  });
  const { viewer } = await client.request({ viewer: { view: Parent } });
  expect((await client.readView(Parent, viewer!)).data.friend).toMatchObject({
    ok: true,
    value: { bio: { ok: false }, name: 'Ada' },
  });
});
test('GraphQL errors on shared union fields follow generated aliases', async () => {
  type Item = User | { __typename: 'Article'; bio: string; id: string };
  const schema = buildSchema(`
    type Query { feed: Item! }
    union Item = User | Article
    type User { id: ID!, bio: String }
    type Article { id: ID!, bio: String! }
  `);
  const types = [
    { type: 'User' },
    { type: 'Article' },
    { possibleTypes: ['User', 'Article'], type: 'Item' },
  ];
  const Feed = view<Item>()({ bio: errorBoundary(true) });
  const roots = { feed: clientRoot<Item, 'Item'>('Item') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: createGraphQLTransport({
      fetch: async (_, init) =>
        Response.json(
          await graphql({
            rootValue: {
              feed: {
                __typename: 'User',
                bio: () => {
                  throw Error('hidden');
                },
                id: 'User-1',
              },
            },
            schema,
            source: JSON.parse(String(init?.body)).query,
          }),
        ),
      live: false,
      roots: { feed: { type: 'Item' } },
      schema: createGraphQLArgumentSchema(schema),
      types,
      url: '/graphql',
    }),
    types,
  });
  const { feed } = await client.request({ feed: { view: Feed } });
  expect((await client.readView(Feed, feed)).data.bio).toEqual({
    errors: [{ message: 'hidden', path: ['bio'] }],
    ok: false,
  });
});
test('union branch errors use the field name seen by the reader', async () => {
  type FeedItem = User | { __typename: 'Article'; id: string; title: string };
  const types = [
    { type: 'User' },
    { type: 'Article' },
    { possibleTypes: ['User', 'Article'], type: 'FeedItem' },
  ];
  const FeedView = view<FeedItem>()({ ...viewFor('User', Result) });
  const roots = { feed: clientRoot<FeedItem, 'FeedItem'>('FeedItem') };
  const fetch = vi.fn(async () =>
    Response.json({
      data: {
        f1: {
          __typename: 'User',
          fate_type_4_User_bio: null,
          fate_type_4_User_name: 'Ada',
          id: 'User-1',
        },
      },
      errors: [{ ...failure, path: ['f1', 'fate_type_4_User_bio'] }],
    }),
  );
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: createGraphQLTransport({
      fetch,
      live: false,
      roots: { feed: { type: 'FeedItem' } },
      types,
      url: '/graphql',
    }),
    types,
  });
  const { feed } = await client.request({ feed: { view: FeedView } });
  if (feed.__typename !== 'User') {
    throw Error('unexpected item');
  }
  const { data } = await client.readView(Result, feed);
  expect(data.bio).toMatchObject({ errors: [{ path: ['bio'] }], ok: false });
});

const bubbledResponse = (field: string) => ({
  data: { f1: { ...user, friend: null } },
  errors: [{ ...failure, path: ['f1', 'friend', field] }],
});

test('a nullable GraphQL edge node bubbles a non-null field failure to its connection', async () => {
  const schema = buildSchema(`
    type Query { viewer: User! }
    type User { id: ID!, name: String!, bio: String!, friends: Connection! }
    type Connection { edges: [Edge!]!, pageInfo: PageInfo! }
    type Edge { node: User, cursor: String! }
    type PageInfo { hasNextPage: Boolean!, hasPreviousPage: Boolean!, startCursor: String, endCursor: String }
  `);
  const { client, fetch } = setup();
  const node = {
    ...user,
    bio: () => {
      throw Error('Unavailable');
    },
    id: 'User-2',
  };
  const friends = {
    edges: [{ cursor: '1', node }],
    pageInfo: { hasNextPage: false, hasPreviousPage: false },
  };
  fetch.mockImplementation(async (_, init) =>
    Response.json(
      await graphql({
        rootValue: { viewer: { ...user, friends } },
        schema,
        source: JSON.parse(String(init?.body)).query,
      }),
    ),
  );
  const Viewer = view<User>()({ friends: errorBoundary({ items: { node: Strict } }), name: true });
  const { viewer } = await client.request({ viewer: { view: Viewer } });
  expect((await client.readView(Viewer, viewer!)).data).toMatchObject({
    friends: { errors: [{ path: ['friends', 'edges', 0, 'node', 'bio'] }], ok: false },
    name: 'Ada',
  });
  const Inside = view<User>()({ friends: { items: { node: Result } } });
  await expect(
    client.request({ viewer: { view: Inside } }, { mode: 'network-only' }),
  ).rejects.toThrow('Unavailable');
});

test('null propagation requires a matching selection and a surviving boundary', async () => {
  const Parent = view<User>()({ friend: errorBoundary(Strict) });
  const { client } = setup(bubbledResponse('bio'));
  const { viewer } = await client.request({ viewer: { view: Parent } });
  expect((await client.readView(Parent, viewer!)).data.friend).toMatchObject({
    errors: [{ path: ['friend', 'bio'] }],
    ok: false,
  });
  const Inside = view<User>()({ friend: Result });
  await expect(
    setup(bubbledResponse('bio')).client.request({ viewer: { view: Inside } }),
  ).rejects.toThrow('Unavailable');
  for (const field of ['unexpected', 'id', '__typename']) {
    const { client, onFieldError } = setup(bubbledResponse(field));
    await expect(client.request({ viewer: { view: Parent } })).rejects.toThrow('Unavailable');
    expect(onFieldError).not.toHaveBeenCalled();
  }
});

test.each([true, false])(
  'a missing view can join a by-ID read with the opposite policy, strict first %s',
  async (strictFirst) => {
    const { client, fetch } = setup({
      data: { f1: [user] },
      errors: [{ ...failure, path: ['f1', 0, 'bio'] }],
    });
    const strict = () => client.readView(Strict, client.ref('User', '1', Strict));
    const tolerant = () => client.readView(Result, client.ref('User', '1', Result));
    const results = await Promise.allSettled(
      strictFirst ? [strict(), tolerant()] : [tolerant(), strict()],
    );
    expect(results[strictFirst ? 0 : 1]).toMatchObject({
      reason: { message: 'Unavailable' },
      status: 'rejected',
    });
    expect(results[strictFirst ? 1 : 0]).toMatchObject({
      status: 'fulfilled',
      value: { data: { bio: { ok: false }, name: 'Ada' } },
    });
    expect(fetch).toHaveBeenCalledOnce();
  },
);

test.each(['cache-first', 'network-only', 'stale-while-revalidate'] as const)(
  'a rejected render read recovers after a bounded refresh in %s mode',
  async (mode) => {
    const { client, fetch, respond } = setup();
    const strict = { viewer: { view: Strict } };
    const bounded = { viewer: { view: Result } };
    const first = client.requestForRender(strict, { mode });
    const shared = client.request(bounded, { mode });
    await expect(first).rejects.toThrow('Unavailable');
    await shared;
    expect(client.requestForRender(strict, { mode })).toBe(first);

    respond({ data: { f2: { ...user, bio: 'restored' } } });
    await client.request(bounded, { mode: 'network-only' });
    respond({ data: { f3: { ...user, bio: 'fresh' } } });
    const { promise } = client.prepareRequestForRender(strict, { mode });
    const { viewer } = await promise;
    await promise.revalidation;
    expect((await client.readView(Strict, viewer!)).data.bio).toBe(
      mode === 'cache-first' ? 'restored' : 'fresh',
    );
    expect(fetch).toHaveBeenCalledTimes(mode === 'cache-first' ? 2 : 3);
  },
);

test('a strict stale-while-revalidate reader rejects a failed shared refresh', async () => {
  const { client, respond } = setup({ data: { f1: { ...user, bio: 'previous' } } });
  await client.request({ viewer: { view: Strict } });
  respond({ data: { f2: user }, errors: [{ ...failure, path: ['f2', 'bio'] }] });
  const strict = client.prepareRequestForRender(
    { viewer: { view: Strict } },
    { mode: 'stale-while-revalidate' },
  );
  const bounded = client.request({ viewer: { view: Result } }, { mode: 'network-only' });
  await strict.promise;
  await bounded;
  await expect(strict.promise.revalidation).rejects.toThrow('Unavailable');
});

test('a strict request waits for fresh data when its stale field failed', async () => {
  const { client, respond } = setup();
  await client.request({ viewer: { view: Result } });
  respond({ data: { f2: { ...user, bio: 'restored' } } });
  const { viewer } = await client.request(
    { viewer: { view: Strict } },
    { mode: 'stale-while-revalidate' },
  );
  expect((await client.readView(Strict, viewer!)).data.bio).toBe('restored');
});

const local = clientSchema({
  typeExtensions: {
    User: {
      defaults: () => ({}),
      view: dataView<User>('User')({
        label: memo({ resolve: (_user, { bio }) => String(bio), select: { bio: true } }),
      }),
    },
  },
});

test('client extensions keep a failed relationship distinct from a record', async () => {
  const Parent = view<User>()({ friend: errorBoundary(Strict) });
  const { client } = setup({
    data: { f1: { ...user, friend: null } },
    errors: [{ ...failure, path: ['f1', 'friend'] }],
  });
  client.registerClientSchema(local);
  const { viewer } = await client.request({ viewer: { view: Parent } });
  expect((await client.readView(Parent, viewer!)).data.friend).toMatchObject({ ok: false });
});

test('computed boundaries catch failed dependencies and recover when they change', async () => {
  const { client } = setup();
  client.registerClientSchema(local);
  const Both = view<User & { label: string }>()({
    bio: errorBoundary(true),
    label: errorBoundary(true),
  });
  const { viewer } = await client.request({ viewer: { view: Both } });
  const failed = { errors: [{ path: ['bio'] }], ok: false };
  expect((await client.readView(Both, viewer!)).data).toMatchObject({ bio: failed, label: failed });

  const Label = view<User & { label: string }>()({
    label: errorBoundary(true, { fallback: null }),
  });
  const read = async () =>
    (await client.readView(Label, client.ref('User', '1', Label))).data.label;
  expect(await read()).toBeNull();
  client.write('User', { bio: 'restored', id: '1' }, new Set(['bio']));
  expect(await read()).toBe('restored');
});

test('a composed boundary observes implicit computed dependencies and their recovery', async () => {
  const { client } = setup({
    data: { f1: { ...user, friend: { ...user, id: 'User-2' } } },
    errors: [{ ...failure, path: ['f1', 'friend', 'bio'] }],
  });
  client.registerClientSchema(local);
  const Label = view<User & { label: string }>()({ label: true });
  const Parent = view<User>()({ friend: errorBoundary(Label) });
  const { viewer } = await client.request({ viewer: { view: Parent } });
  const read = async () => (await client.readView(Parent, viewer!)).data.friend;
  expect(await read()).toMatchObject({ errors: [{ path: ['friend', 'bio'] }], ok: false });
  client.write('User', { bio: 'restored', id: '2' }, new Set(['bio']));
  expect(await read()).toMatchObject({ ok: true, value: { id: '2' } });
});

test('row boundaries catch implicit computed dependencies', async () => {
  const { client } = setup({
    data: { f1: peopleResponse },
    errors: [{ ...failure, path: ['f1', 'edges', 0, 'node', 'bio'] }],
  });
  client.registerClientSchema(local);
  const Label = view<User & { label: string }>()({ label: true });
  const { viewer } = await client.request({
    viewer: { list: { items: { node: errorBoundary(Label) } } },
  });
  expect(viewer.items.map(({ node }) => node)).toMatchObject([{ ok: false }, { ok: true }]);
});

test('a computed boundary includes its implicit remote dependencies', async () => {
  const { client } = setup();
  client.registerClientSchema(local);
  const Label = view<User & { label: string }>()({ label: errorBoundary(true) });
  const { viewer } = await client.request({ viewer: { view: Label } });
  expect((await client.readView(Label, viewer!)).data.label).toMatchObject({
    errors: [{ path: ['bio'] }],
    ok: false,
  });
});

test('a computed boundary does not cover a separately selected strict dependency', async () => {
  const { client } = setup();
  client.registerClientSchema(local);
  const Label = view<User & { label: string }>()({ bio: true, label: errorBoundary(true) });
  await expect(client.request({ viewer: { view: Label } })).rejects.toThrow('Unavailable');
});

test('a strict computed request rejects a cached failure before returning a ref', async () => {
  const { client, fetch } = setup();
  client.registerClientSchema(local);
  await client.request({ viewer: { view: Result } });
  const Label = view<User & { label: string }>()({ label: true });
  await expect(client.request({ viewer: { view: Label } })).rejects.toThrow('Unavailable');
  expect(fetch).toHaveBeenCalledOnce();
});

test('a boundary on a dependency does not make a strict computation tolerant', async () => {
  const { client } = setup();
  client.registerClientSchema(local);
  const Label = view<User & { label: string }>()({ bio: errorBoundary(true), label: true });
  await expect(client.request({ viewer: { view: Label } })).rejects.toThrow('Unavailable');
});

test('stale computed requests wait for a failed dependency to recover', async () => {
  const { client, respond } = setup();
  client.registerClientSchema(local);
  await client.request({ viewer: { view: Result } });
  const Label = view<User & { label: string }>()({ label: true });
  respond({ data: { f2: { ...user, bio: 'restored' } } });
  const { viewer } = await client.request(
    { viewer: { view: Label } },
    { mode: 'stale-while-revalidate' },
  );
  expect((await client.readView(Label, viewer!)).data.label).toBe('restored');
});

test('computed fields never receive an internal failure marker as data', async () => {
  const { client } = setup();
  client.registerClientSchema(local);
  await client.request({ viewer: { view: Result } });
  const Label = view<User & { label: string }>()({ label: true });
  await expect(
    async () => await client.readView(Label, client.ref('User', '1', Label)),
  ).rejects.toThrow('Unavailable');
});

test('a failed refresh cannot resurrect an older field from persistent storage', async () => {
  const storage = memoryStorage();
  const first = setup({ data: { f1: { ...user, bio: 'old' } } }, storage);
  const request = { viewer: { view: Result } };
  const persist = { maxAge: 60_000 };
  try {
    await first.client.request(request, { persist });
    await first.client.persistence!.flush();
    first.respond({ data: { f2: user }, errors: [{ ...failure, path: ['f2', 'bio'] }] });
    await first.client.request(request, { mode: 'network-only', persist });
    await first.client.persistence!.flush();
  } finally {
    first.client.persistence!.dispose();
  }
  const next = setup({ data: { f1: { ...user, bio: 'new' } } }, storage);
  try {
    const { viewer } = await next.client.request(request);
    expect((await next.client.readView(Result, viewer!)).data.bio).toEqual({
      ok: true,
      value: 'new',
    });
  } finally {
    next.client.persistence!.dispose();
  }
});

test('a deferred client relationship scopes the boundary to its remote fetch', async () => {
  const client = createClient({
    transport: createGraphQLTransport({
      fetch: async () =>
        Response.json({ data: { f1: [user] }, errors: [{ ...failure, path: ['f1', 0, 'bio'] }] }),
      live: false,
      types,
      url: '/graphql',
    }),
    types: [...types, { type: 'Page' }],
  }).registerClientSchema(
    clientSchema({
      typeExtensions: {
        Page: {
          defaults: () => ({ selected: { id: '1' } }),
          view: dataView<{ selected: User }>('Page')({
            selected: dataView<User>('User')({ bio: true, id: true }),
          }),
        },
      },
    }),
  );
  client.write('Page', { id: 'p' }, new Set(['id']));
  const Page = view<EntityOf<typeof client, 'Page'>>()({
    selected: defer({ bio: errorBoundary(true) }),
  });
  const { data } = await client.readView(Page, client.ref('Page', 'p', Page));
  expect((await client.readDeferred(data.selected)).data.bio).toMatchObject({ ok: false });
});

test('an eagerly fetched deferred field keeps its error boundary when opened', async () => {
  const { client, fetch } = setup();
  const Profile = view<User>()({ bio: defer(errorBoundary(true)), name: true });
  const { viewer } = await client.request({ viewer: { view: Profile } }, { deferred: 'include' });
  const { data } = await client.readView(Profile, viewer!);
  expect(data.name).toBe('Ada');
  expect((await client.readDeferred(data.bio)).data).toEqual({
    errors: [{ code: 'UNAVAILABLE', message: 'Unavailable', path: ['bio'] }],
    ok: false,
  });
  expect(fetch).toHaveBeenCalledOnce();
});

test('a recent timestamp cannot hide a field failure written by another request', async () => {
  const { client, fetch, respond } = setup({ data: { f1: user } });
  const request = { viewer: { view: Strict } };
  const options = { mode: { staleAfter: 60_000 } };
  await client.request(request, options);
  respond({ data: { f2: user }, errors: [{ ...failure, path: ['f2', 'bio'] }] });
  await client.request({ viewer: { view: Result } }, { mode: 'network-only' });
  respond({ data: { f3: { ...user, bio: 'restored' } } });
  const { viewer } = await client.request(request, options);
  expect((await client.readView(Strict, viewer!)).data.bio).toBe('restored');
  expect(fetch).toHaveBeenCalledTimes(3);
});

test('different readers joining a full fetch share its freshness', async () => {
  const storage = memoryStorage();
  const { client, fetch } = setup({ data: { f1: user } }, storage);
  const options = { mode: { staleAfter: 60_000 } };
  const bounded = { viewer: { view: Result } };
  await Promise.all([
    client.request({ viewer: { view: Strict } }, options),
    client.request(bounded, options),
  ]);
  const read = client.request(bounded, options);
  await read;
  await read.revalidation;
  expect(fetch).toHaveBeenCalledOnce();
  await client.persistence!.flush();
  client.persistence!.dispose();
  const next = setup({ data: { f1: user } }, storage);
  const restored = next.client.request(bounded, options);
  await restored;
  await restored.revalidation;
  next.client.persistence!.dispose();
  expect(next.fetch).not.toHaveBeenCalled();
});

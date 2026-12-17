import { expect, test, vi, expectTypeOf } from 'vite-plus/test';
import { dataView, list, memo, resolver } from '../data-view.ts';
import { createMutationIdempotency, type MutationReceipt } from '../idempotency.ts';
import {
  alias,
  clientRoot,
  createClient,
  createHTTPTransport,
  errorBoundary,
  view,
  viewFor,
  createGraphQLTransport,
  mutation,
  valueMutation,
  toEntityId,
  type FieldResult,
} from '../index.ts';
import { createPersistence } from '../persistence.ts';
import {
  createFateServer,
  createNestedSourcePlan,
  partial,
  resolveSourceById,
  type SourceInput,
} from '../server.ts';
import { createViewPlan } from '../server/dataView.ts';
import { createSourceRegistry } from '../server/executor.ts';
import type { SourceDefinition } from '../server/source.ts';
import { singleSource } from './fixtures/single-source.ts';
import { memoryStorage } from './persistenceStorage.ts';

const UserView = view<{ __typename: 'User'; id: string; name: string }>()({
  name: errorBoundary(true),
});
const roots = { viewer: clientRoot('User') };
const types = [{ type: 'User' }];
const errors = [{ message: 'Name unavailable', path: ['name'] }];
const response = () => {
  const extra = { ...errors[0], private: 'hidden' };
  return partial({ id: '1', name: null }, [extra]);
};
const setup = () => {
  const server = createFateServer({
    queries: { viewer: { resolve: response } },
    roots: {},
    sources: {
      getSource: () => {
        throw Error('unexpected source');
      },
      registry: new Map(),
    },
  });
  const fetch = vi.fn(async (_url: string | Request | URL, init?: RequestInit) =>
    server.handleRequest(new Request('http://localhost/fate', init)),
  );
  const transport = createHTTPTransport({ fetch, live: false, url: '/fate' });
  return { client: createClient({ roots, transport, types }), fetch, transport };
};
test('native queries return partial data only to a boundary', async () => {
  const { client, transport } = setup();
  await expect(transport.fetchQuery!('viewer', new Set(['name']))).rejects.toThrow(
    'Name unavailable',
  );
  const { viewer } = await client.request({ viewer: { view: UserView } });
  expect((await client.readView(UserView, viewer!)).data.name).toEqual({ errors, ok: false });
});
test('rejects unsupported transports before dispatch', () => {
  const fetchById = vi.fn();
  const client = createClient({ roots, transport: { fetchById }, types });
  expect(() => client.request({ viewer: { view: UserView } })).toThrow(
    'does not support field errors',
  );
  expect(fetchById).not.toHaveBeenCalled();
});

type API = { save: { input: { id: string }; output: User } };
type User = { __typename: 'User'; id: string; name: string; status: string };
const mutations = { save: mutation<User, { id: string }, User>('User') };
const Saved = view<User>()({ name: errorBoundary(true), status: true });
test.each(['native', 'graphql'])(
  'a committed %s mutation keeps its successful fields and projects its action result',
  async (kind) => {
    const user = { __typename: 'User', id: '1', name: null, status: 'saved' };
    const server = createFateServer({
      mutations: { save: { resolve: () => partial(user, errors), type: 'User' } },
      roots: {},
      sources: {
        getSource: () => {
          throw Error('unexpected source');
        },
        registry: new Map(),
      },
    });
    const transport =
      kind === 'native'
        ? createHTTPTransport<{ mutations: API }>({
            fetch: (_, init) => server.handleRequest(new Request('http://localhost/api', init)),
            live: false,
            url: '/api',
          })
        : createGraphQLTransport<API>({
            fetch: async () =>
              Response.json({
                data: { f1: { ...user, id: 'User-1' } },
                errors: [{ ...errors[0], path: ['f1', 'name'] }],
              }),
            live: false,
            mutations: { save: { entity: 'User', field: 'save' } },
            types,
            url: '/graphql',
          });
    const client = createClient<[typeof roots, typeof mutations]>({
      mutations,
      roots,
      transport,
      types,
    });
    const response = await client.actions.save.with(Saved)(null, {
      input: { id: '1' },
      optimistic: { status: 'pending' },
    });
    const invoke = () => client.mutations.save({ input: { id: '1' }, view: Saved });
    expectTypeOf<NonNullable<Awaited<ReturnType<typeof invoke>>['result']>['name']>().toEqualTypeOf<
      FieldResult<string>
    >();
    expectTypeOf(response.result!.name).toEqualTypeOf<FieldResult<string>>();
    expect(response.result).toMatchObject({ name: { errors, ok: false }, status: 'saved' });
    expect(client.store.read(toEntityId('User', '1'))?.status).toBe('saved');
    expect((await client.readView(Saved, client.ref('User', '1', Saved))).data.name).toEqual({
      errors,
      ok: false,
    });
  },
);

test('failed fields leave authorization inputs intact and block dependent computations', async () => {
  const summary = vi.fn(() => 'summary');
  const reveal = vi.fn(() => 'private');
  const profile = dataView<User>('User')({
    id: true,
    name: resolver({
      resolve: () => {
        throw new Error('unavailable');
      },
    }),
    secret: memo({
      authorize: (item: User) => item.name == null || item.status == null,
      resolve: reveal,
    }),
    status: memo({ resolve: summary, select: { name: true } }),
  });
  const failed = Symbol('failed');
  const plan = createViewPlan({
    fieldFailure: () => failed,
    select: ['name', 'status', 'secret'],
    view: profile,
  });
  const result = await plan.resolve({
    __typename: 'User',
    id: '1',
    name: 'Ada',
    status: 'private',
  });
  expect(reveal).not.toHaveBeenCalled();
  expect(summary).not.toHaveBeenCalled();
  expect(result).toMatchObject({ name: failed, secret: null, status: failed });
});

type ReadOptions = { ctx: unknown; input: SourceInput };

const sourceFailureSetup = (fieldErrors = true) => {
  const summary = vi.fn((_user: User, { name }: { name?: unknown }) => String(name));
  const Profile = view<User & { summary: string }>()({
    name: errorBoundary(true),
    status: true,
    summary: errorBoundary(true),
  });
  const profile = dataView<User>('User')({
    id: true,
    name: resolver({
      resolve: () => {
        throw new Error('secret');
      },
    }),
    status: true,
    summary: memo({ resolve: summary, select: { name: true } }),
  });
  const source: SourceDefinition<User> = { id: 'id', view: profile };
  const registry = createSourceRegistry([
    [source, { byIds: async () => [{ id: '1', status: 'saved' }] }],
  ]);
  const server = createFateServer({
    fieldErrors,
    lists: {
      users: {
        resolve: async ({ ctx, input }: ReadOptions) => {
          const node = await resolveSourceById({ ctx, id: '1', input, registry, source });
          return {
            items: [
              { cursor: '1', node },
              { cursor: '2', node },
            ],
            pagination: { hasNext: false, hasPrevious: false },
          };
        },
      },
    },
    queries: {
      mixed: {
        resolve: async ({ ctx, input }: ReadOptions) => {
          const user = await resolveSourceById({ ctx, id: '1', input, registry, source });
          return partial({ ...user, status: null }, [{ message: 'Unavailable', path: ['status'] }]);
        },
      },
      nested: {
        resolve: async ({ ctx, input }: ReadOptions) => {
          const plan = createNestedSourcePlan({ ctx, field: 'user', input, source });
          return {
            user: await plan.resolve({ __typename: 'User', id: '1', name: 'Ada', status: 'saved' }),
          };
        },
      },
      viewer: {
        resolve: ({ ctx, input }: ReadOptions) =>
          resolveSourceById({ ctx, id: '1', input, registry, source }),
      },
    },
    roots: { viewer: profile },
    sources: { getSource: singleSource(source), registry },
  });
  const client = createClient({
    roots,
    transport: createHTTPTransport({
      fetch: (_, init) => server.handleRequest(new Request('http://localhost/api', init)),
      live: false,
      url: '/api',
    }),
    types,
  });
  return { client, Profile, server, summary };
};

test('native source failures are opt-in, limited to selected resolver fields and sanitized', async () => {
  const { client, Profile, summary } = sourceFailureSetup();
  const ref = client.ref('User', '1', Profile);
  const { data } = await client.readView(Profile, ref);
  expect(data).toMatchObject({
    name: { errors: [{ message: 'Internal server error.', path: [0, 'name'] }], ok: false },
    status: 'saved',
    summary: { errors: [{ message: 'Internal server error.', path: [0, 'summary'] }], ok: false },
  });
  expect(summary).not.toHaveBeenCalled();
  expect(JSON.stringify(data)).not.toContain('secret');
});

const customReads = async (fieldErrors = true) => {
  const { server } = sourceFailureSetup(fieldErrors);
  const select = ['name', 'status'];
  const response = await server.handleRequest(
    new Request('http://localhost/api', {
      body: JSON.stringify({
        operations: [
          { id: '1', kind: 'query', name: 'viewer', select },
          { id: '2', kind: 'list', name: 'users', select },
          { id: '3', kind: 'query', name: 'mixed', select },
          { id: '4', kind: 'query', name: 'nested', select: ['user.name', 'user.status'] },
        ],
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  const { results } = (await response.json()) as { results: Array<unknown> };
  return results;
};

test('native custom queries and lists return field errors at their final response paths', async () => {
  const results = await customReads();
  expect(results[0]).toEqual({
    data: { id: '1', name: null, status: 'saved' },
    error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' },
    fieldErrors: [{ code: 'INTERNAL_ERROR', message: 'Internal server error.', path: ['name'] }],
    id: '1',
    ok: false,
  });
  expect(results[1]).toMatchObject({
    data: { items: [{ node: { id: '1', name: null, status: 'saved' } }, { node: { name: null } }] },
    fieldErrors: [{ path: ['items', 0, 'node', 'name'] }, { path: ['items', 1, 'node', 'name'] }],
    ok: false,
  });
  expect(results[2]).toMatchObject({
    data: { id: '1', name: null, status: null },
    fieldErrors: [{ message: 'Unavailable', path: ['status'] }, { path: ['name'] }],
    ok: false,
  });
  expect(results[3]).toMatchObject({
    data: { user: { id: '1', name: null, status: 'saved' } },
    fieldErrors: [{ path: ['user', 'name'] }],
    ok: false,
  });
});

test('custom source failures still fail the entire read without fieldErrors', async () => {
  for (const result of await customReads(false)) {
    expect(result).toMatchObject({ error: { code: 'INTERNAL_ERROR' }, ok: false });
    expect(result).not.toHaveProperty('data');
  }
});

test('native custom query roots report source failures to a boundary', async () => {
  const { client, Profile } = sourceFailureSetup();
  const { viewer } = await client.request({ viewer: { view: Profile } });
  const { data } = await client.readView(Profile, viewer!);
  expect(data).toMatchObject({
    name: { errors: [{ message: 'Internal server error.', path: ['name'] }], ok: false },
    status: 'saved',
  });
});

test('mixed native lists report aliased failures at the visible row after filtering', async () => {
  const profile = dataView<User>('User')({
    id: true,
    name: resolver({
      resolve: (item: User) => {
        if (item.id === 'bad') {
          throw Error('secret');
        }
        return 'Ada';
      },
    }),
  });
  const source: SourceDefinition<User> = { id: 'id', view: profile };
  const feed = list(
    { User: profile },
    {
      query: async () =>
        ['missing', 'good', 'bad'].map((id) => ({ __typename: 'User' as const, cursor: id, id })),
      typeName: 'FeedItem',
    },
  );
  const server = createFateServer({
    fieldErrors: true,
    roots: { feed },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([
        [source, { byIds: async () => [{ id: 'bad' }, { id: 'good' }] }],
      ]),
    },
  });
  const roots = { feed: clientRoot<User, 'FeedItem'>('FeedItem') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: createHTTPTransport({
      fetch: (_, init) => server.handleRequest(new Request('http://localhost/api', init)),
      live: false,
      mixedLists: ['feed'],
      url: '/api',
    }),
    types: [...types, { possibleTypes: ['User'], type: 'FeedItem' }],
  });
  const Profile = view<User>()({ label: alias('name', errorBoundary(true)) });
  const Feed = view<User>()({ ...viewFor('User', Profile) });
  const {
    feed: [good, bad],
  } = await client.request({ feed: { list: Feed } });
  expect((await client.readView(Profile, good)).data.label).toEqual({ ok: true, value: 'Ada' });
  expect((await client.readView(Profile, bad)).data.label).toEqual({
    errors: [
      {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error.',
        path: ['items', 1, 'node', 'label'],
      },
    ],
    ok: false,
  });
});

test('only visible failures get nested page indices, without inspecting opaque scalars', async () => {
  const read = vi.fn(() => 42);
  const payload = {
    get hidden() {
      return read();
    },
    toJSON: () => 'opaque',
  };
  const member = dataView<User>('User')({
    id: true,
    name: resolver({
      resolve: (user: User) => {
        if (user.id === 'bad') {
          throw Error('secret');
        }
        return 'Ada';
      },
    }),
  });
  const group = dataView<{ id: string; members: Array<User>; payload: unknown }>('Group')({
    id: true,
    members: list(member),
    payload: true,
  });
  const source = { id: 'id', view: group };
  const members = [{ id: 'ok' }, { id: 'bad' }];
  const connection = async () => [
    { id: '1', members, payload },
    { id: '2', members, payload },
  ];
  const server = createFateServer({
    fieldErrors: true,
    roots: { groups: list(group) },
    sources: {
      getSource: (target) =>
        'typeName' in target && target.typeName === 'User'
          ? singleSource({ id: 'id', view: member })(target)
          : singleSource(source)(target),
      registry: createSourceRegistry([[source, { connection }]]),
    },
  });
  const operation = { kind: 'list', name: 'groups', select: ['members.name', 'payload'] };
  const response = await server.handleRequest(
    new Request('http://localhost/api', {
      body: JSON.stringify({
        operations: [
          {
            ...operation,
            args: { last: 1 },
            id: 'visible',
            selectionArgs: { members: { last: 1 } },
          },
          {
            ...operation,
            args: { first: 1 },
            id: 'hidden',
            selectionArgs: { members: { first: 1 } },
          },
        ],
        version: 4,
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  const page = (id: string, name: string | null) => ({
    items: [{ node: { id, members: { items: [{ node: { name } }] }, payload: payload.toJSON() } }],
  });
  expect(await response.json()).toMatchObject({
    results: [
      {
        data: page('2', null),
        fieldErrors: [{ path: ['items', 0, 'node', 'members', 'items', 0, 'node', 'name'] }],
        ok: false,
      },
      { data: page('1', 'Ada'), ok: true },
    ],
  });
  expect(read).not.toHaveBeenCalled();
});

test('native aliases report only public response paths', async () => {
  const { client } = setup();
  const Aliased = view<User>()({ label: alias('name', errorBoundary(true)) });
  const { viewer } = await client.request({ viewer: { view: Aliased } });
  expect((await client.readView(Aliased, viewer!)).data.label).toEqual({
    errors: [{ message: 'Name unavailable', path: ['label'] }],
    ok: false,
  });
});

test('aliased by-ID errors follow the merged record when an alias group changes order', async () => {
  const transport = createHTTPTransport({
    fetch: async () =>
      Response.json({
        results: [
          {
            data: [
              { id: '1', name: 'Ada' },
              { id: '2', name: 'Sam' },
            ],
            id: '1',
            ok: true,
          },
          {
            data: [
              { id: '2', name: null },
              { id: '1', name: null },
            ],
            error: { code: 'INTERNAL_ERROR', message: 'failed' },
            fieldErrors: [{ message: 'failed', path: [0, 'name'] }],
            id: '2',
            ok: false,
          },
        ],
        version: 4,
      }),
    live: false,
    url: '/fate',
  });
  const client = createClient({
    roots: { viewer: clientRoot<User, 'User'>('User') },
    transport,
    types,
  });
  const Names = view<User>()({
    english: alias('name', { args: { lang: 'en' } }),
    french: alias('name', errorBoundary({ args: { lang: 'fr' } })),
  });
  const { viewer } = await client.request({ viewer: { ids: ['1', '2'], view: Names } });
  const rows = await Promise.all([
    client.readView(Names, viewer[0]),
    client.readView(Names, viewer[1]),
  ]);
  expect(rows.map(({ data }) => data)).toMatchObject([
    { english: 'Ada', french: { ok: true, value: null } },
    { english: 'Sam', french: { errors: [{ path: [1, 'french'] }], ok: false } },
  ]);
});

const durableServer = () => {
  const storage = memoryStorage();
  const resolve = vi.fn(() => partial({ id: '1', name: null, status: 'saved' }, errors));
  let receipt: MutationReceipt | undefined;
  const server = createFateServer({
    idempotency: createMutationIdempotency({
      scope: () => 'account',
      store: {
        transaction: (context, _scope, _id, run) =>
          run({
            context,
            read: async () => receipt,
            write: async (value) => {
              receipt = structuredClone(value);
            },
          }),
      },
    }),
    mutations: { save: { resolve, type: 'User' } },
    roots: {},
    sources: {
      getSource: () => {
        throw Error('unused');
      },
      registry: new Map(),
    },
  });
  const make = (online: boolean) =>
    createClient<[typeof roots, typeof mutations]>({
      mutations,
      persistence: createPersistence({ key: 'account', online: () => online, storage }),
      roots,
      transport: createHTTPTransport<{ mutations: API }>({
        fetch: (_, init) => server.handleRequest(new Request('http://localhost/api', init)),
        live: false,
        url: '/api',
      }),
      types,
    });
  return { make, resolve };
};
test.each([true, false])(
  'a strict result error cannot roll back or retry a committed native write with persistence %s',
  async (persist) => {
    const { make, resolve } = durableServer();
    const client = make(true);
    try {
      const strict = view<User>()({ name: true, status: true });
      const submission = client.mutations.save({
        input: { id: '1' },
        optimistic: { status: 'pending' },
        persist,
        view: strict,
      });
      await expect(submission).rejects.toThrow('Name unavailable');
      expect(client.store.read(toEntityId('User', '1'))?.status).toBe('saved');
      expect(client.persistence!.getSnapshot().mutations).toHaveLength(0);
      expect(resolve).toHaveBeenCalledOnce();
    } finally {
      client.persistence!.dispose();
    }
  },
);

test('offline delivery replays the selection and settles a committed partial mutation once', async () => {
  const { make, resolve } = durableServer();
  const first = make(false);
  try {
    const submission = first.mutations.save({ input: { id: '1' }, view: Saved });
    const done = submission.catch(() => {});
    await submission.locallyPersisted;
    expect(resolve).not.toHaveBeenCalled();
    first.persistence!.dispose();
    await done;
  } finally {
    first.persistence!.dispose();
  }
  const second = make(true);
  try {
    await second.persistence!.ready;
    await vi.waitFor(() =>
      expect(second.store.read(toEntityId('User', '1'))?.status).toBe('saved'),
    );
    await vi.waitFor(() => expect(second.persistence!.getSnapshot().mutations).toHaveLength(0));
    expect(resolve).toHaveBeenCalledOnce();
    expect((await second.readView(Saved, second.ref('User', '1', Saved))).data.name).toEqual({
      errors,
      ok: false,
    });
  } finally {
    second.persistence!.dispose();
  }
});

test('value mutations apply their result selection after a successful write', async () => {
  type Receipt = { name: string | null; status: string };
  const mutations = { receipt: valueMutation<void, Receipt>() };
  const transport = createGraphQLTransport<{ receipt: { input: void; output: Receipt } }>({
    fetch: async () =>
      Response.json({
        data: { f1: { name: null, status: 'saved' } },
        errors: [{ ...errors[0], path: ['f1', 'name'] }],
      }),
    live: false,
    mutations: { receipt: { entity: '__value__', field: 'receipt', type: 'Receipt' } },
    types: [{ type: 'Receipt' }],
    url: '/graphql',
  });
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport,
    types,
  });
  const response = await client.mutations.receipt({
    select: { name: errorBoundary(true), status: true },
  });
  expectTypeOf(response.result!.name).toEqualTypeOf<FieldResult<string | null>>();
  expect(response).toEqual({
    error: undefined,
    result: { name: { errors, ok: false }, status: 'saved' },
  });
});

test('optimistic updaters see missing fields instead of internal failures', async () => {
  const { make } = durableServer();
  const client = make(true);
  try {
    const request = { input: { id: '1' }, persist: false, view: Saved };
    await client.mutations.save(request);
    const optimistic = vi.fn((_current: unknown) => undefined);
    await client.mutations.save({ ...request, optimistic });
    expect(optimistic).toHaveBeenCalledOnce();
    expect(optimistic.mock.calls[0]?.[0]).not.toHaveProperty('name');
  } finally {
    client.persistence!.dispose();
  }
});

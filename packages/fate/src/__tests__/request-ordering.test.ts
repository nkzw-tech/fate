import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';

type User = { __typename: 'User'; bio: string; id: string; name: string };
const Name = view<User>()({ id: true, name: true });
const Profile = view<User>()({ bio: true, id: true, name: true });
const setup = () => {
  const pending: Array<(record: Record<string, unknown> | null) => void> = [];
  const client = createClient({
    roots: { viewer: clientRoot<User | null, 'User'>('User') },
    transport: {
      fetchById: vi.fn(async () => []),
      fetchQuery: vi.fn(
        () => new Promise<Record<string, unknown> | null>((resolve) => pending.push(resolve)),
      ),
    },
    types: [{ type: 'User' }],
  });
  const start = (profile = false) =>
    client.request({ viewer: { view: profile ? Profile : Name } }, { mode: 'network-only' });
  return { client, pending, start };
};

test('older overlapping responses preserve newer fields and still fill disjoint fields', async () => {
  const { client, pending, start } = setup();
  const older = start(true);
  const newer = start();
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[1]({ id: '1', name: 'New' });
  await newer;
  pending[0]({ bio: 'Biography', id: '1', name: 'Old' });
  await older;
  expect(client.store.read('User:1')).toMatchObject({ bio: 'Biography', name: 'New' });
});

test('an omitted selected field in a newer response cannot be filled by an older response', async () => {
  const { client, pending, start } = setup();
  const older = start(true);
  const newer = client.request(
    { viewer: { view: view<User>()({ bio: true, id: true }) } },
    { mode: 'network-only' },
  );
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[1]({ id: '1' });
  await newer;
  pending[0]({ bio: 'Old biography', id: '1', name: 'Name' });
  await older;

  expect(client.store.read('User:1')).toMatchObject({ id: '1', name: 'Name' });
  expect(client.store.read('User:1')?.bio).toBeUndefined();
  expect(client.store.missingForSelection('User:1', ['bio'])).toEqual(new Set());
});

test('older nullable root results cannot erase a newer root result', async () => {
  const { client, pending, start } = setup();
  const older = start(true);
  const newer = start();
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[1]({ id: '1', name: 'New' });
  await newer;
  pending[0](null);
  await older;
  const result = await client.request({ viewer: { view: Name } });
  expect(result.viewer).toMatchObject({ id: '1' });
});

test('a late request cannot overwrite a confirmed local write or resurrect a deletion', async () => {
  const { client, pending, start } = setup();
  const older = start();
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  client.write('User', { id: '1', name: 'Confirmed' }, new Set(['id', 'name']));
  pending[0]({ id: '1', name: 'Old' });
  await older;
  expect(client.store.read('User:1')?.name).toBe('Confirmed');
  const deleting = start();
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  client.deleteRecord('User', '1');
  pending[1]({ id: '1', name: 'Resurrected' });
  await deleting;
  expect(client.store.read('User:1')).toBeUndefined();
});

test('preserves local writes when a subscriber starts another request during normalization', async () => {
  type Person = User & { friend: User };
  const pending: Array<(record: Record<string, unknown>) => void> = [];
  const client = createClient({
    roots: { viewer: clientRoot<Person, 'User'>('User') },
    transport: {
      fetchById: async () => [],
      fetchQuery: () => new Promise<Record<string, unknown>>((resolve) => pending.push(resolve)),
    },
    types: [{ fields: { friend: { type: 'User' } }, type: 'User' }],
  });
  let next: Promise<unknown> | undefined;
  const unsubscribe = client.store.subscribe('User:2', () => {
    next = client.request({ viewer: { view: Name } }, { mode: 'network-only' });
  });
  const first = client.request({ viewer: { view: view<Person>()({ friend: Name, id: true }) } });
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  pending[0]({ friend: { id: '2', name: 'Friend' }, id: '1' });
  await first;
  unsubscribe();
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  client.write('User', { id: '1', name: 'Confirmed' }, new Set(['name']));
  pending[1]({ id: '1', name: 'Stale' });
  await next;
  expect(client.store.read('User:1')?.name).toBe('Confirmed');
});

test('requests update the confirmed base beneath optimistic writes and rollback reveals it', async () => {
  const { client, pending, start } = setup();
  client.write('User', { id: '1', name: 'Initial' }, new Set(['id', 'name']));
  const older = start();
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  const settle = client.store.optimisticUpdate(() =>
    client.write('User', { id: '1', name: 'Optimistic' }, new Set(['name'])),
  );
  pending[0]({ id: '1', name: 'Server' });
  await older;
  expect(client.store.read('User:1')?.name).toBe('Optimistic');
  settle();
  expect(client.store.read('User:1')?.name).toBe('Server');
});

test('orders overlapping by-ID reads independently of the requesting view', async () => {
  type ProfileUser = User & { avatar: string };
  const NameAndAvatar = view<ProfileUser>()({ avatar: true, id: true, name: true });
  const pending: Array<(records: Array<Record<string, unknown>>) => void> = [];
  const client = createClient({
    roots: { viewer: clientRoot<ProfileUser, 'User'>('User') },
    transport: { fetchById: () => new Promise((resolve) => pending.push(resolve)) },
    types: [{ type: 'User' }],
  });
  const older = client.request({ viewer: { id: '1', view: Profile } });
  const newer = client.request({ viewer: { id: '1', view: NameAndAvatar } });
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[1]([{ avatar: 'Avatar', id: '1', name: 'New' }]);
  await newer;
  pending[0]([{ bio: 'Bio', id: '1', name: 'Old' }]);
  await older;
  expect(client.store.read('User:1')).toMatchObject({ avatar: 'Avatar', bio: 'Bio', name: 'New' });
});

test('an older relation response fills disjoint child fields without replacing its newer link', async () => {
  type Person = {
    __typename: 'User';
    bio: string;
    friend: Person | null;
    id: string;
    name: string;
  };
  const pending: Array<(records: Array<Record<string, unknown>>) => void> = [];
  const client = createClient({
    roots: { user: clientRoot<Person, 'User'>('User') },
    transport: { fetchById: () => new Promise((resolve) => pending.push(resolve)) },
    types: [{ fields: { friend: { type: 'User' } }, type: 'User' }],
  });
  const older = client.request({
    user: {
      id: '1',
      view: view<Person>()({ friend: { bio: true, id: true, name: true }, id: true }),
    },
  });
  const newer = client.request({
    user: { id: '1', view: view<Person>()({ friend: { id: true, name: true }, id: true }) },
  });
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[1]([{ friend: { id: '2', name: 'New' }, id: '1' }]);
  await newer;
  pending[0]([{ friend: { bio: 'Bio', id: '2', name: 'Old' }, id: '1' }]);
  await older;
  expect(client.store.read('User:2')).toMatchObject({ bio: 'Bio', name: 'New' });
});

test('an older root list response fills disjoint item fields without replacing the newer page', async () => {
  type Connection = {
    items: Array<{ cursor: string | undefined; node: Record<string, unknown> }>;
    pagination: { hasNext: boolean; hasPrevious: boolean };
  };
  const pending: Array<(connection: Connection) => void> = [];
  const client = createClient({
    roots: { users: clientRoot<User, 'User'>('User') },
    transport: {
      fetchById: async () => [],
      fetchList: () => new Promise<Connection>((resolve) => pending.push(resolve)),
    },
    types: [{ type: 'User' }],
  });
  const older = client.request({
    users: { args: { first: 1 }, list: { items: { node: Profile } } },
  });
  const newer = client.request({ users: { args: { first: 1 }, list: { items: { node: Name } } } });
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[1]({
    items: [{ cursor: undefined, node: { id: '1', name: 'New' } }],
    pagination: { hasNext: false, hasPrevious: false },
  });
  await newer;
  pending[0]({
    items: [{ cursor: undefined, node: { bio: 'Bio', id: '1', name: 'Old' } }],
    pagination: { hasNext: true, hasPrevious: false },
  });
  await older;
  expect(client.store.read('User:1')).toMatchObject({ bio: 'Bio', name: 'New' });
});

test('late requests do not overwrite optimistic mutations after they commit', async () => {
  const { client, pending, start } = setup();
  client.write('User', { id: '1', name: 'Initial' }, new Set(['id', 'name']));
  const older = start();
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  const settle = client.store.optimisticUpdate(() =>
    client.write('User', { id: '1', name: 'Optimistic' }, new Set(['name'])),
  );
  settle(() => client.write('User', { id: '1', name: 'Confirmed' }, new Set(['name'])));
  pending[0]({ id: '1', name: 'Old' });
  await older;
  expect(client.store.read('User:1')?.name).toBe('Confirmed');
});

test('write-version history exists only while network responses can still arrive stale', async () => {
  const { client, pending, start } = setup();
  const fieldWriteVersions = client['order']['fields'];
  const writeVersions = client['order']['writeVersions'];
  const historySize = () => fieldWriteVersions.size + writeVersions.size;
  for (let index = 0; index < 1000; index++) {
    client.write('User', { id: String(index), name: 'Local' }, new Set(['name']));
  }
  client.gc();
  expect(historySize()).toBe(0);
  const older = start();
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  client.write('User', { id: '1', name: 'Confirmed' }, new Set(['name']));
  expect(historySize()).toBeGreaterThan(0);
  pending[0]({ id: '1', name: 'Stale' });
  await older;
  expect(client.store.read('User:1')?.name).toBe('Confirmed');
  expect(historySize()).toBe(0);
  client.deleteRecord('User', '1');
  expect(historySize()).toBe(0);
});

type Account = {
  __typename: 'Account';
  id: string;
  profile: {
    address: string;
    details: { color: string; title: string } | null;
    name: string;
    rows: Array<{ color: number; unitId: number }>;
    title: string;
  } | null;
};
const accountView = view<Account>();
const accounts = () => {
  const fetchById = vi.fn(async () => []);
  const pending: Array<(data: Record<string, unknown>) => void> = [];
  const client = createClient({
    roots: { account: clientRoot<Account, 'Account'>('Account') },
    transport: {
      fetchById,
      fetchQuery: () => new Promise<Record<string, unknown>>((resolve) => pending.push(resolve)),
    },
    types: [{ fields: { profile: { embedded: 'Profile' } }, type: 'Account' }],
  });
  return { client, fetchById, pending };
};

test('an uncontended nested replacement keeps cached siblings of a whole field', async () => {
  const { client, fetchById, pending } = accounts();
  client.write(
    'Account',
    { id: '1', profile: { details: { color: 'red', title: 'Old' }, name: 'Old' } },
    new Set(['profile']),
  );
  client.write('Account', { id: '1', profile: { name: 'Local' } }, new Set(['profile.name']));
  const details = accountView({ id: true, profile: { details: { color: true } } });
  const read = client.request({ account: { view: details } }, { mode: 'network-only' });
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  pending[0]({ id: '1', profile: { details: null } });
  await read;
  const name = accountView({ id: true, profile: { name: true } });
  await client.request({ account: { id: '1', view: name } }, { mode: 'cache-first' });
  expect(fetchById).not.toHaveBeenCalled();
  expect(client.store.read('Account:1')?.profile).toEqual({ details: null, name: 'Local' });
  expect(
    client.store.missingForSelection('Account:1', [
      'profile',
      'profile.details.title',
      'profile.details.color',
      'profile.name',
    ]),
  ).toEqual(new Set(['profile', 'profile.details.title']));
});

test.each([{}, { details: null }])(
  'narrowing a whole object with %j only retains valid sibling paths through hydration',
  (profile) => {
    const { client } = accounts();
    client.write(
      'Account',
      { id: '1', profile: { '': 1, 'details.color': 1, 'details.title': 2, name: 'Cached' } },
      new Set(['profile']),
    );
    client.write('Account', { id: '1', profile }, new Set(['profile.details.color']));
    client.write('Account', { id: '1', profile: { rows: [] } }, new Set(['profile.rows.unitId']));
    const restored = accounts().client;
    restored.hydrate(client.dehydrate());
    expect(
      restored.store.missingForSelection('Account:1', [
        'profile.name',
        'profile.details.color',
        'profile.details.title',
        'profile.rows.color',
        'profile.rows.unitId',
      ]),
    ).toEqual(new Set(['profile.details.title', 'profile.rows.color']));
  },
);

test.each([{}, { details: null }])('repeated projections of %j keep both selections', (profile) => {
  const { client } = accounts();
  const paths = ['profile.details.color', 'profile.details.title'];
  for (const path of paths) {
    client.write('Account', { id: '1', profile }, new Set([path]));
  }
  expect(client.store.missingForSelection('Account:1', paths)).toEqual(new Set());
});

test('a null child preserves sibling coverage across overlapping reads', async () => {
  const { client, fetchById, pending } = accounts();
  const options = { mode: 'network-only' } as const;
  const name = accountView({ id: true, profile: { name: true } });
  client.write(
    'Account',
    { id: '1', profile: { details: { color: 'blue' }, name: 'Old' } },
    new Set(['profile']),
  );
  const older = client.request(
    { account: { view: accountView({ id: true, profile: { address: true } }) } },
    options,
  );
  const fields = new Set(['profile.name']);
  // Keep a read open while a large update and a narrower profile refresh finish.
  for (let i = 2; i <= 1100; i++) {
    client.write('Account', { id: String(i), profile: { name: 'Other' } }, fields);
  }
  const refresh = client.request({ account: { view: name } }, options);
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[1]({ id: '1', profile: { name: 'New' } });
  await refresh;

  const details = client.request(
    { account: { view: accountView({ id: true, profile: { details: { color: true } } }) } },
    options,
  );
  await vi.waitFor(() => expect(pending).toHaveLength(3));
  pending[0]({ id: '0', profile: { address: 'Elsewhere' } });
  await older;
  pending[2]({ id: '1', profile: { details: null } });
  await details;
  expect(client.store.read('Account:1')?.profile).toEqual({ details: null, name: 'New' });
  expect(client.store.missingForSelection('Account:1', ['profile.name'])).toEqual(new Set());
  await client.request({ account: { id: '1', view: name } }, { mode: 'cache-first' });
  expect(fetchById).not.toHaveBeenCalled();
});

test('merging a sibling does not restore coverage for a rejected embedded array', async () => {
  const { client, pending } = accounts();
  client.write(
    'Account',
    { id: '1', profile: { name: 'Old', rows: [{ color: 1, unitId: 2 }] } },
    new Set(['profile.name', 'profile.rows.color', 'profile.rows.unitId']),
  );
  const older = client.request(
    {
      account: { view: accountView({ id: true, profile: { name: true, rows: { color: true } } }) },
    },
    { mode: 'network-only' },
  );
  const newer = client.request(
    { account: { view: accountView({ id: true, profile: { rows: { unitId: true } } }) } },
    { mode: 'network-only' },
  );
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[1]({ id: '1', profile: { rows: [{ unitId: 42 }] } });
  await newer;
  pending[0]({ id: '1', profile: { name: 'Fresh', rows: [{ color: 123 }] } });
  await older;
  expect(client.store.read('Account:1')?.profile).toEqual({
    name: 'Fresh',
    rows: [{ unitId: 42 }],
  });
  expect(
    client.store.missingForSelection('Account:1', [
      'profile.name',
      'profile.rows.color',
      'profile.rows.unitId',
    ]),
  ).toEqual(new Set(['profile.rows.color']));
});

test.each([
  ...['012', '021', '102', '120', '201', '210'].flatMap((order) => [
    { order, profile: null },
    { order, profile: undefined },
  ]),
  { order: '210', profile: { title: 'Title' } },
])(
  'an intermediate embedded write blocks older fields only for a replacement ($order, $profile)',
  async ({ order, profile }) => {
    const { client, pending } = accounts();
    const reads = [
      accountView({ id: true, profile: { name: true } }),
      accountView({ id: true, profile: { title: true } }),
      accountView({ id: true, profile: { address: true } }),
    ].map((view) => client.request({ account: { view } }, { mode: 'network-only' }));
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    const values = [
      { id: '1', profile: { name: 'Old' } },
      profile === undefined ? { id: '1' } : { id: '1', profile },
      { id: '1', profile: { address: 'New' } },
    ];
    for (const index of order.split('').map(Number)) {
      pending[index](values[index]);
      await reads[index];
    }
    expect(
      client.store.missingForSelection('Account:1', [
        'profile.address',
        'profile.name',
        'profile.title',
      ]),
    ).toEqual(new Set(profile ? [] : ['profile.name', 'profile.title']));
    expect(client.store.read('Account:1')?.profile).toEqual(
      profile ? { address: 'New', name: 'Old', title: 'Title' } : { address: 'New' },
    );
  },
);

test.each([{ name: 'Old' }, { title: 'Old' }, undefined])(
  'a late replacement preserves only newer embedded coverage (initial profile %j)',
  async (profile) => {
    const { client, pending } = accounts();
    if (profile) {
      client.write('Account', { id: '1', profile }, new Set(['profile']));
    }
    const title = accountView({ id: true, profile: { title: true } });
    const older = client.request(
      { account: { view: accountView({ id: true, profile: { name: true } }) } },
      { mode: 'network-only' },
    );
    const newer = client.request({ account: { view: title } }, { mode: 'network-only' });
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[1]({ id: '1', profile: { title: 'New' } });
    const { account } = await newer;
    const snapshot = await client.readView(title, account);
    const notify = vi.fn();
    const unsubscribe = client.store.subscribe('Account:1', notify);
    pending[0]({ id: '1', profile: null });
    await older;
    unsubscribe();
    expect(client.store.read('Account:1')?.profile).toEqual({ title: 'New' });
    expect(
      client.store.missingForSelection('Account:1', ['profile.name', 'profile.title']),
    ).toEqual(new Set(['profile.name']));
    if (!profile) {
      expect(notify).not.toHaveBeenCalled();
      expect(await client.readView(title, account)).toBe(snapshot);
    }
  },
);

test('a late nested replacement preserves newer siblings covered by a whole ancestor', async () => {
  const { client, pending } = accounts();
  client.write(
    'Account',
    { id: '1', profile: { details: { title: 'Old' }, name: 'Old' } },
    new Set(['profile']),
  );
  const older = client.request(
    { account: { view: accountView({ id: true, profile: { details: { color: true } } }) } },
    { mode: 'network-only' },
  );
  const newer = client.request(
    {
      account: {
        view: accountView({ id: true, profile: { details: { title: true }, name: true } }),
      },
    },
    { mode: 'network-only' },
  );
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  const profile = { details: { title: 'New' }, name: 'New' };
  pending[1]({ id: '1', profile });
  await newer;
  pending[0]({ id: '1', profile: { details: null } });
  await older;
  expect(client.store.read('Account:1')?.profile).toEqual(profile);
  expect(
    client.store.missingForSelection('Account:1', [
      'profile.details.color',
      'profile.details.title',
      'profile.name',
    ]),
  ).toEqual(new Set(['profile.details.color']));
});

test('a late replacement retains only the selected paths of a newer array and sibling', async () => {
  const { client, pending } = accounts();
  client.write('Account', { id: '1', profile: { name: 'Old' } }, new Set(['profile']));
  const reads = [
    accountView({ id: true, profile: { name: true } }),
    accountView({ id: true, profile: { address: true } }),
    accountView({ id: true, profile: { rows: { unitId: true } } }),
  ].map((view) => client.request({ account: { view } }, { mode: 'network-only' }));
  await vi.waitFor(() => expect(pending).toHaveLength(3));
  pending[1]({ id: '1', profile: { address: 'New' } });
  await reads[1];
  pending[2]({ id: '1', profile: { rows: [{ unitId: 42 }] } });
  await reads[2];
  pending[0]({ id: '1' });
  await reads[0];
  expect(client.store.read('Account:1')?.profile).toEqual({
    address: 'New',
    rows: [{ unitId: 42 }],
  });
  expect(
    client.store.missingForSelection('Account:1', [
      'profile.address',
      'profile.name',
      'profile.rows.color',
      'profile.rows.unitId',
    ]),
  ).toEqual(new Set(['profile.name', 'profile.rows.color']));
});

test('one uncontended root list does not record per-row write versions', async () => {
  const client = createClient({
    roots: { accounts: clientRoot<Account, 'Account'>('Account') },
    transport: {
      fetchById: async () => [],
      fetchList: async () => ({
        items: [{ cursor: '1', node: { id: '1', profile: { name: 'Example' } } }],
        pagination: { hasNext: false, hasPrevious: false },
      }),
    },
    types: [{ fields: { profile: { embedded: 'Profile' } }, type: 'Account' }],
  });
  const writes = vi.spyOn(client['order']['fields'], 'set');
  await client.request({
    accounts: { list: { items: { node: accountView({ id: true, profile: { name: true } }) } } },
  });
  expect(writes).not.toHaveBeenCalled();
});

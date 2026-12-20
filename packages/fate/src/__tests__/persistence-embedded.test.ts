import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import { readOptimisticField, withOptimisticSnapshot } from '../optimistic-snapshot.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

test.each(['parent', 'child'] as const)(
  'a stale tab cannot overwrite a newer embedded %s snapshot on disk',
  async (newerField) => {
    type Post = {
      __typename: 'Post';
      id: string;
      stats: { comments: number; likes: number } | null;
    };
    const Detail = view<Post>()({ id: true, stats: { comments: true, likes: true } });
    const detail = { post: { id: '1', view: Detail } };
    const storage = memoryStorage();
    const dispose: Array<() => void> = [];
    const setup = (offline = false) => {
      const fetchById = vi.fn(async () => {
        if (offline) {
          throw new Error('Offline');
        }
        return [
          withOptimisticSnapshot({ id: '1', stats: { comments: 8, likes: 8 } }, { revision: 8 }),
        ];
      });
      const client = createClient({
        persistence: createPersistence({ key: 'embedded-revisions', online: () => false, storage }),
        roots: { post: clientRoot('Post') },
        transport: { fetchById },
        types: [{ fields: { stats: { embedded: 'Stats' } }, type: 'Post' }],
      });
      const retain = client.retain(detail);
      dispose.push(() => {
        retain.dispose();
        client.persistence!.dispose();
      });
      return { client, fetchById, session: client.persistence! };
    };
    try {
      const first = setup();
      await first.client.request(detail);
      await first.session.flush();
      const second = setup(true);
      await second.client.request(detail);
      await second.session.flush();

      first.client.write(
        'Post',
        withOptimisticSnapshot(
          { id: '1', stats: newerField === 'parent' ? null : { likes: 10 } },
          { revision: 10 },
        ),
        new Set(['id', newerField === 'parent' ? 'stats' : 'stats.likes']),
      );
      await first.session.flush();
      second.client.write(
        'Post',
        withOptimisticSnapshot(
          { id: '1', stats: newerField === 'child' ? null : { likes: 9 } },
          { revision: 9 },
        ),
        new Set(['id', newerField === 'child' ? 'stats' : 'stats.likes']),
      );
      await second.session.flush();

      const restored = setup(true);
      await restored.client.request(detail);
      expect(restored.fetchById).not.toHaveBeenCalled();
      const record = restored.client.store.read('Post:1');
      expect(record?.stats).toEqual(newerField === 'parent' ? null : { comments: 8, likes: 10 });
      expect(readOptimisticField(record, 'stats.likes')?.revision).toBe(10);

      // A genuinely newer replacement must still be accepted from the stale tab.
      const stats = newerField === 'parent' ? { comments: 11, likes: 11 } : null;
      second.client.write(
        'Post',
        withOptimisticSnapshot({ id: '1', stats }, { revision: 11 }),
        new Set(['id', 'stats.comments', 'stats.likes']),
      );
      await second.session.flush();
      const latest = setup(true);
      await latest.client.request(detail);
      expect(latest.fetchById).not.toHaveBeenCalled();
      expect(latest.client.store.read('Post:1')?.stats).toEqual(stats);
      expect(readOptimisticField(latest.client.store.read('Post:1'), 'stats.likes')?.revision).toBe(
        11,
      );
    } finally {
      for (const cleanup of dispose) {
        cleanup();
      }
    }
  },
);

test('concurrent tabs preserve edits to independent embedded fields', async () => {
  type Note = { __typename: 'Note'; id: string; profile: { bio: string; name: string } };
  const Detail = view<Note>()({ id: true, profile: { bio: true, name: true } });
  const detail = { note: { id: '1', view: Detail } };
  const storage = memoryStorage();
  const clients: Array<any> = [];
  const setup = (offline = false) => {
    const fetchById = vi.fn(async () => {
      if (offline) {
        throw new Error('Offline');
      }
      return [{ __typename: 'Note', id: '1', profile: { bio: 'Old bio', name: 'Old name' } }];
    });
    const roots = { note: clientRoot('Note') };
    const client = createClient<[typeof roots, Record<never, never>]>({
      persistence: createPersistence({ key: 'embedded-audit', online: () => false, storage }),
      roots,
      transport: { fetchById },
      types: [{ fields: { profile: { embedded: 'Profile' } }, type: 'Note' }],
    });
    clients.push(client);
    return { client, fetchById, session: client.persistence! };
  };
  try {
    const first = setup();
    const firstRetain = first.client.retain(detail);
    await first.client.request(detail);
    await first.session.flush();
    const second = setup(true);
    const secondRetain = second.client.retain(detail);
    await second.client.request(detail);
    await second.session.flush();
    first.client.write(
      'Note',
      { id: '1', profile: { name: 'New name' } },
      new Set(['id', 'profile.name']),
    );
    await first.session.flush();
    second.client.write(
      'Note',
      { id: '1', profile: { bio: 'New bio' } },
      new Set(['id', 'profile.bio']),
    );
    await second.session.flush();
    const next = setup(true);
    await next.client.request(detail);
    expect(next.fetchById).not.toHaveBeenCalled();
    expect(next.client.store.read('Note:1')).toMatchObject({
      profile: { bio: 'New bio', name: 'New name' },
    });
    firstRetain.dispose();
    secondRetain.dispose();
  } finally {
    for (const client of clients) {
      client.persistence.dispose();
    }
  }
});

type ProfileNote = { __typename: 'Note'; id: string; profile: { bio: string; name: string } };
const bioView = view<ProfileNote>()({ id: true, profile: { bio: true } });
const bioRequest = { note: { id: '1', view: bioView } };

function openProfileClient(
  storage: ReturnType<typeof memoryStorage>,
  note?: { id: string; profile: Partial<ProfileNote['profile']> },
) {
  const roots = { note: clientRoot('Note') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    persistence: createPersistence({ key: 'profile', online: () => false, storage }),
    roots,
    transport: {
      fetchById: async () => {
        if (!note) {
          throw new Error('Offline');
        }
        return [note];
      },
    },
    types: [{ fields: { profile: { embedded: 'Profile' } }, type: 'Note' }],
  });
  return client;
}

test('a narrower network fetch preserves the values of saved embedded siblings', async () => {
  const storage = memoryStorage();
  const first = openProfileClient(storage, { id: '1', profile: { bio: 'Saved bio' } });
  await first.request(bioRequest);
  await first.persistence!.flush();
  first.persistence!.dispose();

  const nameRequest = {
    note: { id: '1', view: view<ProfileNote>()({ id: true, profile: { name: true } }) },
  };
  const second = openProfileClient(storage, { id: '1', profile: { name: 'New name' } });
  await second.request(nameRequest, { mode: 'network-only' });
  await second.persistence!.flush();
  second.persistence!.dispose();

  const offline = openProfileClient(storage);
  try {
    await offline.request(bioRequest);
    await offline.request(nameRequest);
    expect(offline.store.read('Note:1')?.profile).toEqual({ bio: 'Saved bio', name: 'New name' });
  } finally {
    offline.persistence!.dispose();
  }
});

test('a fresh client writing a saved field persists the new optimistic revision', async () => {
  const storage = memoryStorage();
  const first = openProfileClient(
    storage,
    withOptimisticSnapshot({ id: '1', profile: { bio: 'Old' } }, { revision: 1 }),
  );
  await first.request(bioRequest);
  await first.persistence!.flush();
  first.persistence!.dispose();

  const writer = openProfileClient(storage);
  writer.write(
    'Note',
    withOptimisticSnapshot({ id: '1', profile: { bio: 'Updated' } }, { revision: 3 }),
    new Set(['id', 'profile.bio']),
  );
  await writer.persistence!.flush();
  writer.persistence!.dispose();

  const offline = openProfileClient(storage);
  try {
    await offline.request(bioRequest);
    const record = offline.store.read('Note:1');
    expect(record?.profile).toEqual({ bio: 'Updated' });
    expect(readOptimisticField(record, 'profile.bio')?.revision).toBe(3);
  } finally {
    offline.persistence!.dispose();
  }
});

test('a saved embedded field excludes siblings selected only in memory', async () => {
  const storage = memoryStorage();
  const app = openProfileClient(storage, {
    id: '1',
    profile: { bio: 'Saved bio', name: 'Unsaved name' },
  });
  try {
    await app.request(
      { note: { id: '1', view: view<ProfileNote>()({ id: true, profile: { name: true } }) } },
      { persist: { maxAge: 0 } },
    );
    await app.request(bioRequest, { mode: 'network-only' });
    await app.persistence!.flush();
    expect(app.store.read('Note:1')?.profile).toMatchObject({ name: 'Unsaved name' });
    expect(JSON.stringify(await storage.scan(''))).not.toContain('Unsaved name');
  } finally {
    app.persistence!.dispose();
  }
  const offline = openProfileClient(storage);
  try {
    await offline.request(bioRequest);
    expect(offline.store.read('Note:1')?.profile).toEqual({ bio: 'Saved bio' });
  } finally {
    offline.persistence!.dispose();
  }
});

test('a partial embedded claim narrows broad coverage until the full field is saved', async () => {
  const storage = memoryStorage();
  const note = { id: '1', profile: { bio: 'Bio', name: 'Name' } };
  const first = openProfileClient(storage, note);
  const full = { note: { id: '1', view: view<ProfileNote>()({ id: true, profile: true }) } };
  try {
    first.write('Note', note, new Set(['id', 'profile']));
    await first.request(bioRequest, { mode: 'network-only' });
    await first.persistence!.flush();
  } finally {
    first.persistence!.dispose();
  }
  const second = openProfileClient(storage, note);
  try {
    await second.request(bioRequest);
    expect(second.store.readConfirmed('Note:1')?.paths).toContain('profile.bio');
    await second.request(full);
    await second.persistence!.flush();
  } finally {
    second.persistence!.dispose();
  }
  const offline = openProfileClient(storage);
  try {
    await offline.request(full);
    expect(offline.store.read('Note:1')?.profile).toEqual(note.profile);
  } finally {
    offline.persistence!.dispose();
  }
});

test('confirming an embedded leaf preserves a pending write to a sibling', async () => {
  const storage = memoryStorage();
  const roots = { note: clientRoot('Note') };
  const mutations = { edit: mutation<ProfileNote, { id: string }, ProfileNote>('Note') };
  const full = { note: { id: '1', view: view<ProfileNote>()({ id: true, profile: true }) } };
  const first = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence: createPersistence({ key: 'profile', online: () => true, storage }),
    roots,
    transport: {
      fetchById: async () => [{ id: '1', profile: { bio: 'Old bio', name: 'Old name' } }],
      mutateDurably: vi.fn().mockResolvedValue({ id: '1', profile: { bio: 'Confirmed bio' } }),
    },
    types: [{ fields: { profile: { embedded: 'Profile' } }, type: 'Note' }],
  });
  try {
    await first.request(full);
    await first.persistence!.flush();
    first.write(
      'Note',
      { id: '1', profile: { bio: 'Old bio', name: 'New name' } },
      new Set(['id', 'profile']),
    );
    await first.mutations.edit({ input: { id: '1' }, view: bioView });
    await first.persistence!.flush();
  } finally {
    first.persistence!.dispose();
  }
  const next = openProfileClient(storage);
  try {
    await next.request(full);
    expect(next.store.read('Note:1')?.profile).toEqual({ bio: 'Confirmed bio', name: 'New name' });
  } finally {
    next.persistence!.dispose();
  }
});

type JsonNote = {
  __typename: 'Note';
  id: string;
  profile: { bio?: string; name?: string };
};
const jsonView = view<JsonNote>()({ id: true, profile: true });
const oldNote = { id: '1', profile: { bio: 'Old' } };
const newNote = { id: '1', profile: { name: 'New' } };

function jsonClient(storage: ReturnType<typeof memoryStorage>, scalar: boolean, online = false) {
  const roots = { note: clientRoot('Note') };
  const mutations = { edit: mutation<JsonNote, { id: string }, JsonNote>('Note') };
  const fetchById = vi.fn(async () => [oldNote]);
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence: createPersistence({ key: 'profile', online: () => online, storage }),
    roots,
    transport: { fetchById, mutateDurably: vi.fn().mockResolvedValue(newNote) },
    types: [
      {
        fields: { profile: scalar ? 'scalar' : { embedded: 'Profile' } },
        type: 'Note',
      },
    ],
  });
  const session = client.persistence!;
  return { client, fetchById, session, [Symbol.dispose]: () => session.dispose() };
}

test('a discarded JSON scalar replacement restores all old keys after restart', async () => {
  const storage = memoryStorage();
  {
    using first = jsonClient(storage, true);
    await first.session.ready;
    first.client.write('Note', oldNote, new Set(['id', 'profile']));
    const pending = first.client.mutations.edit({
      input: { id: '1' },
      optimistic: { profile: newNote.profile },
    });
    void pending.catch(() => {});
    await pending.locallyPersisted;
  }
  using next = jsonClient(storage, true);
  await next.session.ready;
  expect(next.client.store.read('Note:1')?.profile).toEqual(newNote.profile);
  await next.session.discard(next.session.getSnapshot().mutations[0].id);
  expect(next.client.store.read('Note:1')?.profile).toEqual(oldNote.profile);
});

test.each([true, false])(
  'a confirmed whole object on an uncached record covers an offline read (scalar=%s)',
  async (scalar) => {
    using app = jsonClient(memoryStorage(), scalar, true);
    await app.client.mutations.edit({ input: { id: '1' }, view: scalar ? undefined : jsonView });
    await app.client.request({ note: { id: '1', view: jsonView } });
    expect(app.fetchById).not.toHaveBeenCalled();
    expect(app.client.store.read('Note:1')?.profile).toEqual(newNote.profile);
  },
);

test('a confirmed JSON replacement does not retain old keys on disk', async () => {
  const storage = memoryStorage();
  const request = { note: { id: '1', view: jsonView } };
  {
    using first = jsonClient(storage, true, true);
    await first.client.request(request);
    await first.session.flush();
    await first.client.mutations.edit({ input: { id: '1' }, view: jsonView });
    await first.session.flush();
  }
  using second = jsonClient(storage, true);
  await second.client.request(request);
  expect(second.fetchById).not.toHaveBeenCalled();
  expect(second.client.store.read('Note:1')?.profile).toEqual(newNote.profile);
});

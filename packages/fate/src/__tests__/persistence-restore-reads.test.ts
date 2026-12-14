import { afterEach, expect, test } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createPersistence, type PersistenceStorage } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';
import waitFor from './waitFor.ts';

type Person = { __typename: 'Person'; color: string; id: string };
type Panel = { __typename: 'Panel'; id: string; title: string };

const AvatarView = view<Person>()({ color: true, id: true });
const PanelView = view<Panel>()({ id: true, title: true });
const roots = { panel: clientRoot('Panel'), person: clientRoot('Person') };
const types = [
  { fields: { color: 'scalar' }, type: 'Person' },
  { fields: { title: 'scalar' }, type: 'Panel' },
] as const;

const personRequest = { person: { id: 'ada', view: AvatarView } } as const;
const panelIds = ['news', 'team', 'you'] as const;
const panelRequest = (id: string) => ({ panel: { id, view: PanelView } }) as const;

const clients: Array<{ persistence?: { dispose(): void } | null }> = [];
afterEach(() => {
  for (const client of clients.splice(0)) {
    client.persistence?.dispose();
  }
});

const makeClient = (storage: PersistenceStorage, online: boolean) => {
  const client = createClient({
    persistence: createPersistence({ key: 'account', storage }),
    roots,
    transport: {
      // After the reload, every network request is held, so anything a reader
      // receives comes from disk.
      fetchById: online
        ? async (type: string, ids: ReadonlyArray<string | number>) =>
            ids.map((id) =>
              type === 'Person'
                ? { __typename: 'Person', color: 'red', id }
                : { __typename: 'Panel', id, title: `Panel ${id}` },
            )
        : () => new Promise<never>(() => {}),
    },
    types: types as any,
  });
  clients.push(client);
  return client;
};

/** A previous visit that cached the avatar's person and each panel. */
const warmCache = async () => {
  const storage = memoryStorage();
  const warm = makeClient(storage, true);
  await warm.request(personRequest);
  for (const id of panelIds) {
    await warm.request(panelRequest(id));
  }
  await warm.persistence!.flush();
  warm.persistence!.dispose();
  return storage;
};

/** Counts reads of each saved root, keyed by the root's name and id. */
const countRootReads = (storage: PersistenceStorage) => {
  const reads = new Map<string, number>();
  const counted: PersistenceStorage = {
    ...storage,
    read(key) {
      if (key.includes(':root:')) {
        const name = key.includes('"Person"')
          ? 'person'
          : panelIds.find((id) => key.includes(`["${id}"]`))!;
        reads.set(name, (reads.get(name) ?? 0) + 1);
      }
      return storage.read(key);
    },
  };
  return { counted, reads };
};

/** The avatar's readers: two cache-only reads (header and phone menu) and one cache-first fetch. */
const readAvatar = (client: ReturnType<typeof makeClient>) => {
  client.observeRequest(personRequest, { mode: 'cache-only' }).subscribe(() => {});
  client.observeRequest(personRequest, { mode: 'cache-only' }).subscribe(() => {});
  void client.request(personRequest).catch(() => {});
};

test.fails('concurrent readers of one cached root share a single restore', async () => {
  const single = countRootReads(await warmCache());
  const alone = makeClient(single.counted, false);
  const done = alone.observeRequest(personRequest, { mode: 'cache-only' });
  done.subscribe(() => {});
  await waitFor(() => expect(done.getSnapshot().status).toBe('ready'));

  const shared = countRootReads(await warmCache());
  const client = makeClient(shared.counted, false);
  readAvatar(client);
  const observed = client.observeRequest(personRequest, { mode: 'cache-only' });
  observed.subscribe(() => {});
  await waitFor(() => expect(observed.getSnapshot().status).toBe('ready'));
  await client.persistence!.ready;
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Readers that ask for the same cached root while it restores should join
  // that restore, so four readers cost what one does.
  expect(shared.reads.get('person')).toBe(single.reads.get('person'));
});

test.fails('a reload reads each cached root from storage once', async () => {
  const { counted, reads } = countRootReads(await warmCache());
  const client = makeClient(counted, false);
  readAvatar(client);
  const panels = panelIds.map((id) => client.observeRequest(panelRequest(id)));
  for (const panel of panels) {
    panel.subscribe(() => {});
  }
  await waitFor(() => {
    for (const panel of panels) {
      expect(panel.getSnapshot().status).toBe('ready');
    }
  });
  // Let the save that follows the restore run as well.
  await client.persistence!.flush();

  // Restoring a root, and the save that follows a cache hit, should not read
  // the same saved root again.
  expect(Object.fromEntries(reads)).toEqual({ news: 1, person: 1, team: 1, you: 1 });
});

test.fails('a cached root resolves once it is read, without waiting for an unrelated restore', async () => {
  const storage = await warmCache();
  const held = Promise.withResolvers<void>();
  // Disk reads for the person stay pending, as a slow transaction would.
  const slowPerson: PersistenceStorage = {
    ...storage,
    async read(key) {
      if (key.includes('Person')) {
        await held.promise;
      }
      return storage.read(key);
    },
  };
  const client = makeClient(slowPerson, false);
  try {
    await client.persistence!.ready;
    void client.request(personRequest).catch(() => {});
    const news = client.observeRequest(panelRequest('news'));
    news.subscribe(() => {});

    // The panel's own root is on disk, so it should resolve from its own
    // reads instead of queueing behind the person's restore.
    await waitFor(() => expect(news.getSnapshot().status).toBe('ready'));
  } finally {
    held.resolve();
  }
});

const fetchPanels = async (_type: string, ids: ReadonlyArray<string | number>) =>
  ids.map((id) => ({ __typename: 'Panel', id, title: `Panel ${id}` }));

test.fails('saving after hydrating records that match disk does not prune or rewrite once per record', async () => {
  const ids = Array.from({ length: 90 }, (_, index) => `item-${index}`);
  const storage = await warmCache();
  const warm = makeClient(storage, true);
  await warm.request({ panel: { ids, view: PanelView } });
  await warm.persistence!.flush();
  warm.persistence!.dispose();

  // The server renders the same records the previous visit saved.
  const server = createClient({
    roots,
    transport: { fetchById: fetchPanels },
    types: types as any,
  });
  await server.request({ panel: { ids, view: PanelView } });
  const snapshot = server.dehydrate();

  let expiryScans = 0;
  let recordWrites = 0;
  const counted: PersistenceStorage = {
    ...storage,
    scan(prefix, after, limit) {
      if (prefix.endsWith(':expiry:')) {
        expiryScans++;
      }
      return storage.scan(prefix, after, limit);
    },
    writeBatch(entries) {
      if (entries.some(([key]) => key.includes(':node:r:'))) {
        recordWrites++;
      }
      return storage.writeBatch(entries);
    },
  };
  const client = makeClient(counted, false);
  await client.persistence!.ready;
  expiryScans = 0;
  client.hydrate(snapshot);
  await client.persistence!.flush();

  // A save should prune the cache a fixed number of times, not once per
  // record, and records the snapshot left unchanged need no write.
  expect(expiryScans).toBeLessThanOrEqual(2);
  expect(recordWrites).toBe(0);
});

import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { defer } from '../defer.ts';
import { createPersistence, type PersistenceStorage } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Note = { __typename: 'Note'; body: string; id: string; title: string };

const NoteView = view<Note>()({ id: true, title: true });
const NoteWithBody = view<Note>()({ body: defer(true), id: true, title: true });
const NoteDetail = view<Note>()({ body: true, id: true, title: true });

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

/** Storage whose next write can be held open, so a save stays in progress. */
const createHeldStorage = () => {
  const base = memoryStorage();
  const writing = vi.fn();
  let held: PromiseWithResolvers<void> | undefined;
  const storage: PersistenceStorage = {
    ...base,
    async writeBatch(entries) {
      if (held) {
        writing();
        await held.promise;
      }
      await base.writeBatch(entries);
    },
  };
  const release = () => {
    held?.resolve();
    held = undefined;
  };
  cleanups.push(release);
  return {
    hold: () => {
      held = Promise.withResolvers();
    },
    release,
    storage,
    writing,
  };
};

const openTab = async (storage: PersistenceStorage) => {
  const roots = { note: clientRoot<Note, 'Note'>('Note') };
  const fetchById = vi.fn(async (_type: string, ids: Array<string | number>) =>
    ids.map((id) => ({
      __typename: 'Note',
      body: `Body ${id}`,
      id: String(id),
      title: `Note ${id}`,
    })),
  );
  const client = createClient<[typeof roots, Record<never, never>]>({
    persistence: createPersistence({ key: 'account', online: () => true, storage }),
    roots,
    transport: { fetchById },
    types: [{ fields: { body: 'scalar', title: 'scalar' }, type: 'Note' }],
  });
  const persistence = client.persistence!;
  cleanups.push(async () => {
    // Let a released save finish, so it isn't cut off by the disposal.
    await persistence.flush().catch(() => {});
    persistence.dispose();
  });
  await persistence.ready;
  return { client, fetchById, persistence };
};

type Tab = Awaited<ReturnType<typeof openTab>>;

/** Loads note 1 and leaves its save in progress. Returns the tab that reads next. */
const readDuringSave = async (tab: 'the same tab' | 'another tab') => {
  const { hold, storage, writing } = createHeldStorage();
  const saving = await openTab(storage);
  const reading = tab === 'the same tab' ? saving : await openTab(storage);
  hold();
  await saving.client.request({ note: { id: '1', view: NoteWithBody } });
  void saving.persistence.flush();
  await vi.waitFor(() => expect(writing).toHaveBeenCalled());
  reading.fetchById.mockClear();
  return reading;
};

const requestNote = (
  { client }: Tab,
  id: string,
  mode: 'cache-first' | 'network-only' | 'stale-while-revalidate' = 'cache-first',
) => client.request({ note: { id, view: NoteView } }, { mode });

const expectSent = ({ fetchById }: Tab, id: string) =>
  vi.waitFor(
    () => expect(fetchById).toHaveBeenCalledWith('Note', [id], expect.anything(), undefined),
    { timeout: 500 },
  );

for (const tab of ['the same tab', 'another tab'] as const) {
  for (const mode of ['cache-first', 'stale-while-revalidate'] as const) {
    test(`a new ${mode} read is sent during a save in ${tab}`, async () => {
      const reading = await readDuringSave(tab);
      void requestNote(reading, '2', mode).catch(() => {});
      await expectSent(reading, '2');
    });
  }

  test(`a view read of new data is sent during a save in ${tab}`, async () => {
    const reading = await readDuringSave(tab);
    void Promise.resolve(
      reading.client.readView(NoteView, reading.client.ref('Note', '2', NoteView)),
    ).catch(() => {});
    await expectSent(reading, '2');
  });

  test(`a new network-only read is sent during a save in ${tab}`, async () => {
    const reading = await readDuringSave(tab);
    const read = requestNote(reading, '2', 'network-only');
    await expectSent(reading, '2');
    expect((await read).note?.id).toBe('2');
  });
}

// Note 1 is on disk without its body, so there is nothing complete to restore.
test('a read of a new field on a saved record is sent during a save', async () => {
  const { hold, storage, writing } = createHeldStorage();
  const tab = await openTab(storage);
  await requestNote(tab, '1');
  await tab.persistence.flush();
  hold();
  await requestNote(tab, '2');
  void tab.persistence.flush();
  await vi.waitFor(() => expect(writing).toHaveBeenCalled());
  tab.fetchById.mockClear();
  void tab.client.request({ note: { id: '1', view: NoteDetail } }).catch(() => {});
  await expectSent(tab, '1');
});

test('a deferred field is sent during a save', async () => {
  const reading = await readDuringSave('the same tab');
  const { data } = await reading.client.readView(
    NoteWithBody,
    reading.client.ref('Note', '1', NoteWithBody),
  );
  const body = Promise.resolve(reading.client.readDeferred(data.body));
  await expectSent(reading, '1');
  expect((await body).data).toBe('Body 1');
});

test('new reads are sent when no save is in progress', async () => {
  const { storage } = createHeldStorage();
  const tab = await openTab(storage);
  await requestNote(tab, '1');
  await tab.persistence.flush();
  await requestNote(tab, '2');
  await requestNote(tab, '3', 'stale-while-revalidate');
  await tab.client.readView(NoteView, tab.client.ref('Note', '4', NoteView));
  expect(tab.fetchById.mock.calls.map(([, ids]) => ids)).toEqual([['1'], ['2'], ['3'], ['4']]);
});

// Sending new reads sooner must not send reads that are fully saved.
test('a saved cache-first read is restored without a request', async () => {
  const { storage } = createHeldStorage();
  const first = await openTab(storage);
  await requestNote(first, '1');
  await first.persistence.flush();
  first.persistence.dispose();

  const reloaded = await openTab(storage);
  const { note } = await requestNote(reloaded, '1');
  expect((await reloaded.client.readView(NoteView, note)).data.title).toBe('Note 1');
  expect(reloaded.fetchById).not.toHaveBeenCalled();
});

test('a saved cache-first read during a save is restored without a request', async () => {
  const { hold, release, storage, writing } = createHeldStorage();
  const saving = await openTab(storage);
  await requestNote(saving, '1');
  await saving.persistence.flush();
  const reading = await openTab(storage);

  hold();
  await requestNote(saving, '2');
  const saved = saving.persistence.flush();
  await vi.waitFor(() => expect(writing).toHaveBeenCalled());
  const read = requestNote(reading, '1');
  // Give a read that wrongly skips the restore time to reach the transport.
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  const { note } = await read;
  await saved;
  expect((await reading.client.readView(NoteView, note)).data.title).toBe('Note 1');
  expect(reading.fetchById).not.toHaveBeenCalled();
});

test('a cold read does not force pending network results to disk', async () => {
  const tab = await openTab(memoryStorage());
  const flush = vi.spyOn(tab.persistence, 'flush');
  vi.useFakeTimers();
  try {
    await requestNote(tab, '1');
    await requestNote(tab, '2');
    expect(flush).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test('sequential misses share a single pending read lock behind a writer', async () => {
  const { hold, release, storage, writing } = createHeldStorage();
  const saving = await openTab(storage);
  const reading = await openTab(storage);
  hold();
  await requestNote(saving, '1');
  const flushing = saving.persistence.flush();
  await vi.waitFor(() => expect(writing).toHaveBeenCalled());
  const exclusive = vi.spyOn(storage, 'exclusive');
  const network = Promise.withResolvers<void>();
  const read = reading.fetchById.getMockImplementation()!;
  reading.fetchById.mockImplementation(async (type, ids) => {
    await network.promise;
    return read(type, ids);
  });
  const jobs = [];
  try {
    for (const id of ['2', '3', '4']) {
      jobs.push(requestNote(reading, id));
      await expectSent(reading, id);
    }
    expect(exclusive.mock.calls.filter(([key]) => key === 'account:write')).toHaveLength(1);
  } finally {
    release();
    network.resolve();
    await Promise.all([flushing, ...jobs]);
  }
});

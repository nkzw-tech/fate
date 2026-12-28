import { createHash } from 'node:crypto';
import { afterEach, expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { alias } from '../alias.ts';
import { clientSchema, type EntityOf } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { dataView, memo } from '../data-view.ts';
import { GraphQLRequestError } from '../graphql-error.ts';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { mutation } from '../mutation.ts';
import type { MutationIdentity, PersistenceSession } from '../persistence-types.ts';
import { persistenceEntrySize } from '../persistence-utils.ts';
import { createPersistence, type PersistenceStorage } from '../persistence.ts';
import { FateHTTPError, FateMutationError, FateRequestError } from '../protocol.ts';
import { toEntityId } from '../ref.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';
import waitFor from './waitFor.ts';

type Note = { __typename: 'Note'; id: string; title: string };
const NoteView = view<Note>()({ id: true, title: true });
const noteId = toEntityId('Note', '1');
const sessions: Array<PersistenceSession> = [];
afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const setup = (
  options: {
    durable?: boolean;
    durableMutations?: ReadonlyArray<'edit' | 'save'>;
    extraTypes?: ReadonlyArray<string>;
    filter?: (type: string) => boolean;
    hydrationScope?: string;
    key?: string;
    maxBytes?: number;
    mutate?: (
      input: { id: string; title: string },
      identity?: MutationIdentity,
    ) => Promise<unknown>;
    mutationMaxAge?: number;
    /** Offline when left out. Pass `undefined` to use the default connectivity check. */
    online?: (() => boolean) | undefined;
    storage?: PersistenceStorage;
    supportsAliases?: boolean;
  } = {},
) => {
  const storage = options.storage ?? memoryStorage();
  const mutate = vi.fn(
    async (_name: string, input: any, _select: ReadonlySet<string>, identity?: MutationIdentity) =>
      options.mutate ? options.mutate(input, identity) : { ...input, __typename: 'Note' },
  );
  const fetchById = vi.fn(async () => [{ __typename: 'Note', id: '1', title: 'Server' }]);
  const edit = mutation<Note, { id: string; title: string }, Note>('Note');
  const mutations = { edit, save: edit };
  const roots = { note: clientRoot('Note') };
  const client = createClient<[typeof roots, typeof mutations]>({
    hydrationScope: options.hydrationScope,
    mutations,
    persistence: createPersistence({
      filter: options.filter,
      key: options.key ?? 'account:1',
      maxBytes: options.maxBytes,
      mutationMaxAge: options.mutationMaxAge,
      online: 'online' in options ? options.online : () => false,
      retryDelay: 20,
      storage,
    }),
    roots,
    transport: {
      durableMutations: options.durableMutations,
      fetchById,
      mutate: (name, input, select) => mutate(name, input, select),
      mutateDurably: options.durable === false ? undefined : mutate,
      supportsAliases: options.supportsAliases,
    },
    types: [
      { fields: { title: 'scalar' }, type: 'Note' },
      ...(options.extraTypes ?? []).map((type) => ({ type })),
    ],
  });
  sessions.push(client.persistence!);
  return { client, fetchById, mutate, session: client.persistence!, storage };
};
const queued = async (session: PersistenceSession, count = 1) => {
  await waitFor(() => expect(session.getSnapshot().mutations).toHaveLength(count));
};

test.each([
  { browser: {}, online: undefined, reason: 'navigator.onLine is missing' },
  { browser: { onLine: false }, online: () => true, reason: 'the online override returns true' },
])('sends a queued mutation when $reason', async ({ browser, online }) => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', browser);
  const { client, mutate } = setup({ online });
  const submission = client.mutations.edit({ input: { id: '1', title: 'Queued' } });
  void submission.catch(() => {});
  await submission.locallyPersisted;
  await vi.runAllTimersAsync();
  expect(mutate).toHaveBeenCalledOnce();
  expect((await submission).result?.title).toBe('Queued');
});

test('the default connectivity check holds a queued mutation while the browser is offline', async () => {
  vi.useFakeTimers();
  const browser = { onLine: false };
  vi.stubGlobal('navigator', browser);
  const { client, mutate, session } = setup({ online: undefined });
  const submission = client.mutations.edit({ input: { id: '1', title: 'Queued' } });
  void submission.catch(() => {});
  await submission.locallyPersisted;
  await vi.runAllTimersAsync();
  expect(session.getSnapshot().mutations).toMatchObject([{ name: 'edit', status: 'queued' }]);
  expect(mutate).not.toHaveBeenCalled();

  browser.onLine = true;
  session.retry();
  await vi.runAllTimersAsync();
  await submission;
  expect(mutate).toHaveBeenCalledOnce();
});

test.each(['mutation', 'action'] as const)(
  'a %s exposes durable admission before offline delivery and survives reload',
  async (kind) => {
    const first = setup();
    await first.session.ready;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const write = first.storage.writeBatch;
    first.storage.writeBatch = async (entries) => {
      if (entries.some(([key]) => key.includes('journal'))) {
        entered.resolve();
        await release.promise;
      }
      await write(entries);
    };
    const options = {
      input: { id: '1', title: 'Saved offline' },
      optimistic: { title: 'Saved offline' },
    };
    const submission =
      kind === 'action'
        ? first.client.actions.edit.with(NoteView)(null, options)
        : first.client.mutations.edit(options);
    expectTypeOf(submission.locallyPersisted).toEqualTypeOf<Promise<void>>();
    const confirmed = vi.fn();
    const completion = submission.then(confirmed, () => {});
    const persisted = vi.fn();
    void submission.locallyPersisted.then(persisted);
    await entered.promise;
    expect(persisted).not.toHaveBeenCalled();
    release.resolve();
    await submission.locallyPersisted;
    expect(first.session.getSnapshot().mutations).toMatchObject([
      { input: options.input, name: 'edit', status: 'queued' },
    ]);
    expect(confirmed).not.toHaveBeenCalled();
    expect(first.mutate).not.toHaveBeenCalled();
    first.session.dispose();
    await completion;

    const reopened = setup({ online: () => true, storage: first.storage });
    await reopened.session.ready;
    await waitFor(() => expect(reopened.mutate).toHaveBeenCalledOnce());
    await queued(reopened.session, 0);
    expect(reopened.mutate.mock.calls[0][1]).toEqual(options.input);
    expect(reopened.client.store.read(noteId)?.title).toBe('Saved offline');
  },
);

test.each(['current', 'legacy'] as const)(
  '%s journal survives client field and memo changes while preserving offline recovery',
  async (format) => {
    const storage = memoryStorage();
    let online = false;
    const deliver = vi.fn(async (_name: string, input: any) => ({ ...input, __typename: 'Note' }));
    const mutations = { edit: mutation<Note, { id: string; title: string }, Note>('Note') };
    const roots = { note: clientRoot('Note') };
    const makeClient = (updated: boolean) => {
      const client = createClient<[typeof roots, typeof mutations]>({
        mutations,
        persistence: createPersistence({ key: 'schema-evolution', online: () => online, storage }),
        roots,
        transport: { fetchById: async () => [], mutateDurably: deliver },
        types: [{ fields: { title: 'scalar' }, type: 'Note' }],
      }).registerClientSchema(
        clientSchema({
          typeExtensions: {
            Note: {
              defaults: () =>
                updated ? { annotation: '', newField: 'Default' } : { annotation: '' },
              view: dataView<Note & { annotation: string; newField?: string }>('Note')(
                updated
                  ? {
                      annotation: true,
                      label: memo({
                        resolve: (_note: Note, { title }) => `[${title}]`,
                        select: { title: true },
                      }),
                      newField: true as const,
                    }
                  : { annotation: true },
              ),
            },
          },
        }),
      );
      sessions.push(client.persistence!);
      return client;
    };
    const first = makeClient(false);
    await first.persistence!.ready;
    first.write('Note', { id: '1', title: 'Server' }, new Set(['id', 'title']));
    const legacyScope = first.dehydrate().scope;
    const pending = first.mutations.edit({
      input: { id: '1', title: 'Offline' },
      optimistic: { title: 'Offline' },
    });
    const completion = pending.catch(() => {});
    await pending.locallyPersisted;
    first.persistence!.dispose();
    await completion;
    if (format === 'legacy') {
      const entries = await storage.scan(`${JSON.stringify(['schema-evolution', 'journal'])}:`);
      await storage.writeBatch(
        entries.map(({ key, value }) => {
          const saved = value as { entry: { base: { scope: string }; scope: string } };
          saved.entry.scope = legacyScope;
          saved.entry.base.scope = legacyScope;
          return [key, saved];
        }),
      );
    }
    const reopened = makeClient(true);
    await reopened.persistence!.ready;
    expect(deliver).not.toHaveBeenCalled();
    expect(reopened.store.read(noteId)?.title).toBe('Offline');
    const Selected = view<Note & { label: string; newField: string }>()({
      label: true,
      newField: true,
    });
    expect(
      (await reopened.readView(Selected, reopened.ref('Note', '1', Selected))).data,
    ).toMatchObject({
      label: '[Offline]',
      newField: 'Default',
    });
    online = true;
    reopened.persistence!.retry();
    await waitFor(() => expect(deliver).toHaveBeenCalledOnce());
    await queued(reopened.persistence!, 0);
    expect(deliver.mock.calls[0][1]).toEqual({ id: '1', title: 'Offline' });
    expect(reopened.store.read(noteId)?.title).toBe('Offline');
  },
);

test.each(['scope', 'mutation'] as const)(
  'incompatible remote %s preserves the failed input without delivering it',
  async (change) => {
    const first = setup();
    const pending = first.client.mutations.edit({ input: { id: '1', title: 'Offline' } });
    const completion = pending.catch(() => {});
    await pending.locallyPersisted;
    first.session.dispose();
    await completion;
    const deliver = vi.fn();
    const reopened = createClient({
      hydrationScope: change === 'scope' ? 'different-backend' : undefined,
      mutations:
        change === 'mutation'
          ? {}
          : { edit: mutation<Note, { id: string; title: string }, Note>('Note') },
      persistence: createPersistence({
        key: 'account:1',
        online: () => true,
        storage: first.storage,
      }),
      roots: { note: clientRoot('Note') },
      transport: { fetchById: async () => [], mutateDurably: deliver },
      types: [{ fields: { title: 'scalar' }, type: 'Note' }],
    });
    sessions.push(reopened.persistence!);
    await reopened.persistence!.ready;
    await waitFor(() =>
      expect(reopened.persistence!.getSnapshot().mutations[0]?.status).toBe('failed'),
    );
    expect(reopened.persistence!.getSnapshot().mutations[0]?.input).toEqual({
      id: '1',
      title: 'Offline',
    });
    expect(deliver).not.toHaveBeenCalled();
  },
);

const legacyScope = (moduleName: string) => JSON.stringify({ moduleName, roots: {}, types: [] });

test.each([true, false])(
  'a generated scope digest accepts mutations saved with its own metadata only (same=%s)',
  async (same) => {
    const first = setup({ hydrationScope: legacyScope('@org/notes') });
    const pending = first.client.mutations.edit({ input: { id: '1', title: 'Offline' } });
    const completion = pending.catch(() => {});
    await pending.locallyPersisted;
    first.session.dispose();
    await completion;

    const digest = createHash('sha256')
      .update(legacyScope(same ? '@org/notes' : '@org/other'))
      .digest('hex');
    const reopened = setup({
      hydrationScope: `sha256:${digest}`,
      online: () => true,
      storage: first.storage,
    });
    await reopened.session.ready;
    if (same) {
      await waitFor(() => expect(reopened.mutate).toHaveBeenCalledOnce());
      expect(reopened.mutate.mock.calls[0][1]).toEqual({ id: '1', title: 'Offline' });
    } else {
      await waitFor(() =>
        expect(reopened.session.getSnapshot().mutations[0]?.status).toBe('failed'),
      );
      expect(reopened.mutate).not.toHaveBeenCalled();
    }
  },
);

test('a mutation saved as delivery finishes wakes the queue without storage notifications', async () => {
  const storage = memoryStorage();
  storage.subscribe = undefined;
  const { client, mutate } = setup({
    mutate: async () => {
      throw new FateRequestError('BAD_REQUEST', 'Invalid input');
    },
    online: () => true,
    storage,
  });
  const input = { id: '1', title: 'Saved' };
  expect((await client.mutations.edit({ input })).error).toMatchObject({ code: 'BAD_REQUEST' });
  const second = client.mutations.edit({ input });
  void second.catch(() => {});
  await second.locallyPersisted;
  await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
  expect((await second).error).toMatchObject({ code: 'BAD_REQUEST' });
});

test('a failed journal reread after saving preserves both mutation promises', async () => {
  const storage = memoryStorage();
  const { read, writeBatch } = storage;
  let committed = false;
  let failed = false;
  storage.writeBatch = async (entries) => {
    await writeBatch(entries);
    committed ||= entries.some(([key]) => key.includes('journal'));
  };
  storage.read = async (key) => {
    if (committed && !failed && key === 'account:1') {
      failed = true;
      throw new Error('Transient read failure');
    }
    return read(key);
  };
  let online = false;
  const { client, mutate, session } = setup({ online: () => online, storage });
  const input = { id: '1', title: 'Saved' };
  const submission = client.mutations.edit({ input });
  const completion = expect(submission).resolves.toMatchObject({ result: input });
  await expect(submission.locallyPersisted).resolves.toBeUndefined();
  expect(session.getSnapshot().mutations).toMatchObject([{ input, status: 'queued' }]);
  online = true;
  session.retry();
  await completion;
  expect(failed).toBe(true);
  expect(mutate).toHaveBeenCalledOnce();
});

test('failed durable admission rejects the local milestone and permits a later retry', async () => {
  const current = setup();
  await current.session.ready;
  const write = current.storage.writeBatch;
  current.storage.writeBatch = async (entries) => {
    if (entries.some(([key]) => key.includes('journal'))) {
      throw new Error('Disk full');
    }
    await write(entries);
  };
  const submission = current.client.mutations.edit({ input: { id: '1', title: 'Unsaved' } });
  await Promise.all([
    expect(submission.locallyPersisted).rejects.toThrow('Disk full'),
    expect(submission).rejects.toThrow('Disk full'),
  ]);
  expect(current.mutate).not.toHaveBeenCalled();
  expect(current.session.getSnapshot().mutations).toHaveLength(0);
  current.storage.writeBatch = write;
  const retry = current.client.mutations.edit({ input: { id: '1', title: 'Retry' } });
  const completion = retry.catch(() => {});
  await retry.locallyPersisted;
  current.session.dispose();
  await completion;
});

const localized = view<Note>()({
  english: alias('title', { args: { locale: 'en' } }),
  french: alias('title', { args: { locale: 'fr' } }),
});

test('an unsupported mutation selection fails before journaling or delivery', async () => {
  const { client, mutate, session, storage } = setup();
  await session.ready;
  const write = vi.spyOn(storage, 'writeBatch');
  const submission = client.mutations.edit({
    input: { id: '1', title: 'One' },
    view: localized,
  });
  void submission.catch(() => {});
  await expect(submission.locallyPersisted).rejects.toThrow(/native alias support/);
  await expect(submission).rejects.toThrow(/native alias support/);
  expect(write).not.toHaveBeenCalled();
  expect(mutate).not.toHaveBeenCalled();
});

test('an incompatible saved selection fails without blocking the next mutation', async () => {
  const first = setup({ supportsAliases: true });
  const pending = first.client.mutations.edit({
    input: { id: '1', title: 'One' },
    view: localized,
  });
  void pending.catch(() => {});
  await pending.locallyPersisted;
  const input = { id: '2', title: 'Two' };
  const next = first.client.mutations.edit({ input });
  void next.catch(() => {});
  await next.locallyPersisted;
  first.session.dispose();

  const { mutate, session } = setup({ online: () => true, storage: first.storage });
  await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
  expect(mutate.mock.calls[0][1]).toEqual(input);
  await queued(session, 1);
  const [failed] = session.getSnapshot().mutations;
  expect(failed).toMatchObject({
    error: expect.stringMatching(/native alias support/),
    status: 'failed',
  });
  await session.discard(failed.id);
  await queued(session, 0);
});

test('invalid durable input rejects the local milestone before storage or delivery', async () => {
  const current = setup();
  await current.session.ready;
  const write = vi.spyOn(current.storage, 'writeBatch');
  const submission = current.client.mutations.edit({
    // @ts-expect-error Exercise persistence validation with a non-serializable mutation input.
    input: { id: '1', title: () => {} },
  });
  await Promise.all([
    expect(submission.locallyPersisted).rejects.toThrow(),
    expect(submission).rejects.toThrow(),
  ]);
  expect(write).not.toHaveBeenCalled();
  expect(current.mutate).not.toHaveBeenCalled();
});

test('invalid durable delete rejects local admission without saving a journal entry', async () => {
  const storage = memoryStorage();
  const mutations = { remove: mutation<Note, { slug: string }, Note>('Note') };
  const deliver = vi.fn();
  const client = createClient<[Record<never, never>, typeof mutations]>({
    mutations,
    persistence: createPersistence({ key: 'invalid-delete', online: () => false, storage }),
    transport: { fetchById: async () => [], mutateDurably: deliver },
    types: [{ type: 'Note' }],
  });
  sessions.push(client.persistence!);
  await client.persistence!.ready;
  const write = vi.spyOn(storage, 'writeBatch');
  const pending = client.mutations.remove({ delete: true, input: { slug: 'hello' } });
  const completion = pending.catch((error: unknown) => error);
  const persisted = pending.locallyPersisted.then(
    () => true,
    () => false,
  );
  await completion;
  expect(await persisted).toBe(false);
  expect(write).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
  expect(client.persistence!.getSnapshot().mutations).toEqual([]);
});

test('remote rejection does not undo an already committed local milestone', async () => {
  const current = setup({
    mutate: async () => {
      throw new FateRequestError('BAD_REQUEST', 'Rejected');
    },
    online: () => true,
  });
  const submission = current.client.mutations.edit({ input: { id: '1', title: 'Rejected' } });
  await expect(submission.locallyPersisted).resolves.toBeUndefined();
  expect((await submission).error?.message).toBe('Rejected');
  await expect(submission.locallyPersisted).resolves.toBeUndefined();
});

test.each([false, undefined])(
  'non-durable calls reject the local milestone (persist=%s)',
  async (persist) => {
    const current = setup({ durableMutations: [] });
    const submission = current.client.mutations.edit({
      input: { id: '1', title: 'Online' },
      persist,
    });
    await expect(submission.locallyPersisted).rejects.toThrow('not persisted');
    expect((await submission).result?.title).toBe('Online');
  },
);

test('LRU-only flushes do not rewrite pending mutation recovery graphs', async () => {
  const current = setup();
  const readRequest = { note: { id: '1', view: NoteView } };
  await current.client.request(readRequest);
  await current.session.flush();
  const submission = current.client.mutations
    .edit({ input: { id: '1', title: 'Pending' }, optimistic: { title: 'Pending' } })
    .catch(() => {});
  await queued(current.session);
  await current.session.flush();
  const writeBatch = vi.spyOn(current.storage, 'writeBatch');
  await current.client.request(readRequest, { persist: { maxAge: 60_000 } });
  await current.session.flush();
  const journalWrites = writeBatch.mock.calls.flatMap(([entries]) =>
    entries.filter(([key]) => key === 'account:1' || key.startsWith('["account:1","journal"]:')),
  );
  expect(journalWrites).toHaveLength(0);
  current.session.dispose();
  await submission;
});

test('draining queued confirmations checkpoints the cache once', async () => {
  let online = false;
  const current = setup({ online: () => online });
  const readRequest = { note: { id: '1', view: NoteView } };
  await current.client.request(readRequest);
  await current.session.flush();
  const submissions = Array.from({ length: 8 }, (_, index) =>
    current.client.mutations.edit({
      input: { id: '1', title: `Update ${index}` },
      optimistic: { title: `Update ${index}` },
    }),
  );
  await queued(current.session, submissions.length);
  await current.session.flush();
  const writeBatch = vi.spyOn(current.storage, 'writeBatch');
  online = true;
  current.session.retry();
  await Promise.all(submissions);
  await waitFor(() => {
    const nodeBatches = writeBatch.mock.calls.filter(([entries]) =>
      entries.some(([key]) => key.includes(':node:r:')),
    );
    expect(nodeBatches).toHaveLength(1);
  });
  await queued(current.session, 0);
});

test.each([
  [false, { id: 'temporary' }],
  [true, { id: 'temporary' }],
  [false, {}],
  [true, {}],
] as const)(
  'missing optimistic fields wait for durable confirmation (restored=%s, optimistic=%j)',
  async (restored, optimistic) => {
    let online = false;
    const options = {
      mutate: async () => ({ __typename: 'Note', id: '1' }),
      online: () => online,
    };
    const first = setup(options);
    const submission = first.client.mutations
      .edit({
        input: { id: 'temporary', title: 'Draft' },
        optimistic,
        view: NoteView,
      })
      .catch(() => {});
    await queued(first.session);
    if (restored) {
      first.session.dispose();
      await submission;
    }
    const current = restored ? setup({ ...options, storage: first.storage }) : first;
    await current.session.ready;
    const read = Promise.resolve(
      current.client.readView(NoteView, current.client.ref('Note', 'temporary', NoteView)),
    );
    // Allow a mistakenly started fetch to run through the restoration barrier.
    await Promise.resolve();
    expect(current.fetchById).not.toHaveBeenCalled();
    online = true;
    current.session.retry();
    await expect(read).resolves.toMatchObject({ data: { id: '1', title: 'Server' } });
    await submission;
    expect(current.fetchById).toHaveBeenCalledTimes(1);
    expect(current.fetchById.mock.calls[0]).toEqual(['Note', ['1'], new Set(['title']), undefined]);
  },
);

test.each(['reject', 'discard', 'disconnect', 'dispose'] as const)(
  'durable %s releases reads waiting on optimistic fields',
  async (outcome) => {
    let online = false;
    const { client, fetchById, session } = setup({
      mutate: async () => {
        throw new FateRequestError('BAD_REQUEST', 'Rejected');
      },
      online: () => online,
    });
    const submission = client.mutations
      .edit({
        input: { id: '1', title: 'Draft' },
        optimistic: { id: '1' },
      })
      .catch(() => {});
    await queued(session);
    const read = Promise.resolve(client.readView(NoteView, client.ref('Note', '1', NoteView)));
    const settled = read.then(
      () => 'fulfilled',
      () => 'rejected',
    );
    await Promise.resolve();
    expect(fetchById).not.toHaveBeenCalled();
    if (outcome === 'reject') {
      online = true;
      session.retry();
    } else if (outcome === 'discard') {
      await session.discard(session.getSnapshot().mutations[0].id);
    } else if (outcome === 'disconnect') {
      session.setConnected!(false);
    } else {
      session.dispose();
    }
    await expect(settled).resolves.toBe(outcome === 'dispose' ? 'rejected' : 'fulfilled');
    await submission;
    expect(client.store.hasOptimisticUpdates).toBe(false);
    expect(fetchById).toHaveBeenCalledTimes(outcome === 'dispose' ? 0 : 1);
  },
);

test('restores cached coverage before requests and direct view reads start', async () => {
  const first = setup();
  await first.session.ready;
  await first.client.request({ note: { id: '1', view: NoteView } });
  await first.session.flush();
  first.session.dispose();
  const next = setup({ storage: first.storage });
  const request = next.client.request({ note: { id: '1', view: NoteView } });
  const result = await next.client.readView(NoteView, next.client.ref('Note', '1', NoteView));
  await request;
  expect(result.data).toMatchObject({ title: 'Server' });
  expect(next.fetchById).not.toHaveBeenCalled();
});

test('journals before sending, restores optimistic state, and replays in order after restart', async () => {
  const first = setup();
  await first.session.ready;
  first.client.write('Note', { id: '1', title: 'Original' }, new Set(['id', 'title']));
  const pending = ['A', 'B'].map((title) =>
    first.client.mutations
      .edit({ input: { id: '1', title }, optimistic: { title } })
      .catch(() => {}),
  );
  await queued(first.session, 2);
  await first.session.flush();
  expect(first.client.store.read(noteId)?.title).toBe('B');
  expect(first.mutate).not.toHaveBeenCalled();
  first.session.dispose();
  await Promise.all(pending);
  let online = false;
  const next = setup({ online: () => online, storage: first.storage });
  await next.session.ready;
  expect(next.client.store.read(noteId)?.title).toBe('B');
  online = true;
  next.session.retry();
  await queued(next.session, 0);
  expect(next.mutate.mock.calls.map((call) => call[1].title)).toEqual(['A', 'B']);
  expect(next.client.store.read(noteId)?.title).toBe('B');
});

test('lost responses reuse identity and execute one logical effect', async () => {
  const receipts = new Map<string, unknown>();
  let effects = 0;
  const { client, mutate, session } = setup({
    mutate: async (input, identity) => {
      expect(identity?.scope).toBe('account:1');
      if (receipts.has(identity!.id)) {
        return receipts.get(identity!.id);
      }
      effects++;
      receipts.set(identity!.id, { ...input, __typename: 'Note' });
      throw new TypeError('Response lost after commit');
    },
    online: () => true,
  });
  const response = await client.mutations.edit({ input: { id: '1', title: 'Saved' } });
  expect(response.result?.title).toBe('Saved');
  expect(effects).toBe(1);
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(mutate.mock.calls[0][3]).toEqual(mutate.mock.calls[1][3]);
  expect(session.getSnapshot().mutations).toHaveLength(0);
});

test('preserves the original error code when another tab delivers a saved mutation', async () => {
  const first = setup();
  const pending = first.client.mutations.edit({ input: { id: '1', title: 'Edit' } });
  await pending.locallyPersisted;
  const second = setup({
    mutate: async () => {
      throw new FateRequestError('NOT_FOUND', 'Note deleted.');
    },
    online: () => true,
    storage: first.storage,
  });
  await expect(pending).resolves.toMatchObject({
    error: { code: 'NOT_FOUND', message: 'Note deleted.', status: 404 },
  });
  expect(first.mutate).not.toHaveBeenCalled();
  expect(second.mutate).toHaveBeenCalledOnce();
});

test('multiple clients share one delivery lock and both observe confirmation', async () => {
  const storage = memoryStorage();
  const effect = vi.fn(async (input) => ({ ...input, __typename: 'Note' }));
  const first = setup({ mutate: effect, online: () => true, storage });
  const second = setup({ mutate: effect, online: () => true, storage });
  await Promise.all([first.session.ready, second.session.ready]);
  const results = await Promise.all([
    first.client.mutations.edit({ input: { id: '1', title: 'A' }, optimistic: { title: 'A' } }),
    second.client.mutations.edit({ input: { id: '1', title: 'B' }, optimistic: { title: 'B' } }),
  ]);
  expect(results.map((result) => result.result?.title)).toEqual(['A', 'B']);
  expect(effect).toHaveBeenCalledTimes(2);
  await queued(first.session, 0);
  await queued(second.session, 0);
  expect(first.client.store.read(noteId)?.title).toBe('B');
  expect(second.client.store.read(noteId)?.title).toBe('B');
});

const queueEdit = ({ client }: ReturnType<typeof setup>, id: string) => {
  const edit = client.mutations.edit({ input: { id, title: id } });
  void edit.catch(() => {});
  return edit.locallyPersisted;
};

test.each([
  ['adding', ['Message'], ['Message', 'Preview']],
  ['removing', ['Message', 'Preview'], ['Message']],
  ['renaming', ['Message'], ['Preview']],
] as const)(
  '%s an excluded type preserves reads and durable writes across tabs',
  async (_, before, after) => {
    const storage = memoryStorage();
    const open = (extraTypes: ReadonlyArray<string>) =>
      setup({ extraTypes, filter: (type) => type === 'Note', hydrationScope: 'v1', storage });
    const first = open(before);
    const request = { note: { id: '1', view: NoteView } };
    await first.client.request(request);
    await first.session.flush();
    await queueEdit(first, 'before');

    const next = open(after);
    await next.session.ready;
    await queueEdit(first, 'older tab');
    await queueEdit(next, 'newer tab');
    await next.client.request(request, { mode: 'cache-first' });
    expect(next.fetchById).not.toHaveBeenCalled();
    expect(next.client.store.read(noteId)?.title).toBe('Server');
    first.session.dispose();
    next.session.dispose();

    const reopened = open(after);
    await reopened.session.ready;
    expect(reopened.session.getSnapshot().mutations.map(({ input }) => input)).toEqual(
      ['before', 'older tab', 'newer tab'].map((id) => ({ id, title: id })),
    );
  },
);

test.each(['base scope', 'first exclusion'] as const)(
  'changing the %s still blocks stale durable writes with the same included types',
  async (change) => {
    const options = {
      filter: (type: string) => type === 'Note',
      hydrationScope: 'v1',
      storage: memoryStorage(),
    };
    const first = setup({ ...options, extraTypes: change === 'base scope' ? ['Message'] : [] });
    await first.session.ready;
    const next = setup({
      ...options,
      extraTypes: ['Message'],
      hydrationScope: change === 'base scope' ? 'v2' : 'v1',
    });
    await next.session.ready;
    await expect(queueEdit(first, 'stale')).rejects.toThrow('configuration changed in another tab');
  },
);

test('legacy excluded names cannot match included names and the reset preserves drafts and edits', async () => {
  const storage = memoryStorage();
  const open = (include: string) => {
    const tab = setup({
      extraTypes: ['Memo'],
      filter: (type) => type === include,
      hydrationScope: 'v1',
      storage,
    });
    const client = tab.client.registerClientSchema(
      clientSchema({
        roots: { draft: { id: 'main', type: 'Draft' } },
        types: {
          Draft: {
            defaults: (id) => ({ id, title: '' }),
            view: dataView<{ id: string; title: string }>('Draft')({ id: true, title: true }),
          },
        },
      }),
      ({ mutation }) => ({
        saveDraft: mutation('Draft', {
          resolve: ({ store }) => store.update('Draft', 'main', { title: 'Local' }),
        }),
      }),
    );
    return { ...tab, client };
  };
  const first = open('Note');
  await first.client.request({ note: { id: '1', view: NoteView } });
  await first.client.mutations.saveDraft();
  await queueEdit(first, 'queued');
  await first.session.flush();
  first.session.dispose();

  // 3.1 stored the excluded type names in the second tuple slot.
  const prefix = `${JSON.stringify(['account:1', 'cache-v2'])}:`;
  expect(JSON.stringify(await storage.scan(prefix))).toContain('Server');
  const key = prefix + 'scope';
  const scope = (await storage.read(key)) as { bytes: number };
  await storage.writeBatch([[key, { ...scope, value: ['3:v1', '4:Memo'] }]]);
  const next = open('Memo');
  await next.session.ready;
  expect(JSON.stringify(await storage.scan(prefix))).not.toContain('Server');
  expect(next.client.store.read('Draft:main')?.title).toBe('Local');
  expect(next.session.getSnapshot().mutations[0].input).toEqual({ id: 'queued', title: 'queued' });
});

test('a new filter drops old rollback data and preserves the queued edit', async () => {
  const first = setup();
  await first.client.request({ note: { id: '1', view: NoteView } });
  const pending = first.client.mutations.edit({ input: { id: '1', title: 'Queued' } });
  const completion = pending.catch(() => {});
  await pending.locallyPersisted;
  const { client, session, storage } = setup({ filter: () => false, storage: first.storage });
  await session.ready;
  expect(client.store.read(noteId)?.title).toBeUndefined();
  expect(JSON.stringify(await storage.scan(''))).not.toContain('Server');
  expect(session.getSnapshot().mutations[0].input).toEqual({ id: '1', title: 'Queued' });
  first.session.dispose();
  await completion;
});

test('a different tab can confirm a filtered mutation without saving its response', async () => {
  const storage = memoryStorage();
  const writes = vi.spyOn(storage, 'writeBatch');
  let online = false;
  const filter = vi.fn(() => false);
  const mutate = vi.fn(async () => ({ __typename: 'Note', id: '1', title: 'Server title' }));
  const first = setup({ filter, mutate, online: () => online, storage });
  await first.client.request({ note: { id: '1', view: NoteView } });
  const pending = first.client.mutations.edit({
    input: { id: '1', title: 'Client title' },
    view: NoteView,
  });
  await pending.locallyPersisted;
  const second = setup({ filter, mutate, online: () => true, storage });
  await second.session.ready;
  await waitFor(() => expect(second.client.store.read(noteId)?.title).toBe('Server title'));
  online = true;
  first.session.retry();
  expect((await pending).result?.title).toBe('Server title');
  expect(first.client.store.read(noteId)?.title).toBe('Server title');
  expect(JSON.stringify(writes.mock.calls)).not.toContain('Server');
  expect(second.mutate).toHaveBeenCalledOnce();
  expect(first.mutate.mock.calls[0][3]).toMatchObject({ replayOnly: true });
});

test('cross-tab notifications received during refresh are reconciled', async () => {
  const storage = memoryStorage();
  const writer = setup({ storage: { ...storage, subscribe: undefined } });
  const seeded = Array.from({ length: 63 }, (_, index) =>
    writer.client.mutations
      .edit({ input: { id: String(index), title: `Seed ${index}` } })
      .catch(() => {}),
  );
  await queued(writer.session, seeded.length);
  let notify!: () => void;
  const observer = setup({
    storage: {
      ...storage,
      subscribe: (_key, listener) => {
        notify = listener;
        return () => {};
      },
    },
  });
  await observer.session.ready;
  expect(observer.session.getSnapshot().mutations).toHaveLength(seeded.length);

  const added = writer.client.mutations
    .edit({ input: { id: '63', title: 'Added 63' } })
    .catch(() => {});
  await queued(writer.session, seeded.length + 1);
  notify();
  await storage.exclusive('account:1:write', async () => {
    const header = (await storage.read('account:1')) as {
      nextSequence: number;
      revision: string;
      version: 2;
    };
    const prefix = `${JSON.stringify(['account:1', 'journal'])}:`;
    const entries = await storage.scan(prefix, undefined, 100);
    const stored = structuredClone(entries.at(-1)!.value) as {
      bytes: number;
      entry: { id: string };
    };
    const id = crypto.randomUUID();
    stored.entry.id = id;
    const key = `${prefix}${String(header.nextSequence).padStart(16, '0')}:${id}`;
    await storage.writeBatch([
      [key, stored],
      [
        'account:1',
        { ...header, nextSequence: header.nextSequence + 1, revision: crypto.randomUUID() },
      ],
    ]);
  });
  notify();
  await queued(observer.session, seeded.length + 2);

  writer.session.dispose();
  observer.session.dispose();
  await Promise.all([...seeded, added]);
});

test('terminal rejection rolls back after a restart and preserves its input for inspection', async () => {
  const first = setup();
  await first.session.ready;
  first.client.write('Note', { id: '1', title: 'Original' }, new Set(['id', 'title']));
  const pending = first.client.mutations
    .edit({ input: { id: '1', title: 'Invalid' }, optimistic: { title: 'Invalid' } })
    .catch(() => {});
  await queued(first.session);
  first.session.dispose();
  await pending;
  const next = setup({
    mutate: async () => {
      throw new FateRequestError('BAD_REQUEST', 'Invalid title');
    },
    online: () => true,
    storage: first.storage,
  });
  await waitFor(() => expect(next.session.getSnapshot().mutations[0]?.status).toBe('failed'));
  expect(next.client.store.read(noteId)?.title).toBe('Original');
  await next.session.discard(next.session.getSnapshot().mutations[0].id);
  await queued(next.session, 0);
});

test('persist false uses the existing action API without journaling or identity', async () => {
  const { client, mutate, session } = setup({ durable: false });
  const result = await client.actions.edit(null, {
    input: { id: '1', title: 'Immediate' },
    persist: false,
  });
  expect(result.result?.title).toBe('Immediate');
  expect(mutate.mock.calls[0][3]).toBeUndefined();
  expect(session.getSnapshot().mutations).toHaveLength(0);
});

test('defaults to immediate delivery without a durable adapter and still restores saved reads', async () => {
  const first = setup({ durable: false, online: () => true });
  const request = { note: { id: '1', view: NoteView } };
  await first.session.ready;
  expect(first.session.getSnapshot().error).toBeUndefined();

  const result = await first.client.mutations.edit({ input: { id: '1', title: 'Immediate' } });
  expect(result.result?.title).toBe('Immediate');
  expect(first.mutate).toHaveBeenCalledOnce();
  expect(first.mutate.mock.calls[0][3]).toBeUndefined();
  expect(first.session.getSnapshot().mutations).toHaveLength(0);

  await first.client.request(request, { mode: 'network-only' });
  await first.session.flush();
  const reopened = setup({ durable: false, storage: first.storage });
  const { note } = await reopened.client.request(request);
  expect((await reopened.client.readView(NoteView, note)).data.title).toBe('Server');
  expect(reopened.fetchById).not.toHaveBeenCalled();
});

test('explicit GraphQL client errors fail durable delivery once and roll back optimism', async () => {
  const error = new GraphQLRequestError(
    [{ extensions: { http: { status: 409 } }, message: 'ongoing-invasion' }],
    { status: 200 },
  );
  const { client, mutate, session } = setup({
    mutate: async () => {
      throw error;
    },
    online: () => true,
  });
  await session.ready;
  client.write('Note', { id: '1', title: 'Original' }, new Set(['id', 'title']));
  const result = client.mutations.edit({
    input: { id: '1', title: 'Invalid' },
    optimistic: { title: 'Optimistic' },
  });
  void result.catch(() => {});
  await waitFor(() => expect(session.getSnapshot().mutations[0]?.status).toBe('failed'));
  await expect(result).resolves.toMatchObject({
    error: { message: 'ongoing-invasion' },
    result: undefined,
  });
  expect(client.store.read(noteId)?.title).toBe('Original');
  expect(mutate).toHaveBeenCalledTimes(1);
});

test('unclassified GraphQL errors remain retryable for durable delivery', async () => {
  let attempts = 0;
  const { client, mutate } = setup({
    mutate: async (input) => {
      if (++attempts === 1) {
        throw new GraphQLRequestError([{ message: 'Temporary execution failure' }], {
          status: 200,
        });
      }
      return { ...input, __typename: 'Note' };
    },
    online: () => true,
  });
  await expect(
    client.mutations.edit({
      input: { id: '1', title: 'Confirmed' },
      optimistic: { title: 'Optimistic' },
    }),
  ).resolves.toMatchObject({ error: undefined, result: { title: 'Confirmed' } });
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(client.store.read(noteId)?.title).toBe('Confirmed');
});

test('storage failure prevents execution and optimistic writes', async () => {
  const storage = memoryStorage();
  storage.writeBatch = async () => {
    throw new Error('Quota exceeded');
  };
  const { client, mutate } = setup({ online: () => true, storage });
  await expect(
    client.mutations.edit({ input: { id: '1', title: 'A' }, optimistic: { title: 'A' } }),
  ).rejects.toThrow('Quota exceeded');
  expect(mutate).not.toHaveBeenCalled();
  expect(client.store.read(noteId)).toBeUndefined();
});

test('a local commit failure is terminal and is not accepted by a receipt retry', async () => {
  const { client, mutate, session } = setup({
    mutate: async () => ({ __typename: 'Note', title: 'Missing ID' }),
    online: () => true,
  });
  const submission = client.mutations.edit({
    input: { id: '1', title: 'Saved' },
    optimistic: { title: 'Optimistic' },
  });

  await expect(submission).rejects.toThrow("Missing 'id'");
  await waitFor(() => expect(session.getSnapshot().mutations[0]?.status).toBe('failed'));
  session.retry();
  await new Promise<void>((resolve) => setTimeout(resolve, 30));

  expect(mutate).toHaveBeenCalledTimes(1);
  expect(client.store.read(noteId)).toBeUndefined();
});

test('unsupported transport fails before executing and account keys isolate the journal', async () => {
  const first = setup({ durable: false, online: () => true });
  const response = await first.client.mutations.edit({
    input: { id: '1', title: 'A' },
    persist: true,
  });
  expect(response.error?.message).toMatch(/idempotency/i);
  expect(first.mutate).not.toHaveBeenCalled();
  expect(first.session.getSnapshot().mutations).toEqual([]);
  expect(await first.storage.read('account:1')).toBeUndefined();
  const second = setup({ key: 'account:2', online: () => true, storage: first.storage });
  await second.session.ready;
  expect(second.session.getSnapshot().mutations).toHaveLength(0);
  expect(second.client.store.read(noteId)).toBeUndefined();
});

const openError = new Error('Storage unavailable');
const failToOpen = async () => {
  throw openError;
};
const unavailableStorage = () => ({
  ...memoryStorage(),
  read: failToOpen,
  scan: failToOpen,
  writeBatch: failToOpen,
});

test.each(['cache-first', 'network-only'] as const)(
  'a %s request can fetch and release records when storage cannot open',
  async (mode) => {
    const { client, fetchById, session } = setup({ storage: unavailableStorage() });
    const { note } = await client.request({ note: { id: '1', view: NoteView } }, { mode });
    expect(fetchById).toHaveBeenCalledOnce();
    expect((await client.readView(NoteView, note)).data.title).toBe('Server');
    await expect(session.ready).rejects.toBe(openError);
    expect(session.getSnapshot()).toMatchObject({ error: openError, status: 'error' });
    client.gc();
    expect(client.store.read(noteId)).toBeUndefined();
  },
);

test('a view can load missing fields during a failed restore and reuse them from memory', async () => {
  const { client, fetchById } = setup({ storage: unavailableStorage() });
  const ref = client.ref('Note', '1', NoteView);
  expect((await client.readView(NoteView, ref)).data.title).toBe('Server');
  expect(client.peekView(NoteView, ref)?.data.title).toBe('Server');
  expect((await client.readView(NoteView, ref)).data.title).toBe('Server');
  expect(fetchById).toHaveBeenCalledOnce();
});

test('a read started during journal reconciliation survives a late startup failure', async () => {
  const storage = memoryStorage();
  storage.subscribe = () => {
    throw openError;
  };
  const { client, session } = setup({ storage });
  let read: Promise<unknown> | undefined;
  session.subscribe(() => {
    if (session.getSnapshot().status === 'ready') {
      read ??= client.request({ note: { id: '1', view: NoteView } });
    }
  });
  await expect(session.ready).rejects.toBe(openError);
  await expect(read).resolves.toMatchObject({ note: { id: '1' } });
});

test('cache-only observers stay in memory when persistence cannot open', async () => {
  const { client, fetchById } = setup({ storage: unavailableStorage() });
  const observer = client.observeRequest(
    { note: { id: '1', view: NoteView } },
    { mode: 'cache-only' },
  );
  const stop = observer.subscribe(() => {});
  try {
    await waitFor(() =>
      expect(observer.getSnapshot()).toMatchObject({
        error: undefined,
        isFetching: false,
        status: 'missing',
      }),
    );
    expect(fetchById).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

test('a failed restore still allows a background refresh of in-memory data', async () => {
  const { client, fetchById } = setup({ storage: unavailableStorage() });
  client.write('Note', { id: '1', title: 'Cached' }, new Set(['id', 'title']));
  const read = client.request(
    { note: { id: '1', view: NoteView } },
    { mode: 'stale-while-revalidate' },
  );
  await read;
  await read.revalidation;
  expect(fetchById).toHaveBeenCalledOnce();
  expect(client.store.read(noteId)?.title).toBe('Server');
});

test.each([true, false])(
  'storage failure allows immediate writes (durable transport: %s)',
  async (durable) => {
    const { client, mutate } = setup({ durable, storage: unavailableStorage() });
    const { result } = await client.mutations.edit({
      input: { id: '1', title: 'Edited' },
      persist: durable ? false : undefined,
    });
    expect(result?.title).toBe('Edited');
    expect(mutate).toHaveBeenCalledOnce();
  },
);

test('storage failure rejects durable writes without sending them', async () => {
  const { client, mutate } = setup({ online: () => true, storage: unavailableStorage() });
  const edit = client.mutations.edit({ input: { id: '1', title: 'Edited' } });
  await expect(edit).rejects.toBe(openError);
  await expect(edit.locallyPersisted).rejects.toBe(openError);
  expect(mutate).not.toHaveBeenCalled();
});

test('client state reads its defaults but cannot be saved over unreadable state', async () => {
  const draft = dataView<{ id: string; text: string }>('Draft')({ id: true, text: true });
  const schema = clientSchema({
    roots: { draft: { id: 'main', type: 'Draft' } },
    types: { Draft: { defaults: (id) => ({ id, text: 'Default' }), view: draft } },
  });
  // Writing works here, so only fate can protect the saved state it failed to read.
  const writeBatch = vi.fn(async () => {});
  const client = createClient({
    persistence: createPersistence({
      key: 'account:1',
      online: () => true,
      storage: { ...unavailableStorage(), writeBatch },
    }),
  }).registerClientSchema(schema, ({ mutation }) => ({
    save: mutation('Draft', {
      resolve: ({ store }) => store.update('Draft', 'main', { text: 'Edited' }),
    }),
  }));
  sessions.push(client.persistence!);
  const DraftView = view<EntityOf<typeof client, 'Draft'>>()({ id: true, text: true });

  await expect(client.mutations.save()).rejects.toThrow(openError);
  const result = await client.request({ draft: { view: DraftView } });
  expect((await client.readView(DraftView, result.draft)).data.text).toBe('Default');
  expect(writeBatch).not.toHaveBeenCalled();
});

test('corrupt data blocks restore without overwriting the journal', async () => {
  const storage = memoryStorage();
  await storage.writeBatch([['account:1', { mutations: ['corrupt'], version: 999 }]]);
  const { client, mutate, session } = setup({ online: () => true, storage });
  await expect(session.ready).rejects.toThrow(/corrupt/);
  const { note } = await client.request({ note: { id: '1', view: NoteView } });
  expect((await client.readView(NoteView, note)).data.title).toBe('Server');
  await expect(client.mutations.edit({ input: { id: '1', title: 'A' } })).rejects.toThrow(
    /corrupt/,
  );
  expect(mutate).not.toHaveBeenCalled();
  expect(await storage.read('account:1')).toEqual({ mutations: ['corrupt'], version: 999 });
});

test('captures caller input before async restore and refuses unserializable commands', async () => {
  const { client, mutate, session } = setup({ online: () => true });
  const input = { id: '1', title: 'At invocation' };
  const pending = client.mutations.edit({ input });
  input.title = 'Changed later';
  expect((await pending).result?.title).toBe('At invocation');
  await expect(
    // @ts-expect-error Exercise persistence validation with a non-serializable mutation input.
    client.mutations.edit({ input: { id: '1', title: () => {} } }),
  ).rejects.toThrow();
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(session.getSnapshot().mutations).toHaveLength(0);
});

test('an attempted command cannot be discarded while its remote outcome is unknown', async () => {
  const response = Promise.withResolvers<unknown>();
  const { client, session } = setup({ mutate: () => response.promise, online: () => true });
  const pending = client.mutations.edit({ input: { id: '1', title: 'A' } });
  await waitFor(() => expect(session.getSnapshot().mutations[0]?.status).toBe('sending'));
  const id = session.getSnapshot().mutations[0].id;
  await expect(session.discard(id)).rejects.toThrow(/may have committed remotely/);
  response.resolve({ id: '1', title: 'A' });
  expect((await pending).result?.title).toBe('A');
});

test('publishes sending while delivery is in flight without storage subscriptions', async () => {
  const response = Promise.withResolvers<unknown>();
  const storage = { ...memoryStorage(), subscribe: undefined };
  const { client, mutate, session } = setup({
    mutate: () => response.promise,
    online: () => true,
    storage,
  });
  const pending = client.mutations.edit({ input: { id: '1', title: 'Pending' } });
  await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
  expect(session.getSnapshot().mutations[0]?.status).toBe('sending');
  response.resolve({ __typename: 'Note', id: '1', title: 'Saved' });
  expect((await pending).result?.title).toBe('Saved');
});

test('acknowledgement write failure keeps the same identity until receipt storage recovers', async () => {
  const storage = memoryStorage();
  const writeBatch = storage.writeBatch;
  let failed = false;
  storage.writeBatch = async (entries) => {
    if (
      !failed &&
      entries.some(
        ([, value]) =>
          (value as { entry?: { status: string } } | undefined)?.entry?.status === 'confirmed',
      )
    ) {
      failed = true;
      throw new Error('Disk temporarily unavailable');
    }
    await writeBatch(entries);
  };
  const { client, mutate } = setup({ online: () => true, storage });
  expect((await client.mutations.edit({ input: { id: '1', title: 'Saved' } })).result?.title).toBe(
    'Saved',
  );
  expect(failed).toBe(true);
  expect(mutate.mock.calls[0][3]).toEqual(mutate.mock.calls[1][3]);
});

test('GC can collect unrelated data while retaining durable optimistic records', async () => {
  const { client, session } = setup();
  await session.ready;
  client.write('Note', { id: '1', title: 'Original' }, new Set(['id', 'title']));
  client.write('Note', { id: 'unused', title: 'Unrelated' }, new Set(['id', 'title']));
  const pending = client.mutations
    .edit({ input: { id: '1', title: 'Pending' }, optimistic: { title: 'Pending' } })
    .catch(() => {});
  await queued(session);
  client.gc();
  expect(client.store.read(noteId)?.title).toBe('Pending');
  expect(client.store.read(toEntityId('Note', 'unused'))).toBeUndefined();
  await session.discard(session.getSnapshot().mutations[0].id);
  await pending;
  expect(client.store.read(noteId)?.title).toBe('Original');
});

test('live writes beneath optimistic updates survive reload and terminal rollback', async () => {
  const first = setup();
  await first.session.ready;
  first.client.write('Note', { id: '1', title: 'Original' }, new Set(['id', 'title']));
  const pending = first.client.mutations
    .edit({ input: { id: '1', title: 'Pending' }, optimistic: { title: 'Pending' } })
    .catch(() => {});
  await queued(first.session);
  first.client.write('Note', { id: '1', title: 'Live' }, new Set(['id', 'title']));
  await first.session.flush();
  first.session.dispose();
  await pending;
  const next = setup({ storage: first.storage });
  await next.session.ready;
  expect(next.client.store.read(noteId)?.title).toBe('Pending');
  await next.session.discard(next.session.getSnapshot().mutations[0].id);
  expect(next.client.store.read(noteId)?.title).toBe('Live');
});

test('GC preserves references in the rollback base when optimism replaces a relationship', async () => {
  type Item = {
    __typename: 'Item';
    child: { __typename: 'Child'; id: string; name: string };
    id: string;
  };
  const mutations = { edit: mutation<Item, { id: string }, Item>('Item') };
  const client = createClient<[Record<never, never>, typeof mutations]>({
    mutations,
    persistence: createPersistence({
      key: 'related',
      online: () => false,
      storage: memoryStorage(),
    }),
    roots: {},
    transport: {
      fetchById: async () => [],
      mutateDurably: async () => {
        throw new Error('Unexpected delivery while offline');
      },
    },
    types: [{ fields: { child: { type: 'Child' } }, type: 'Item' }, { type: 'Child' }],
  });
  const session = client.persistence!;
  sessions.push(session);
  await session.ready;
  client.write(
    'Item',
    { child: { id: 'old', name: 'Original child' }, id: '1' },
    new Set(['id', 'child.id', 'child.name']),
  );
  const pending = client.mutations
    .edit({
      input: { id: '1' },
      optimistic: { child: { __typename: 'Child', id: 'new', name: 'New child' } },
    })
    .catch(() => {});
  await queued(session);
  client.gc();
  expect(client.store.read(toEntityId('Child', 'old'))?.name).toBe('Original child');
  await session.discard(session.getSnapshot().mutations[0].id);
  await pending;
  expect(client.store.read(toEntityId('Child', 'old'))?.name).toBe('Original child');
});

test('discard racing with the delivery claim cannot send a removed command', async () => {
  const storage = memoryStorage();
  const exclusive = storage.exclusive;
  const claiming = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const delivered = Promise.withResolvers<void>();
  let intercept = false;
  storage.exclusive = (key, run) => {
    if (key.endsWith(':delivery')) {
      return exclusive(key, async () => {
        intercept = true;
        try {
          return await run();
        } finally {
          delivered.resolve();
        }
      });
    }
    if (intercept && key.endsWith(':write')) {
      intercept = false;
      claiming.resolve();
      return resume.promise.then(() => exclusive(key, run));
    }
    return exclusive(key, run);
  };
  let online = false;
  const { client, mutate, session } = setup({ online: () => online, storage });
  const pending = client.mutations.edit({ input: { id: '1', title: 'Cancelled' } }).catch(() => {});
  await queued(session);
  online = true;
  session.retry();
  await claiming.promise;
  await session.discard(session.getSnapshot().mutations[0].id);
  resume.resolve();
  await delivered.promise;
  await pending;
  expect(mutate).not.toHaveBeenCalled();
});

test('discard recovers a receipt when another tab already checkpointed the mutation', async () => {
  const storage = memoryStorage();
  const receipts = new Map<string, unknown>();
  const online = false;
  const deliver = async (input: { id: string; title: string }, identity?: MutationIdentity) => {
    const receipt = receipts.get(identity!.id);
    if (receipt) {
      return receipt;
    }
    if (identity?.replayOnly) {
      throw new FateRequestError('NOT_FOUND', 'No receipt');
    }
    const result = { ...input, __typename: 'Note' };
    receipts.set(identity!.id, result);
    return result;
  };
  const first = setup({
    mutate: deliver,
    online: () => online,
    storage: { ...storage, subscribe: undefined },
  });
  const submission = first.client.mutations.edit({
    input: { id: '1', title: 'Saved' },
    optimistic: { title: 'Saved' },
  });
  await queued(first.session);
  const id = first.session.getSnapshot().mutations[0].id;

  const second = setup({ mutate: deliver, online: () => true, storage });
  await second.session.ready;
  await queued(second.session, 0);
  await second.session.flush();

  await first.session.discard(id);
  expect((await submission).result?.title).toBe('Saved');
  expect(first.mutate).toHaveBeenCalledTimes(1);
  expect(first.mutate.mock.calls[0][3]).toMatchObject({ replayOnly: true });
  expect(first.client.store.read(noteId)?.title).toBe('Saved');
});

test('missing durable adapter preserves restored commands and still restores the read cache', async () => {
  const first = setup();
  await first.client.request({ note: { id: '1', view: NoteView } });
  const pending = first.client.mutations
    .edit({
      input: { id: '1', title: 'Offline edit' },
      optimistic: { title: 'Offline edit' },
    })
    .catch(() => {});
  await queued(first.session);
  first.session.dispose();
  await pending;
  const stored = await first.storage.read('account:1');
  const next = setup({ durable: false, online: () => true, storage: first.storage });
  await next.session.ready;
  next.session.retry();
  const view = await next.client.readView(NoteView, next.client.ref('Note', '1', NoteView));
  expect(view.data).toMatchObject({ title: 'Offline edit' });
  expect(next.fetchById).not.toHaveBeenCalled();
  expect(next.mutate).not.toHaveBeenCalled();
  expect(next.session.getSnapshot().mutations[0].status).toBe('queued');
  expect(next.session.getSnapshot().error?.message).toMatch(/idempotency/i);
  expect(await first.storage.read('account:1')).toEqual(stored);
  next.session.dispose();
  const repaired = setup({ online: () => true, storage: first.storage });
  await waitFor(() => expect(repaired.mutate).toHaveBeenCalledTimes(1));
  await queued(repaired.session, 0);
});

test('the size budget rejects new durable work before optimism or delivery', async () => {
  const { client, mutate, session } = setup({ maxBytes: 1500, online: () => true });
  await expect(
    client.mutations.edit({
      input: { id: '1', title: 'x'.repeat(2000) },
      optimistic: { title: 'Pending' },
    }),
  ).rejects.toThrow('size limit');
  expect(mutate).not.toHaveBeenCalled();
  expect(client.store.read(noteId)).toBeUndefined();
  expect(session.getSnapshot().mutations).toHaveLength(0);
});

const savedBytes = async (storage: PersistenceStorage) =>
  (await storage.scan('')).reduce(
    (total, { key, value }) => total + persistenceEntrySize(key, value),
    0,
  );

test('initial cache metadata includes the account generation in the size budget', async () => {
  const first = setup();
  await first.session.ready;
  const maxBytes = (await savedBytes(first.storage)) - 1;
  const constrained = setup({ maxBytes });
  await constrained.session.ready;
  expect(await savedBytes(constrained.storage)).toBeLessThanOrEqual(maxBytes);
});

test('reopening under a smaller budget drops cache metadata that no longer fits', async () => {
  const first = setup();
  await first.session.ready;
  const maxBytes = (await savedBytes(first.storage)) - 1;
  first.session.dispose();
  const reopened = setup({ maxBytes, storage: first.storage });
  await reopened.session.ready;
  await reopened.session.flush();
  expect(await savedBytes(first.storage)).toBeLessThanOrEqual(maxBytes);
});

test('mutation admission includes the account generation in the size budget', async () => {
  const first = setup();
  const input = { id: '1', title: 'Pending' };
  const pending = first.client.mutations.edit({ input });
  void pending.catch(() => {});
  await pending.locallyPersisted;
  const used = await savedBytes(first.storage);
  const constrained = setup({ maxBytes: used - 1 });
  const rejected = constrained.client.mutations.edit({ input });
  void rejected.catch(() => {});
  await expect(rejected.locallyPersisted).rejects.toThrow('size limit');
});

test('a rejected mutation admission does not evict the saved read cache', async () => {
  const storage = memoryStorage();
  const first = setup({ storage });
  const readRequest = { note: { id: '1', view: NoteView } };
  await first.client.request(readRequest);
  await first.session.flush();
  const probe = first.client.mutations
    .edit({ input: { id: '1', title: 'Sized mutation' } })
    .catch(() => {});
  await queued(first.session);
  const header = await storage.read('account:1');
  const journalEntries = await storage.scan(
    `${JSON.stringify(['account:1', 'journal'])}:`,
    undefined,
    100,
  );
  const journalBytes =
    new TextEncoder().encode(JSON.stringify(['account:1', header])).byteLength +
    journalEntries.reduce((bytes, { value }) => bytes + (value as { bytes: number }).bytes, 0);
  await first.session.discard(first.session.getSnapshot().mutations[0].id);
  first.session.dispose();
  await probe;
  const cachePrefix = `${JSON.stringify(['account:1', 'cache-v2'])}:`;
  const before = await storage.scan(cachePrefix, undefined, 100);

  const constrained = setup({ maxBytes: journalBytes, storage });
  await constrained.session.ready;
  await expect(
    constrained.client.mutations.edit({ input: { id: '1', title: 'Sized mutation' } }),
  ).rejects.toThrow('size limit');
  expect(await storage.scan(cachePrefix, undefined, 100)).toEqual(before);
});

test('reducing the size budget preserves already queued mutations', async () => {
  const first = setup();
  const pending = first.client.mutations
    .edit({ input: { id: '1', title: 'x'.repeat(2000) } })
    .catch(() => {});
  await queued(first.session);
  first.session.dispose();
  await pending;
  const before = await first.storage.read('account:1');
  const next = setup({ maxBytes: 1500, storage: first.storage });
  await next.session.ready;
  expect(next.session.getSnapshot().mutations).toHaveLength(1);
  expect(await first.storage.read('account:1')).toEqual(before);
  await expect(next.client.mutations.edit({ input: { id: '2', title: 'More' } })).rejects.toThrow(
    'size limit',
  );
  expect(await first.storage.read('account:1')).toEqual(before);
});

test('mutation recovery does not restore unrelated read-cache records', async () => {
  const first = setup();
  await first.session.ready;
  first.client.write('Note', { id: '1', title: 'Original' }, new Set(['id', 'title']));
  first.client.write('Note', { id: 'unrelated', title: 'Do not pin' }, new Set(['id', 'title']));
  const pending = first.client.mutations
    .edit({ input: { id: '1', title: 'Pending' }, optimistic: { title: 'Pending' } })
    .catch(() => {});
  await queued(first.session);
  first.session.dispose();
  await pending;
  const next = setup({ storage: first.storage });
  await next.session.ready;
  expect(next.client.store.read(noteId)?.title).toBe('Pending');
  expect(next.client.store.read(toEntityId('Note', 'unrelated'))).toBeUndefined();
});

test('an oversized confirmation settles without retrying an already completed command', async () => {
  const { client, mutate, session, storage } = setup({
    maxBytes: 2500,
    mutate: async () => ({ __typename: 'Note', id: '1', title: 'x'.repeat(10_000) }),
    online: () => true,
  });
  expect(
    (await client.mutations.edit({ input: { id: '1', title: 'Small input' } })).result?.title,
  ).toHaveLength(10_000);
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(session.getSnapshot().mutations).toHaveLength(0);
  await session.clearCache();
  expect(
    (await client.mutations.edit({ input: { id: '2', title: 'More' } })).result?.title,
  ).toHaveLength(10_000);
  await session.flush();
  expect(await storage.scan(`${JSON.stringify(['account:1', 'journal'])}:`)).toEqual([]);
});

test('lowering the budget still permits delivery and clearing the read cache', async () => {
  const first = setup();
  const pending = first.client.mutations
    .edit({ input: { id: '1', title: 'x'.repeat(2000) } })
    .catch(() => {});
  await queued(first.session);
  first.session.dispose();
  await pending;
  const next = setup({ maxBytes: 1500, online: () => true, storage: first.storage });
  await next.session.ready;
  await next.session.clearCache();
  await queued(next.session, 0);
  expect(next.mutate).toHaveBeenCalledTimes(1);
});

test('another tab does not replace a newer durable rollback base with stale memory', async () => {
  const first = setup();
  await first.session.ready;
  first.client.write('Note', { id: '1', title: 'Original' }, new Set(['id', 'title']));
  const pending = first.client.mutations
    .edit({ input: { id: '1', title: 'Pending' }, optimistic: { title: 'Pending' } })
    .catch(() => {});
  await queued(first.session);
  await first.session.flush();
  const second = setup({ storage: first.storage });
  await second.session.ready;
  first.client.write('Note', { id: '1', title: 'Live' }, new Set(['id', 'title']));
  await first.session.flush();
  await second.session.flush();
  first.session.dispose();
  second.session.dispose();
  await pending;
  const next = setup({ storage: first.storage });
  await next.session.ready;
  await next.session.discard(next.session.getSnapshot().mutations[0].id);
  expect(next.client.store.read(noteId)?.title).toBe('Live');
});

test('confirmed writes hidden beneath optimism automatically refresh durable recovery data', async () => {
  const first = setup();
  await first.session.ready;
  first.client.write('Note', { id: '1', title: 'Original' }, new Set(['id', 'title']));
  const pending = first.client.mutations
    .edit({ input: { id: '1', title: 'Pending' }, optimistic: { title: 'Pending' } })
    .catch(() => {});
  await queued(first.session);
  await first.session.flush();
  first.client.write('Note', { id: '1', title: 'Live underneath' }, new Set(['id', 'title']));
  expect(first.client.store.read(noteId)?.title).toBe('Pending');
  await waitFor(async () =>
    expect(
      JSON.stringify(await first.storage.scan(`${JSON.stringify(['account:1', 'journal'])}:`)),
    ).toContain('Live underneath'),
  );
  first.session.dispose();
  await pending;
  const next = setup({ storage: first.storage });
  await next.session.ready;
  await next.session.discard(next.session.getSnapshot().mutations[0].id);
  expect(next.client.store.read(noteId)?.title).toBe('Live underneath');
});

test('read-cache storage failure cannot block saving a remote confirmation', async () => {
  const first = setup({
    maxBytes: 6000,
    mutate: async () => {
      const writeBatch = first.storage.writeBatch;
      first.storage.writeBatch = async (entries) => {
        if (entries.some(([key]) => key.includes('"cache-v2"'))) {
          throw new Error('Cache unavailable');
        }
        await writeBatch(entries);
      };
      return { __typename: 'Note', id: '1', title: 'x'.repeat(10_000) };
    },
    online: () => true,
  });
  await first.client.request({ note: { id: '1', view: NoteView } });
  await first.session.flush();
  const result = await first.client.mutations.edit({ input: { id: '1', title: 'Small' } });
  expect(result.result?.title).toHaveLength(10_000);
  expect(first.mutate).toHaveBeenCalledTimes(1);
  expect(first.session.getSnapshot().mutations).toHaveLength(0);
  expect(first.session.getSnapshot().error?.message).toBe('Cache unavailable');
});

test('observer exceptions cannot interrupt durable mutation delivery', async () => {
  const { client, mutate, session } = setup({ online: () => true });
  const stop = session.subscribe(() => {
    throw new Error('Broken observer');
  });
  try {
    expect(
      (await client.mutations.edit({ input: { id: '1', title: 'Saved' } })).result?.title,
    ).toBe('Saved');
    expect(mutate).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

test('queues mutations in invocation order when recovery mixes disk and memory', async () => {
  let online = false;
  const current = setup({ online: () => online });
  await current.session.ready;
  current.client.write('Note', { id: 'child', title: 'Existing' }, new Set(['id', 'title']));
  const parent = current.client.mutations.edit({ input: { id: 'parent', title: 'Create parent' } });
  const child = current.client.mutations.edit({
    input: { id: 'child', title: 'Reference parent' },
  });
  await queued(current.session, 2);
  expect(current.session.getSnapshot().mutations.map((entry) => entry.input)).toEqual([
    { id: 'parent', title: 'Create parent' },
    { id: 'child', title: 'Reference parent' },
  ]);
  online = true;
  current.session.retry();
  await Promise.all([parent, child]);
  expect(current.mutate.mock.calls.map((call) => call[1].id)).toEqual(['parent', 'child']);
});

test('recovers confirmed writes after a cache failure without replaying old receipts later', async () => {
  const first = setup({ online: () => true });
  const request = { note: { id: '1', view: NoteView } };
  await first.client.request(request);
  await first.session.flush();
  const writeBatch = first.storage.writeBatch;
  first.storage.writeBatch = async (entries) => {
    if (entries.some(([key]) => key.includes('"cache-v2"'))) {
      throw new Error('Read cache unavailable');
    }
    await writeBatch(entries);
  };
  const result = await first.client.mutations.edit({ input: { id: '1', title: 'Confirmed' } });
  expect(result.result?.title).toBe('Confirmed');
  await expect(first.session.flush()).rejects.toThrow('Read cache unavailable');
  first.session.dispose();
  first.storage.writeBatch = writeBatch;
  const next = setup({ storage: first.storage });
  next.fetchById.mockRejectedValue(new TypeError('Offline'));
  await next.client.request(request);
  expect(next.client.store.read(noteId)?.title).toBe('Confirmed');
  expect(next.fetchById).not.toHaveBeenCalled();
  next.client.write('Note', { id: '1', title: 'Newer live update' }, new Set(['id', 'title']));
  await next.session.flush();
  next.session.dispose();
  const last = setup({ storage: first.storage });
  await last.client.request(request);
  expect(last.client.store.read(noteId)?.title).toBe('Newer live update');
  expect(last.fetchById).not.toHaveBeenCalled();
});

test('cache recovery never serves a deleted record when repair is unavailable', async () => {
  const first = setup({ mutate: async () => null, online: () => true });
  const request = { note: { id: '1', view: NoteView } };
  await first.client.request(request);
  await first.session.flush();
  const writeBatch = first.storage.writeBatch;
  first.storage.writeBatch = async (entries) => {
    if (entries.some(([key]) => key.includes('"cache-v2"'))) {
      throw new Error('Read cache unavailable');
    }
    await writeBatch(entries);
  };
  await first.client.mutations.edit({ delete: true, input: { id: '1', title: '' } });
  first.session.dispose();
  const next = setup({ storage: first.storage });
  next.fetchById.mockRejectedValue(new TypeError('Offline'));
  await expect(next.client.request(request)).rejects.toThrow('Offline');
  expect(next.client.store.read(noteId)).toBeUndefined();
  first.storage.writeBatch = writeBatch;
  next.fetchById.mockResolvedValue([]);
  await next.client.request(request);
  await next.session.flush();
  expect(next.client.store.read(noteId)).toBeUndefined();
});

test('replaying a receipt preserves newer rollback data for a pending mutation', async () => {
  let online = true;
  const first = setup({ online: () => online });
  await first.client.request({ note: { id: '1', view: NoteView } });
  await first.session.flush();
  const writeBatch = first.storage.writeBatch;
  first.storage.writeBatch = async (entries) => {
    if (entries.some(([key]) => key.includes('"cache-v2"'))) {
      throw new Error('Cache unavailable');
    }
    await writeBatch(entries);
  };
  await first.client.mutations.edit({ input: { id: '1', title: 'Confirmed' } });
  online = false;
  const pending = first.client.mutations
    .edit({
      input: { id: '1', title: 'Pending' },
      optimistic: { title: 'Pending' },
    })
    .catch(() => {});
  await queued(first.session);
  first.client.write('Note', { id: '1', title: 'Newer live update' }, new Set(['id', 'title']));
  await expect(first.session.flush()).rejects.toThrow('Cache unavailable');
  first.session.dispose();
  await pending;
  first.storage.writeBatch = writeBatch;
  const next = setup({ storage: first.storage });
  await next.session.ready;
  await next.session.discard(next.session.getSnapshot().mutations[0].id);
  expect(next.client.store.read(noteId)?.title).toBe('Newer live update');
});

test('startup rechecks recovery receipts after another tab checkpoints newer data', async () => {
  const first = setup({ online: () => true });
  const request = { note: { id: '1', view: NoteView } };
  await first.client.request(request);
  await first.session.flush();
  const writeBatch = first.storage.writeBatch;
  first.storage.writeBatch = async (entries) => {
    if (entries.some(([key]) => key.includes('"cache-v2"'))) {
      throw new Error('Cache unavailable');
    }
    await writeBatch(entries);
  };
  await first.client.mutations.edit({ input: { id: '1', title: 'Confirmed' } });
  first.session.dispose();
  first.storage.writeBatch = writeBatch;
  const exclusive = first.storage.exclusive;
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let locks = 0;
  first.storage.exclusive = async (key, run) => {
    // Pause between journal restoration and cache initialization, outside a lock.
    if (key === 'account:1:write' && ++locks === 2) {
      started.resolve();
      await resume.promise;
    }
    return exclusive(key, run);
  };
  const suspended = setup({ storage: first.storage });
  await started.promise;
  const active = setup({ storage: first.storage });
  await active.client.request(request);
  active.client.write('Note', { id: '1', title: 'Newer' }, new Set(['id', 'title']));
  await active.session.flush();
  active.session.dispose();
  resume.resolve();
  await suspended.client.request(request);
  expect(suspended.client.store.read(noteId)?.title).toBe('Newer');
  expect(suspended.fetchById).not.toHaveBeenCalled();
});

test('a rejected admission does not block later mutations', async () => {
  const current = setup({ maxBytes: 6000, online: () => true });
  const rejected = (async () => {
    await expect(
      current.client.mutations.edit({
        input: { id: '1', title: 'x'.repeat(10_000) },
      }),
    ).rejects.toThrow('size limit');
  })();
  const accepted = current.client.mutations.edit({ input: { id: '2', title: 'Saved' } });
  await rejected;
  expect((await accepted).result?.title).toBe('Saved');
  expect(current.mutate).toHaveBeenCalledTimes(1);
});

test('confirmed history releases capacity without an account reset', async () => {
  const current = setup({ maxBytes: 4096, online: () => true });
  for (let index = 0; index < 100; index++) {
    const title = `Edit ${index}`;
    expect((await current.client.mutations.edit({ input: { id: '1', title } })).result?.title).toBe(
      title,
    );
  }
  await current.session.flush();
  expect(current.mutate).toHaveBeenCalledTimes(100);
  expect(await current.storage.scan(`${JSON.stringify(['account:1', 'journal'])}:`)).toEqual([]);
  expect(JSON.stringify(await current.storage.read('account:1')).length).toBeLessThan(150);
});

test.each([
  new FateHTTPError('NOT_FOUND', 'Route missing'),
  new FateMutationError('INTERNAL_ERROR', 'Upstream missing', { status: 404 }),
  new FateMutationError('NOT_FOUND', 'Entity gone', { status: 410 }),
  new GraphQLRequestError([], { status: 410 }),
])('a failed request during receipt lookup keeps the mutation pending ($status)', async (error) => {
  const storage = memoryStorage();
  let online = false;
  const first = setup({
    online: () => online,
    storage: { ...storage, subscribe: undefined },
  });
  const pending = first.client.mutations.edit({ input: { id: '1', title: 'Edit' } });
  await pending.locallyPersisted;
  const second = setup({ online: () => true, storage });
  await second.session.ready;
  await queued(second.session, 0);
  await second.session.flush();
  second.session.dispose();

  first.mutate.mockRejectedValueOnce(error);
  online = true;
  first.session.retry();
  await expect(pending).resolves.toMatchObject({ result: { title: 'Edit' } });
  expect(first.mutate).toHaveBeenCalledTimes(2);
  for (const call of first.mutate.mock.calls) {
    expect(call[3]).toMatchObject({ replayOnly: true });
  }
});

test.each(['confirm', 'discard', 'expire'] as const)(
  'a suspended caller safely recovers after local %s cleanup',
  async (outcome) => {
    const storage = memoryStorage();
    const receipts = new Map<string, unknown>();
    let effects = 0;
    let online = false;
    const deliver = async (input: { id: string; title: string }, identity?: MutationIdentity) => {
      if (identity?.replayOnly && outcome === 'expire') {
        throw new FateMutationError('MUTATION_EXPIRED', 'Receipt expired.');
      }
      if (receipts.has(identity!.id)) {
        return receipts.get(identity!.id);
      }
      if (identity?.replayOnly) {
        throw new FateRequestError('NOT_FOUND', 'No receipt');
      }
      effects++;
      const result = { ...input, __typename: 'Note' };
      receipts.set(identity!.id, result);
      return result;
    };
    const first = setup({
      mutate: deliver,
      online: () => online,
      storage: { ...storage, subscribe: undefined },
    });
    const submission = first.client.mutations.edit({
      input: { id: '1', title: 'Saved' },
      optimistic: { title: 'Saved' },
    });
    const settled = submission.catch((error: Error) => error);
    await queued(first.session);
    const second = setup({ mutate: deliver, online: () => outcome !== 'discard', storage });
    await second.session.ready;
    if (outcome !== 'discard') {
      await queued(second.session, 0);
      await second.session.flush();
    } else {
      await second.session.discard(second.session.getSnapshot().mutations[0].id);
    }
    expect(await storage.scan(`${JSON.stringify(['account:1', 'journal'])}:`)).toEqual([]);
    await second.client.request({ note: { id: '1', view: NoteView } }, { mode: 'network-only' });
    await second.session.flush();
    second.client.write('Note', { id: '1', title: 'Newer' }, new Set(['id', 'title']));
    await second.session.flush();
    expect(
      JSON.stringify(
        await storage.scan(`${JSON.stringify(['account:1', 'cache-v2'])}:`, undefined, 64),
      ),
    ).toContain('Newer');
    second.session.dispose();
    online = true;
    first.session.retry();
    if (outcome === 'confirm') {
      expect(await settled).toMatchObject({ result: { title: 'Saved' } });
    } else if (outcome === 'expire') {
      expect(await settled).toMatchObject({ code: 'MUTATION_EXPIRED', status: 410 });
    } else {
      expect(await settled).toMatchObject({ message: 'fate: Mutation was discarded.' });
    }
    expect(first.mutate).toHaveBeenCalledTimes(1);
    expect(first.mutate.mock.calls[0][3]).toMatchObject({ replayOnly: true });
    expect(effects).toBe(outcome === 'discard' ? 0 : 1);
    await first.session.flush();
    expect(
      JSON.stringify(
        await storage.scan(`${JSON.stringify(['account:1', 'cache-v2'])}:`, undefined, 64),
      ),
    ).toContain('Newer');
    const restored = setup({ storage });
    await restored.client.request({ note: { id: '1', view: NoteView } });
    expect(restored.client.store.read(noteId)?.title).toBe('Newer');
  },
);

test('failed discard storage leaves the original caller and optimistic update pending', async () => {
  const current = setup();
  const submission = current.client.mutations
    .edit({ input: { id: '1', title: 'Pending' }, optimistic: { title: 'Pending' } })
    .catch(() => {});
  await queued(current.session);
  const writeBatch = current.storage.writeBatch;
  current.storage.writeBatch = async () => {
    throw new Error('Disk unavailable');
  };
  await expect(
    current.session.discard(current.session.getSnapshot().mutations[0].id),
  ).rejects.toThrow('Disk unavailable');
  expect(current.client.store.read(noteId)?.title).toBe('Pending');
  current.storage.writeBatch = writeBatch;
  await current.session.discard(current.session.getSnapshot().mutations[0].id);
  await submission;
});

test('editing a restored snapshot cannot alter the persisted invocation', async () => {
  const first = setup();
  const submission = first.client.mutations
    .edit({ input: { id: '1', title: 'Original' } })
    .catch(() => {});
  await queued(first.session);
  first.session.dispose();
  await submission;
  let online = false;
  const next = setup({ online: () => online, storage: first.storage });
  await next.session.ready;
  (next.session.getSnapshot().mutations[0].input as { title: string }).title = 'Changed snapshot';
  online = true;
  next.session.retry();
  await queued(next.session, 0);
  expect(next.mutate.mock.calls[0][1].title).toBe('Original');
});

test('a failed local acknowledgement cannot overwrite a newer checkpoint after another tab delivers', async () => {
  const storage = memoryStorage();
  const receipts = new Map<string, unknown>();
  let online = true;
  let unavailable = false;
  const first = setup({
    mutate: async (input, identity) => {
      if (!receipts.has(identity!.id)) {
        receipts.set(identity!.id, { ...input, __typename: 'Note' });
      }
      online = false;
      return receipts.get(identity!.id);
    },
    online: () => online,
    storage: {
      ...storage,
      subscribe: undefined,
      writeBatch: async (entries) => {
        if (
          unavailable &&
          entries.some(
            ([key, value]) =>
              key.includes('"cache-v2"') ||
              (value as { entry?: { status: string } } | undefined)?.entry?.status === 'confirmed',
          )
        ) {
          throw new Error('Suspended storage');
        }
        await storage.writeBatch(entries);
      },
    },
  });
  await first.client.request({ note: { id: '1', view: NoteView } });
  await first.session.flush();
  unavailable = true;
  const submission = first.client.mutations.edit({ input: { id: '1', title: 'Confirmed' } });
  await waitFor(() =>
    expect(first.session.getSnapshot().mutations[0]?.error).toBe('Suspended storage'),
  );
  const second = setup({
    mutate: async (_input, identity) => receipts.get(identity!.id),
    online: () => true,
    storage,
  });
  await second.session.ready;
  await queued(second.session, 0);
  await second.session.flush();
  await second.client.request({ note: { id: '1', view: NoteView } });
  second.client.write('Note', { id: '1', title: 'Newer' }, new Set(['id', 'title']));
  await second.session.flush();
  second.session.dispose();
  unavailable = false;
  online = true;
  first.session.retry();
  expect((await submission).result?.title).toBe('Confirmed');
  await first.session.flush();
  const next = setup({ storage });
  await next.client.request({ note: { id: '1', view: NoteView } });
  expect(next.client.store.read(noteId)?.title).toBe('Newer');
});

test.each([false, true])(
  'cross-tab optimism follows journal order (subscriptions=%s)',
  async (subscriptions) => {
    const storage = memoryStorage();
    if (!subscriptions) {
      storage.subscribe = undefined;
    }
    const first = setup({ storage });
    const second = setup({ storage });
    await Promise.all([first.session.ready, second.session.ready]);
    const older = first.client.mutations
      .edit({ input: { id: '1', title: 'Older' }, optimistic: { title: 'Older' } })
      .catch(() => {});
    await queued(first.session);
    const newer = second.client.mutations
      .edit({ input: { id: '1', title: 'Newer' }, optimistic: { title: 'Newer' } })
      .catch(() => {});
    await queued(second.session, 2);
    expect(second.client.store.read(noteId)?.title).toBe('Newer');
    const latest = first.client.mutations
      .edit({ input: { id: '1', title: 'Latest' }, optimistic: { title: 'Latest' } })
      .catch(() => {});
    await queued(first.session, 3);
    expect(first.session.getSnapshot().mutations.map(({ input }) => input)).toEqual([
      { id: '1', title: 'Older' },
      { id: '1', title: 'Newer' },
      { id: '1', title: 'Latest' },
    ]);
    expect(first.client.store.read(noteId)?.title).toBe('Latest');
    first.session.dispose();
    second.session.dispose();
    await Promise.all([older, newer, latest]);
    const restored = setup({ storage });
    await restored.session.ready;
    expect(restored.client.store.read(noteId)?.title).toBe('Latest');
  },
);

test('only journals mutations supported by a partial durable adapter', async () => {
  const current = setup({ durableMutations: [] });
  const result = await current.client.mutations.edit({ input: { id: '1', title: 'Immediate' } });
  expect(result.result?.title).toBe('Immediate');
  expect(current.mutate.mock.calls[0][3]).toBeUndefined();
  expect(current.session.getSnapshot().mutations).toEqual([]);
  const required = await current.client.mutations.edit({
    input: { id: '1', title: 'Required' },
    persist: true,
  });
  expect(required.error?.message).toMatch(/idempotency/i);
  expect(current.mutate).toHaveBeenCalledTimes(1);
});

test('a disabled unsent mutation preserves its input and lets the next mutation deliver', async () => {
  const original = setup();
  const input = { id: '1', title: 'Pending' };
  const pending = original.client.mutations.edit({ input, optimistic: { title: 'Pending' } });
  const next = original.client.mutations.save({ input: { id: '2', title: 'Saved' } });
  const completion = Promise.allSettled([pending, next]);
  await Promise.all([pending.locallyPersisted, next.locallyPersisted]);
  original.session.dispose();
  await completion;
  const restored = setup({
    durableMutations: ['save'],
    online: () => true,
    storage: original.storage,
  });
  await waitFor(() => expect(restored.mutate).toHaveBeenCalledOnce());
  expect(restored.mutate.mock.calls[0][0]).toBe('save');
  await queued(restored.session, 1);
  const [disabled] = restored.session.getSnapshot().mutations;
  expect(disabled).toMatchObject({ input, name: 'edit', status: 'failed' });
  expect(restored.client.store.read(noteId)?.title).not.toBe('Pending');
  await restored.session.discard(disabled.id);
  await queued(restored.session, 0);
});

test('discard in another tab does not require a receipt lookup for a disabled mutation', async () => {
  const storage = { ...memoryStorage(), subscribe: undefined };
  const original = setup({ storage });
  const pending = original.client.mutations.edit({
    input: { id: '1', title: 'Pending' },
    optimistic: { title: 'Pending' },
  });
  const completion = pending.catch(() => {});
  await pending.locallyPersisted;
  let online = false;
  const second = setup({ durableMutations: ['save'], online: () => online, storage });
  await second.session.ready;
  await original.session.discard(original.session.getSnapshot().mutations[0].id);
  await completion;
  online = true;
  const save = second.client.mutations.save({ input: { id: '2', title: 'Saved' } });
  void save.catch(() => {});
  await waitFor(() => expect(second.mutate).toHaveBeenCalledOnce());
  await save;
  expect(second.client.store.read(noteId)?.title).not.toBe('Pending');
});

test.each([
  {
    config: { supportsAliases: false },
    error: /native alias support/i,
    reason: 'unsupported selection',
  },
  { config: { durableMutations: [] }, error: /idempotency/i, reason: 'disabled delivery' },
  {
    config: { hydrationScope: 'different-backend' },
    error: /incompatible/i,
    reason: 'incompatible scope',
  },
])(
  'an unknown outcome stays protected across $reason until a capable client resumes it',
  async ({ config, error }) => {
    const original = setup({
      mutate: async () => {
        throw new Error('Lost reply');
      },
      online: () => true,
      supportsAliases: true,
    });
    const pending = original.client.mutations
      .edit({ input: { id: '1', title: 'Pending' }, view: localized })
      .catch(() => {});
    await waitFor(() =>
      expect(original.session.getSnapshot().mutations[0]?.error).toBe('Lost reply'),
    );
    const [entry] = original.session.getSnapshot().mutations;
    original.session.dispose();
    await pending;
    const restored = setup({
      supportsAliases: true,
      ...config,
      online: () => true,
      storage: original.storage,
    });
    await restored.session.ready;
    await waitFor(() => expect(restored.session.getSnapshot().error?.message).toMatch(error));
    expect(restored.session.getSnapshot().mutations[0]?.status).toBe(entry.status);
    expect(restored.mutate).not.toHaveBeenCalled();
    await restored.session.flush();
    expect(restored.session.getSnapshot().error?.message).toMatch(error);
    await expect(restored.session.discard(entry.id)).rejects.toThrow(/may have committed/);
    await expect(restored.session.erase({ discardPending: true })).rejects.toThrow(
      /may have committed/,
    );
    restored.session.dispose();
    const repaired = setup({
      online: () => true,
      storage: original.storage,
      supportsAliases: true,
    });
    await waitFor(() => expect(repaired.mutate).toHaveBeenCalledOnce());
    expect(repaired.mutate.mock.calls[0][3]?.id).toBe(entry.id);
    await queued(repaired.session, 0);
  },
);

test('concurrent readers of one cached root share a single restore', async () => {
  const request = { note: { id: '1', view: NoteView } };
  const countNodeReads = async (shared: boolean) => {
    const original = setup();
    await original.client.request(request);
    await original.session.flush();
    original.session.dispose();

    const read = vi.spyOn(original.storage, 'read');
    const { client, fetchById } = setup({ storage: original.storage });
    const observers = Array.from({ length: shared ? 3 : 1 }, () =>
      client.observeRequest(request, { mode: 'cache-only' }),
    );
    const unsubscribe = observers.map((observer) => observer.subscribe(() => {}));
    if (shared) {
      await client.request(request);
    }
    await waitFor(() => {
      for (const observer of observers) {
        expect(observer.getSnapshot()).toMatchObject({ isFetching: false, status: 'ready' });
      }
    });
    for (const stop of unsubscribe) {
      stop();
    }
    expect(fetchById).not.toHaveBeenCalled();
    return read.mock.calls.filter(([key]) => key.includes(':node:r:')).length;
  };

  const single = await countNodeReads(false);
  expect(single).toBeGreaterThan(0);
  expect(await countNodeReads(true)).toBe(single);
});

test('a pre-aborted cache-only reader skips the selection restore', async () => {
  vi.useFakeTimers();
  const { client, session, storage } = setup();
  await session.ready;
  const read = vi.spyOn(storage, 'read');
  const observer = client.observeRequest(
    { note: { id: '1', view: NoteView } },
    { mode: 'cache-only', signal: AbortSignal.abort() },
  );
  const stop = observer.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(0);
  expect(observer.getSnapshot().error).toMatchObject({ name: 'AbortError' });
  expect(read).not.toHaveBeenCalled();
  stop();
});

test.each(['startup', 'selection'])(
  'cache-only readers can stop waiting independently during %s restore',
  async (phase) => {
    const original = setup();
    const request = { note: { id: '1', view: NoteView } };
    await original.client.request(request);
    await original.session.flush();
    original.session.dispose();

    vi.useFakeTimers();
    const { storage } = original;
    const gate = Promise.withResolvers<void>();
    const { client, fetchById, session } = setup({ storage });
    if (phase === 'selection') {
      await session.ready;
    }
    const { read } = storage;
    storage.read = (key) => gate.promise.then(() => read(key));
    const controller = new AbortController();
    const options = { mode: 'cache-only' } as const;
    const timed = client.observeRequest(request, { ...options, timeout: 10 });
    const cancelled = client.observeRequest(request, { ...options, signal: controller.signal });
    const other = client.observeRequest(request, options);
    const stop = [timed, cancelled, other].map((reader) => reader.subscribe(() => {}));
    await vi.advanceTimersByTimeAsync(5);
    expect(session.getSnapshot().status).toBe(phase === 'startup' ? 'restoring' : 'ready');
    const reason = new Error('Left the page');
    controller.abort(reason);
    await vi.advanceTimersByTimeAsync(5);
    expect(timed.getSnapshot()).toMatchObject({
      error: { name: 'TimeoutError' },
      isFetching: false,
      status: 'error',
    });
    expect(cancelled.getSnapshot().error).toBe(reason);
    expect(other.getSnapshot().status).toBe('pending');
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(other.getSnapshot()).toMatchObject({ isFetching: false, status: 'ready' });
    expect(timed.getSnapshot().data?.note.id).toBe('1');
    expect(fetchById).not.toHaveBeenCalled();
    for (const unsubscribe of stop) {
      unsubscribe();
    }
  },
);

test('cache-only observers restore saved requests without fetching on a miss', async () => {
  const original = setup();
  const request = { note: { id: '1', view: NoteView } };
  await original.client.request(request);
  await original.session.flush();
  original.session.dispose();
  const restored = setup({ storage: original.storage });
  const observer = restored.client.observeRequest(request, {
    mode: 'cache-only',
    retention: 'mounted',
  });
  const unsubscribe = observer.subscribe(() => {});
  await waitFor(() => expect(observer.getSnapshot().data?.note.id).toBe('1'));
  unsubscribe();
  restored.client.gc();
  expect(observer.getSnapshot().status).toBe('missing');
  const release = observer.subscribe(() => {});
  expect(observer.getSnapshot().isFetching).toBe(true);
  await waitFor(() => expect(observer.getSnapshot().data?.note.id).toBe('1'));
  expect(restored.fetchById).not.toHaveBeenCalled();
  release();
  const empty = setup();
  const missing = empty.client.observeRequest(request, { mode: 'cache-only' });
  const stop = missing.subscribe(() => {});
  await waitFor(() => expect(missing.getSnapshot().status).toBe('missing'));
  expect(empty.fetchById).not.toHaveBeenCalled();
  stop();
});

test.each(['code', 'http'] as const)(
  'GraphQL expiry via %s rolls back optimism and allows the next saved mutation to complete',
  async (kind) => {
    let online = false;
    const delivered: Array<string> = [];
    const mutations = { edit: mutation<Note, { id: string; title: string }, Note>('Note') };
    const client = createClient<[Record<never, never>, typeof mutations]>({
      mutations,
      persistence: createPersistence({
        key: 'graphql-expiry',
        online: () => online,
        retryDelay: 20,
        storage: memoryStorage(),
      }),
      transport: createGraphQLTransport({
        durableMutations: ['edit'],
        fetch: async (_url, init) => {
          const { extensions } = JSON.parse(String(init?.body));
          const id = extensions.fateMutation.id as string;
          delivered.push(id);
          return new Response(
            JSON.stringify(
              id === delivered[0]
                ? {
                    data: { result: null },
                    errors: [
                      {
                        extensions:
                          kind === 'code'
                            ? { code: 'MUTATION_EXPIRED' }
                            : { http: { status: 410 } },
                        message: 'Expired',
                        path: ['result'],
                      },
                    ],
                  }
                : { data: { result: { __typename: 'Note', id: '2', title: 'Saved' } } },
            ),
            { status: 200 },
          );
        },
        live: false,
        mutations: { edit: { entity: 'Note', field: 'edit' } },
        types: [{ type: 'Note' }],
        url: '/graphql',
      }),
      types: [{ type: 'Note' }],
    });
    const session = client.persistence!;
    sessions.push(session);
    await session.ready;
    client.write('Note', { id: '1', title: 'Original' }, new Set(['id', 'title']));
    const first = client.mutations.edit({
      input: { id: '1', title: 'Expired edit' },
      optimistic: { title: 'Expired edit' },
    });
    const second = client.mutations.edit({ input: { id: '2', title: 'Saved' } });
    const completions = [first.catch(() => {}), second.catch(() => {})];
    try {
      await Promise.all([first.locallyPersisted, second.locallyPersisted]);
      const [expired, next] = session.getSnapshot().mutations;
      expect(client.store.read(noteId)?.title).toBe('Expired edit');
      online = true;
      session.retry();
      await waitFor(() =>
        expect(session.getSnapshot().mutations).toMatchObject([
          { failureReason: 'expired', id: expired.id, status: 'failed' },
        ]),
      );
      expect(client.store.read(noteId)?.title).toBe('Original');
      expect((await second).result?.title).toBe('Saved');
      expect(delivered).toEqual([expired.id, next.id]);
    } finally {
      session.dispose();
      await Promise.all(completions);
    }
  },
);

test('expired mutations survive reload as inspectable failures without getting a new identity', async () => {
  const original = setup({ mutationMaxAge: 1000 });
  await original.client.request({ note: { id: '1', view: NoteView } });
  const pending = original.client.mutations
    .edit({ input: { id: '1', title: 'Old' }, optimistic: { title: 'Old' } })
    .catch(() => {});
  await queued(original.session);
  const saved = original.session.getSnapshot().mutations[0];
  expect(saved.expiresAt).toBeGreaterThan(Date.now());
  original.session.dispose();
  await pending;
  const next = setup({
    mutate: async (_input, identity) => {
      expect(identity?.id).toBe(saved.id);
      throw new GraphQLRequestError([{ message: 'Expired' }], { status: 410 });
    },
    online: () => true,
    storage: original.storage,
  });
  await waitFor(() =>
    expect(next.session.getSnapshot().mutations[0]).toMatchObject({
      failureReason: 'expired',
      id: saved.id,
      input: { id: '1', title: 'Old' },
      status: 'failed',
    }),
  );
  expect(
    (await next.client.readView(NoteView, next.client.ref('Note', '1', NoteView))).data.title,
  ).toBe('Server');
  next.session.retry();
  expect(next.mutate).toHaveBeenCalledTimes(1);
  next.session.dispose();
  const again = setup({ online: () => true, storage: original.storage });
  await again.session.ready;
  expect(again.session.getSnapshot().mutations[0]).toMatchObject({
    expiresAt: saved.expiresAt,
    failureReason: 'expired',
    id: saved.id,
    status: 'failed',
  });
  expect(again.mutate).not.toHaveBeenCalled();
  await expect(again.session.erase()).rejects.toThrow('pending mutations');
  await again.session.discard(saved.id);
  expect(again.session.getSnapshot().mutations).toEqual([]);
});

test('saving a mounted request preserves its disk copy without buffering it in memory', async () => {
  const { client, session, storage } = setup();
  const request = { note: { id: '1', view: NoteView } };
  const observer = client.observeRequest(request, { retention: 'mounted' });
  const stop = observer.subscribe(() => {});
  await observer.getSnapshot().refetch();
  await session.flush();
  stop();
  client.gc();
  expect(client.store.read(noteId)).toBeUndefined();

  const next = setup({ storage });
  await next.client.request(request);
  expect(next.fetchById).not.toHaveBeenCalled();
  expect(next.client.store.read(noteId)?.title).toBe('Server');
});

test('a read finishing after its mounted observer leaves skips the buffer', async () => {
  const { client, session } = setup();
  const request = { note: { id: '1', view: NoteView } };
  const observer = client.observeRequest(request, { retention: 'mounted' });
  const stop = observer.subscribe(() => {});
  const pending = observer.getSnapshot().refetch();
  stop();
  await pending;
  await session.flush();
  client.gc();
  expect(client.store.read(noteId)).toBeUndefined();
});

test.each([true, false])(
  'a confirmation journals only its own fields (flushed=%s)',
  async (flushed) => {
    const app = setup({ online: () => true });
    await app.session.ready;
    app.client.write(
      'Note',
      { extra: 'Private field', id: '1', title: 'Original' },
      new Set(['id', 'title', 'extra']),
    );
    if (flushed) {
      await app.session.flush();
    }
    const writes: Array<string> = [];
    const write = app.storage.writeBatch;
    app.storage.writeBatch = async (entries) => {
      for (const [key, value] of entries) {
        if (key.includes('journal') && value) {
          writes.push(JSON.stringify(value));
        }
      }
      await write(entries);
    };
    await app.client.mutations.edit({
      input: { id: '1', title: 'Saved' },
      optimistic: { title: 'Saved' },
    });
    expect(writes.some((value) => value.includes('"confirmed"'))).toBe(true);
    expect(writes.some((value) => value.includes('Private field'))).toBe(false);
  },
);

test('an offline edit of a confirmed record allows missing fields to load after restart', async () => {
  const first = setup();
  await first.client.request({ note: { id: '1', view: NoteView } }, { persist: { maxAge: 0 } });
  const pending = first.client.mutations.edit({
    input: { id: '1', title: 'Pending' },
    optimistic: { id: '1' },
  });
  pending.catch(() => {});
  await pending.locallyPersisted;
  first.session.dispose();

  const next = setup({ storage: first.storage });
  await next.session.ready;
  expect(next.client.store.read(noteId)?.title).toBeUndefined();
  const read = next.client.readView(NoteView, next.client.ref('Note', '1', NoteView));
  await vi.waitFor(() => expect(next.fetchById).toHaveBeenCalledTimes(1), { timeout: 500 });
  expect((await read).data?.title).toBe('Server');
  expect(next.session.getSnapshot().mutations).toHaveLength(1);
});

test('erase checks the stored queue, then removes only this account in one commit', async () => {
  const storage = memoryStorage();
  delete storage.subscribe;
  const other = setup({ key: 'account:10', storage });
  await other.session.ready;
  const keep = await storage.scan('');
  const { session } = setup({ storage });
  const writer = setup({ storage });
  await Promise.all([session.ready, writer.session.ready]);
  const pending = writer.client.mutations.edit({ input: { id: '1', title: 'Edit' } });
  void pending.catch(() => {});
  await pending.locallyPersisted;
  expect(session.getSnapshot().mutations).toEqual([]);
  await expect(session.erase()).rejects.toThrow('pending mutations');
  expect(session.getSnapshot().status).toBe('ready');
  await storage.writeBatch(
    Array.from({ length: 130 }, (_, i) => [`["account:1","cache-v2"]:entry:${i}`, i]),
  );
  const write = vi.spyOn(storage, 'writeBatch');
  await session.erase({ discardPending: true });
  expect(write).toHaveBeenCalledOnce();
  expect(await storage.scan('')).toEqual(keep);
  expect(session.getSnapshot()).toEqual({ mutations: [], status: 'disposed' });

  const reopened = setup({ storage });
  await reopened.session.ready;
  const fresh = await storage.scan('');
  await expect(writer.session.erase({ discardPending: true })).rejects.toThrow('erased');
  expect(writer.session.getSnapshot()).toEqual({ mutations: [], status: 'disposed' });
  expect(await storage.scan('')).toEqual(fresh);
});

test('erase cannot discard a mutation awaiting a server response', async () => {
  const response = Promise.withResolvers<Note>();
  const { client, mutate, session } = setup({ mutate: () => response.promise, online: () => true });
  const pending = client.mutations.edit({ input: { id: '1', title: 'Sent' } });
  await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
  try {
    await expect(session.erase({ discardPending: true })).rejects.toThrow('may have committed');
  } finally {
    response.resolve({ __typename: 'Note', id: '1', title: 'Sent' });
    await pending;
  }
});

test('failed erase leaves the session and its queued work usable', async () => {
  const { client, session, storage } = setup();
  const pending = client.mutations.edit({ input: { id: '1', title: 'Edit' } });
  void pending.catch(() => {});
  await pending.locallyPersisted;
  const before = await storage.scan('');
  vi.spyOn(storage, 'writeBatch').mockRejectedValueOnce(new Error('aborted'));
  await expect(session.erase({ discardPending: true })).rejects.toThrow('aborted');
  expect(await storage.scan('')).toEqual(before);
  expect(session.getSnapshot().status).toBe('ready');
  await session.erase({ discardPending: true });
  await expect(pending).rejects.toThrow('disposed');
  expect(await storage.scan('')).toEqual([]);
});

test('other tabs retire on erase and a missed notification cannot resurrect saved data', async () => {
  const { session, storage } = setup();
  const observer = setup({ storage });
  const silent = { ...storage };
  delete silent.subscribe;
  const stale = setup({ storage: silent });
  await Promise.all([observer.session.ready, stale.session.ready]);
  await session.erase();
  await waitFor(() => expect(observer.session.getSnapshot().status).toBe('disposed'));
  await expect(stale.session.clearCache()).rejects.toThrow('erased');
  expect(stale.session.getSnapshot().status).toBe('disposed');
  expect(await storage.scan('')).toEqual([]);
});

test('a cache-only observer can retry a timed-out restore on the next subscription', async () => {
  const original = setup();
  const request = { note: { id: '1', view: NoteView } };
  await original.client.request(request);
  await original.session.flush();
  original.session.dispose();

  vi.useFakeTimers();
  const { storage } = original;
  const gate = Promise.withResolvers<void>();
  const { read } = storage;
  storage.read = (key) => gate.promise.then(() => read(key));
  const { client, fetchById, session } = setup({ storage });
  const observer = client.observeRequest(request, { mode: 'cache-only', timeout: 10 });
  const stop = observer.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(10);
  expect(observer.getSnapshot().error).toMatchObject({ name: 'TimeoutError' });
  stop();
  gate.resolve();
  await session.ready;
  const unsubscribe = observer.subscribe(() => {});
  expect(observer.getSnapshot()).toMatchObject({ error: undefined, status: 'pending' });
  await vi.advanceTimersByTimeAsync(0);
  expect(observer.getSnapshot()).toMatchObject({
    data: { note: { id: '1' } },
    error: undefined,
    status: 'ready',
  });
  expect(fetchById).not.toHaveBeenCalled();
  unsubscribe();
});

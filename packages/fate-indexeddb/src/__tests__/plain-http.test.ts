import 'fake-indexeddb/auto';
import {
  clientSchema,
  createClient,
  createHTTPTransport,
  dataView,
  mutation,
  view,
} from '@nkzw/fate';
import { createPersistence } from '@nkzw/fate/persistence';
import { createMutationIdempotency, type MutationReceipt } from '@nkzw/fate/persistence/server';
import { createFateServer } from '@nkzw/fate/server';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createIndexedDBStorage } from '../index.ts';

type Note = { __typename: 'Note'; id: string; title: string };
type NoteInput = { id: string; title: string };

/**
 * Browsers only offer these to secure contexts, so a page on http://192.168.1.5:5173 has neither
 * Web Locks nor `crypto.randomUUID`. It does have `crypto.getRandomValues`.
 */
const stubOrigin = (origin: 'https' | 'http') => {
  const secure = origin === 'https';
  const { subtle } = crypto;
  vi.stubGlobal('navigator', {
    locks: secure ? { request: <T>(_name: string, run: () => Promise<T>) => run() } : undefined,
  });
  vi.stubGlobal('crypto', {
    getRandomValues: crypto.getRandomValues.bind(crypto),
    randomUUID: secure ? crypto.randomUUID.bind(crypto) : undefined,
    subtle: secure ? subtle : undefined,
  });
};

afterEach(() => vi.unstubAllGlobals());

const sendSavedMutation = async (origin: 'https' | 'http') => {
  const serverCrypto = crypto;
  const receipts = new Map<string, MutationReceipt>();
  const server = createFateServer({
    // Rejects mutation IDs that don't contain a v4 UUID.
    idempotency: createMutationIdempotency({
      scope: () => 'account:1',
      store: {
        transaction: (context, _scope, id, run) =>
          run({
            context,
            read: async () => receipts.get(id),
            write: async (receipt) => {
              receipts.set(id, receipt);
            },
          }),
      },
    }),
    mutations: {
      edit: {
        resolve: ({ input }: { input: NoteInput }) => ({ ...input, __typename: 'Note' as const }),
        type: 'Note',
      },
    },
    roots: {},
    sources: {
      getSource: () => {
        throw new Error('Unused');
      },
      registry: new Map(),
    },
  });
  stubOrigin(origin);
  const storage = createIndexedDBStorage({ name: `mutation:${origin}` });
  const mutations = { edit: mutation<Note, NoteInput, Note>('Note') };
  const client = createClient<[Record<never, never>, typeof mutations]>({
    mutations,
    persistence: createPersistence({ key: 'account:1', online: () => true, storage }),
    transport: createHTTPTransport<{ mutations: { edit: { input: NoteInput; output: Note } } }>({
      async fetch(input, init) {
        // The server still has Web Crypto when the browser runs on plain HTTP.
        const browserCrypto = crypto;
        vi.stubGlobal('crypto', serverCrypto);
        try {
          return await server.handleRequest(new Request(input, init));
        } finally {
          vi.stubGlobal('crypto', browserCrypto);
        }
      },
      live: false,
      url: 'http://192.168.1.5/fate',
    }),
    types: [{ fields: { title: 'scalar' }, type: 'Note' }],
  });
  try {
    await client.persistence!.ready;
    const pending = client.mutations.edit({ input: { id: '1', title: 'Saved' } });
    void pending.locallyPersisted.catch(() => {});
    expect((await pending).result).toMatchObject({ id: '1', title: 'Saved' });
    expect(receipts.size).toBe(1);
  } finally {
    client.persistence!.dispose();
  }
};

test('sends a saved mutation from an https page', () => sendSavedMutation('https'));

test('sends a saved mutation from a plain http page', () => sendSavedMutation('http'));

const note = dataView<{ id: string; title: string }>('Note')({ id: true, title: true });
const NoteView = view<Note>()({ title: true });
const schema = clientSchema({
  roots: { note: { id: 'main', type: 'Note' } },
  types: { Note: { defaults: (id) => ({ id, title: '' }), view: note } },
});

const saveClientState = async (origin: 'https' | 'http') => {
  stubOrigin(origin);
  const storage = createIndexedDBStorage({ name: `client-state:${origin}` });
  const open = () =>
    createClient({
      persistence: createPersistence({ key: 'notes', storage }),
    }).registerClientSchema(schema, ({ mutation }) => ({
      rename: mutation('Note', {
        resolve: ({ store }) => store.update('Note', 'main', { title: 'Saved' }),
      }),
    }));
  const client = open();
  try {
    await client.persistence!.ready;
    const pending = client.mutations.rename();
    void pending.locallyPersisted.catch(() => {});
    await pending;
  } finally {
    client.persistence!.dispose();
  }
  const reopened = open();
  try {
    await reopened.persistence!.ready;
    const ref = reopened.ref('Note', 'main', NoteView);
    expect((await reopened.readView(NoteView, ref)).data.title).toBe('Saved');
  } finally {
    reopened.persistence!.dispose();
  }
};

test('saves client state on an https page', () => saveClientState('https'));

test('saves client state on a plain http page', () => saveClientState('http'));

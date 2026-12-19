import { afterEach, expect, test, vi } from 'vite-plus/test';
import { z } from 'zod';
import { createClient } from '../client.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { createMutationIdempotency, type MutationReceipt } from '../idempotency.ts';
import { mutation } from '../mutation.ts';
import type { PersistenceSession } from '../persistence-types.ts';
import { createPersistence, type PersistenceStorage } from '../persistence.ts';
import { toEntityId } from '../ref.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createFateServer } from '../server/http.ts';
import { memoryStorage } from './persistenceStorage.ts';
import waitFor from './waitFor.ts';

type Note = { __typename: 'Note'; id: string; title: string };
type NoteInput = { id: string; title: string };
type RequestContext = { account: string | null };

const account = 'account:1';
const brokenNoteId = 'broken';
const serverErrorMaxAge = 60;
const sessions: Array<PersistenceSession> = [];

afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
});

const wait = (duration: number) => new Promise((resolve) => setTimeout(resolve, duration));

/** A real server whose resolver has a bug: saving one note always throws. */
const setupServer = ({
  context = () => ({ account }),
}: { context?: () => RequestContext } = {}) => {
  const receipts = new Map<string, MutationReceipt>();
  const resolve = vi.fn(({ input }: { input: NoteInput }) => {
    if (input.id === brokenNoteId) {
      throw new TypeError("Cannot read properties of undefined (reading 'trim')");
    }
    return { ...input, __typename: 'Note' as const };
  });
  const server = createFateServer({
    context,
    idempotency: createMutationIdempotency<RequestContext>({
      scope: (ctx) => ctx.account ?? '',
      store: {
        transaction: (context, scope, id, run) =>
          run({
            context,
            read: async () => receipts.get(`${scope}:${id}`),
            write: async (receipt) => {
              receipts.set(`${scope}:${id}`, receipt);
            },
          }),
      },
    }),
    mutations: {
      edit: { input: z.object({ id: z.string(), title: z.string() }), resolve, type: 'Note' },
    },
    roots: {},
    sources: {
      getSource: () => {
        throw new Error('Unused');
      },
      registry: createSourceRegistry<RequestContext>([]),
    },
  });
  return {
    fetch: (url: string | URL | Request, init?: RequestInit) =>
      server.handleRequest(new Request(url, init)),
    resolve,
  };
};

const setupClient = async (
  fetch: ReturnType<typeof setupServer>['fetch'],
  storage: PersistenceStorage = memoryStorage(),
) => {
  const mutations = { edit: mutation<Note, NoteInput, Note>('Note') };
  const client = createClient<[Record<never, never>, typeof mutations]>({
    mutations,
    persistence: createPersistence({
      key: account,
      // @ts-expect-error Remove this directive once fixed.
      mutationServerErrorMaxAge: serverErrorMaxAge,
      online: () => true,
      retryDelay: 5,
      storage,
    }),
    transport: createHTTPTransport<{
      mutations: { edit: { input: NoteInput; output: Note } };
    }>({ fetch, live: false, url: 'http://fate.test/' }),
    types: [{ fields: { title: 'scalar' }, type: 'Note' }],
  });
  const session = client.persistence!;
  sessions.push(session);
  await session.ready;

  const edit = (id: string) => {
    client.write('Note', { id, title: 'Original' }, new Set(['id', 'title']));
    const settled = vi.fn();
    const pending = client.mutations.edit({
      input: { id, title: 'Edited' },
      optimistic: { title: 'Edited' },
    });
    pending.then(settled, settled);
    return { locallyPersisted: pending.locallyPersisted, settled };
  };
  const title = (id: string) => client.store.read(toEntityId('Note', id))?.title;
  return { edit, session, title };
};

const delivered = (id: string) =>
  expect.objectContaining({ result: expect.objectContaining({ id, title: 'Edited' }) });

test.fails('a mutation the server keeps failing settles, rolls back and can be discarded', async () => {
  const { fetch } = setupServer();
  const { edit, session, title } = await setupClient(fetch);
  const { settled } = edit(brokenNoteId);

  await waitFor(() =>
    expect(session.getSnapshot().mutations).toMatchObject([
      { failureReason: expect.any(String), input: { id: brokenNoteId }, status: 'failed' },
    ]),
  );
  expect(settled).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: 'INTERNAL_ERROR', status: 500 }),
  );
  expect(title(brokenNoteId)).toBe('Original');

  await session.discard(session.getSnapshot().mutations[0].id);
  expect(session.getSnapshot().mutations).toHaveLength(0);
});

test.fails('a mutation the server keeps failing does not block the next one', async () => {
  const { fetch } = setupServer();
  const { edit } = await setupClient(fetch);
  await edit(brokenNoteId).locallyPersisted;
  const { settled } = edit('1');

  await waitFor(() => expect(settled).toHaveBeenCalledWith(delivered('1')));
});

test.fails('the limit counts from the first failed answer across reloads', async () => {
  const { fetch, resolve } = setupServer();
  const storage = memoryStorage();
  const { edit, session } = await setupClient(fetch, storage);
  edit(brokenNoteId);
  await waitFor(() => expect(session.getSnapshot().mutations[0]?.error).toBeDefined());
  session.dispose();
  await wait(serverErrorMaxAge);

  resolve.mockClear();
  const { session: reloaded } = await setupClient(fetch, storage);
  await waitFor(() =>
    expect(reloaded.getSnapshot().mutations).toMatchObject([{ status: 'failed' }]),
  );
  // The first answer after the reload is already past the limit.
  expect(resolve).toHaveBeenCalledOnce();
});

test('a mutation that fails once is retried and delivered before the next one', async () => {
  const { fetch, resolve } = setupServer();
  resolve.mockImplementationOnce(() => {
    throw new Error('Connection terminated unexpectedly');
  });
  const { edit } = await setupClient(fetch);
  const first = edit('1');
  await first.locallyPersisted;
  const second = edit('2');

  await waitFor(() => expect(second.settled).toHaveBeenCalledWith(delivered('2')));
  expect(first.settled).toHaveBeenCalledExactlyOnceWith(delivered('1'));
  expect(resolve.mock.calls.map(([{ input }]) => input.id)).toEqual(['1', '1', '2']);
});

test.each<{
  name: string;
  outage: { context?: () => RequestContext; fetch?: () => Promise<Response> };
}>([
  {
    name: 'a 502 page from a proxy',
    outage: { fetch: async () => new Response('<h1>Bad gateway</h1>', { status: 502 }) },
  },
  {
    name: 'a failed connection',
    outage: { fetch: () => Promise.reject(new TypeError('Failed to fetch')) },
  },
  { name: 'a signed-out account', outage: { context: () => ({ account: null }) } },
])('$name keeps the mutation queued for longer than the limit', async ({ outage }) => {
  let down = true;
  const attempts: Array<number> = [];
  const server = setupServer({
    context: () => (down && outage.context ? outage.context() : { account }),
  });
  const { edit, session, title } = await setupClient((url, init) => {
    attempts.push(Date.now());
    return down && outage.fetch ? outage.fetch() : server.fetch(url, init);
  });
  const { settled } = edit('1');

  await waitFor(() => expect(attempts.at(-1)! - attempts[0]).toBeGreaterThan(serverErrorMaxAge));
  const attempted = attempts.length;
  await waitFor(() => expect(attempts.length).toBeGreaterThan(attempted));
  expect(session.getSnapshot().mutations).not.toMatchObject([{ status: 'failed' }]);
  expect(session.getSnapshot().mutations).toHaveLength(1);
  expect(title('1')).toBe('Edited');
  expect(settled).not.toHaveBeenCalled();
  expect(server.resolve).not.toHaveBeenCalled();

  down = false;
  await waitFor(() => expect(settled).toHaveBeenCalledWith(delivered('1')));
});

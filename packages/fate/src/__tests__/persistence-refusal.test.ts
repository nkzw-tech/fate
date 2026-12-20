import { afterEach, expect, test, vi } from 'vite-plus/test';
import { z } from 'zod';
import { createClient } from '../client.ts';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { createMutationIdempotency, type MutationReceipt } from '../idempotency.ts';
import { mutation } from '../mutation.ts';
import type { PersistenceSession } from '../persistence-types.ts';
import { createPersistence } from '../persistence.ts';
import { FateRequestError } from '../protocol.ts';
import { toEntityId } from '../ref.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createFateServer } from '../server/http.ts';
import { memoryStorage } from './persistenceStorage.ts';
import waitFor from './waitFor.ts';

type Note = { __typename: 'Note'; id: string; title: string };
type NoteInput = { id: string; title: string };
type RequestContext = { account: string | null };

const account = 'account:1';
const lockedNoteId = 'locked';
const sessions: Array<PersistenceSession> = [];

afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
});

/** A client that delivers saved mutations to a real server, whose resolver refuses one note. */
const setup = async ({
  afterResponse,
  context = () => ({ account }),
  intercept,
}: {
  afterResponse?: (response: Response) => void;
  context?: () => RequestContext;
  /** Answer instead of the server, like a proxy in front of the app. */
  intercept?: () => Response | undefined;
} = {}) => {
  const receipts = new Map<string, MutationReceipt>();
  const resolve = vi.fn(({ input }: { input: NoteInput }) => {
    if (input.id === lockedNoteId) {
      throw new FateRequestError('FORBIDDEN', 'You cannot edit this note.');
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
      edit: {
        input: z.object({ id: z.string(), title: z.string().min(1) }),
        resolve,
        type: 'Note',
      },
    },
    roots: {},
    sources: {
      getSource: () => {
        throw new Error('Unused');
      },
      registry: createSourceRegistry<RequestContext>([]),
    },
  });
  const responses: Array<{ body: string; status: number }> = [];
  const mutations = { edit: mutation<Note, NoteInput, Note>('Note') };
  const client = createClient<[Record<never, never>, typeof mutations]>({
    mutations,
    persistence: createPersistence({
      key: account,
      online: () => true,
      retryDelay: 5,
      storage: memoryStorage(),
    }),
    transport: createHTTPTransport<{
      mutations: { edit: { input: NoteInput; output: Note } };
    }>({
      fetch: async (url, init) => {
        const response = intercept?.() ?? (await server.handleRequest(new Request(url, init)));
        responses.push({ body: await response.clone().text(), status: response.status });
        afterResponse?.(response);
        return response;
      },
      live: false,
      url: 'http://fate.test/',
    }),
    types: [{ fields: { title: 'scalar' }, type: 'Note' }],
  });
  const session = client.persistence!;
  sessions.push(session);
  await session.ready;

  const edit = (id: string, title = 'Edited') => {
    client.write('Note', { id, title: 'Original' }, new Set(['id', 'title']));
    const settled = vi.fn();
    const pending = client.mutations.edit({ input: { id, title }, optimistic: { title } });
    pending.then(settled, settled);
    return { locallyPersisted: pending.locallyPersisted, pending, settled };
  };
  const title = (id: string) => client.store.read(toEntityId('Note', id))?.title;
  return { edit, receipts, resolve, responses, session, title };
};

test('a mutation refused by its resolver settles and rolls back', async () => {
  const { edit, resolve, session, title } = await setup();
  const { pending } = edit(lockedNoteId);
  await expect(pending).rejects.toBeInstanceOf(FateRequestError);
  await expect(pending).rejects.toMatchObject({
    code: 'FORBIDDEN',
    message: 'You cannot edit this note.',
    status: 403,
  });
  expect(resolve).toHaveBeenCalledOnce();
  expect(title(lockedNoteId)).toBe('Original');
  expect(session.getSnapshot().mutations).toMatchObject([
    { input: { id: lockedNoteId }, status: 'failed' },
  ]);
});

test('a mutation refused by its resolver does not block the next one', async () => {
  const { edit } = await setup();
  await edit(lockedNoteId).locallyPersisted;
  const { settled } = edit('1');

  await waitFor(() =>
    expect(settled).toHaveBeenCalledWith(
      expect.objectContaining({ result: expect.objectContaining({ id: '1', title: 'Edited' }) }),
    ),
  );
});

test('a refusal by the resolver is an operation error in a successful response, without a receipt', async () => {
  const { edit, receipts, resolve, responses } = await setup();
  await edit(lockedNoteId).locallyPersisted;

  await waitFor(() => expect(resolve).toHaveBeenCalled());
  await waitFor(() => expect(responses).not.toHaveLength(0));
  expect(responses[0].status).toBe(200);
  expect(JSON.parse(responses[0].body)).toMatchObject({
    results: [{ error: { code: 'FORBIDDEN' }, ok: false }],
  });
  expect(receipts.size).toBe(0);
});

test('a validation error is final and does not block the next mutation', async () => {
  const { edit, resolve, title } = await setup();
  const invalid = edit('1', '');
  const next = edit('2');

  await waitFor(() =>
    expect(next.settled).toHaveBeenCalledWith(
      expect.objectContaining({ result: expect.objectContaining({ id: '2' }) }),
    ),
  );
  expect(invalid.settled).toHaveBeenCalledWith(
    expect.objectContaining({
      error: expect.objectContaining({ code: 'VALIDATION_ERROR', message: 'Validation failed.' }),
    }),
  );
  expect(title('1')).toBe('Original');
  expect(resolve).toHaveBeenCalledTimes(1);
});

const refuseContext = (code: 'FORBIDDEN' | 'UNAUTHORIZED') => (): RequestContext => {
  throw new FateRequestError(code, 'Sign in again.');
};

test.each<{
  name: string;
  refusal: { context?: () => RequestContext; intercept?: () => Response };
  status: number;
}>([
  {
    name: 'a 401 from the server context',
    refusal: { context: refuseContext('UNAUTHORIZED') },
    status: 401,
  },
  {
    name: 'a 403 from the server context',
    refusal: { context: refuseContext('FORBIDDEN') },
    status: 403,
  },
  {
    name: 'a 403 page from a proxy',
    refusal: { intercept: () => new Response('<h1>Access denied</h1>', { status: 403 }) },
    status: 403,
  },
  {
    name: 'a missing account in the idempotency scope',
    refusal: { context: () => ({ account: null }) },
    status: 200,
  },
  {
    name: 'another account in the idempotency scope',
    refusal: { context: () => ({ account: 'account:2' }) },
    status: 200,
  },
])('$name keeps the mutation until access returns', async ({ refusal, status }) => {
  let refused = true;
  const { edit, resolve, responses, session, title } = await setup({
    context: () => (refused && refusal.context ? refusal.context() : { account }),
    intercept: () => (refused ? refusal.intercept?.() : undefined),
  });
  const { settled } = edit('1');

  await waitFor(() => expect(responses.length).toBeGreaterThan(1));
  expect(responses[0].status).toBe(status);
  if (status === 200) {
    expect(JSON.parse(responses[0].body)).toMatchObject({
      results: [{ error: { code: 'UNAUTHORIZED' }, ok: false }],
    });
  }
  expect(session.getSnapshot().mutations).toHaveLength(1);
  expect(title('1')).toBe('Edited');
  expect(settled).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();

  refused = false;
  await waitFor(() =>
    expect(settled).toHaveBeenCalledWith(
      expect.objectContaining({ result: expect.objectContaining({ title: 'Edited' }) }),
    ),
  );
});

test('replays a lost response after signing back in without repeating the write', async () => {
  let signedIn = true;
  let lost = false;
  const { edit, resolve, responses, title } = await setup({
    afterResponse: () => {
      if (!lost) {
        lost = true;
        signedIn = false;
        throw new Error('Connection closed after commit.');
      }
    },
    context: () => ({ account: signedIn ? account : null }),
  });
  const { pending, settled } = edit('1');
  await waitFor(() => expect(responses.length).toBeGreaterThan(1));
  expect(settled).not.toHaveBeenCalled();
  expect(title('1')).toBe('Edited');
  signedIn = true;
  await expect(pending).resolves.toMatchObject({ result: { title: 'Edited' } });
  expect(resolve).toHaveBeenCalledOnce();
});

const forbidden = { extensions: { code: 'FORBIDDEN' }, message: 'Locked', path: ['result'] };
const refused = { data: { result: null }, errors: [forbidden] };

test.each([
  { body: refused, name: 'nullable root', terminal: true },
  { body: { ...refused, data: null }, name: 'non-null root', terminal: true },
  { body: refused, name: 'request-level 403', status: 403 },
  { body: { errors: [forbidden] }, name: 'missing data' },
  { body: { data: null, errors: [{ ...forbidden, path: ['other'] }] }, name: 'unrelated path' },
  {
    body: { ...refused, errors: [{ ...forbidden, path: { 0: 'result', length: 1 } }] },
    name: 'malformed path',
  },
  {
    body: {
      ...refused,
      errors: [{ ...forbidden, extensions: { code: 'FORBIDDEN', http: { status: 429 } } }],
    },
    name: 'conflicting status',
  },
  { body: { ...refused, errors: [{ ...forbidden, path: undefined }] }, name: 'global error' },
  {
    body: { ...refused, errors: [{ ...forbidden, path: ['result', 'title'] }] },
    name: 'nested field',
  },
  { body: { ...refused, data: { result: { id: '1' } } }, name: 'non-null result' },
  {
    body: { ...refused, errors: [forbidden, { message: 'Unknown failure' }] },
    name: 'mixed failures',
  },
  {
    body: { ...refused, errors: [{ ...forbidden, extensions: { code: 'UNAUTHENTICATED' } }] },
    name: 'authentication',
  },
])('GraphQL durable mutation delivery handles a $name', async ({ body, status, terminal }) => {
  const delivered: Array<string> = [];
  const mutations = { edit: mutation<Note, NoteInput, Note>('Note') };
  const client = createClient<[Record<never, never>, typeof mutations]>({
    mutations,
    persistence: createPersistence({
      key: account,
      online: () => true,
      retryDelay: 5,
      storage: memoryStorage(),
    }),
    transport: createGraphQLTransport({
      durableMutations: ['edit'],
      fetch: async (_url, init) => {
        const { extensions } = JSON.parse(String(init?.body));
        const id = extensions.fateMutation.id;
        delivered.push(id);
        if (delivered.length === 1) {
          return Response.json(body, { status: status ?? 200 });
        }
        return Response.json({
          data: {
            result: { __typename: 'Note', id: id === delivered[0] ? '1' : '2', title: 'Saved' },
          },
        });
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
    input: { id: '1', title: 'Edit' },
    optimistic: { title: 'Edit' },
  });
  const second = client.mutations.edit({ input: { id: '2', title: 'Next' } });
  const [outcome, later] = await Promise.allSettled([first, second]);
  expect(later).toMatchObject({ status: 'fulfilled', value: { result: { id: '2' } } });
  if (terminal) {
    expect(outcome).toMatchObject({
      reason: { code: 'FORBIDDEN', message: 'Locked', status: 403 },
      status: 'rejected',
    });
    expect(client.store.read(toEntityId('Note', '1'))?.title).toBe('Original');
    expect(session.getSnapshot().mutations).toMatchObject([{ status: 'failed' }]);
    expect(delivered).toHaveLength(2);
  } else {
    expect(outcome).toMatchObject({ status: 'fulfilled', value: { result: { id: '1' } } });
    expect(delivered).toEqual([delivered[0], delivered[0], expect.any(String)]);
    expect(session.getSnapshot().mutations).toHaveLength(0);
  }
});

test('a committed result that JSON cannot hold does not block the next mutation', async () => {
  const { edit, receipts, resolve, responses } = await setup();
  resolve.mockImplementationOnce(({ input }) => ({
    ...input,
    __typename: 'Note' as const,
    size: BigInt(5_000_000_000),
  }));
  const first = edit('1');
  await first.locallyPersisted;
  const second = edit('2');

  await waitFor(() => expect(second.settled).toHaveBeenCalledOnce());
  await expect(first.pending).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  await expect(second.pending).resolves.toMatchObject({ result: { id: '2' } });
  expect(receipts.size).toBe(2);
  expect(responses).toHaveLength(2);
  expect(resolve).toHaveBeenCalledTimes(2);
});

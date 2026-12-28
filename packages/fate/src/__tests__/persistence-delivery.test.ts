import { createRequire } from 'node:module';
import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { initTRPC, TRPCError } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { buildSchema, graphql as executeGraphQL, GraphQLError } from 'graphql';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { createMutationIdempotency, type MutationReceipt } from '../idempotency.ts';
import { mutation } from '../mutation.ts';
import type { MutationIdentity, PersistenceSession } from '../persistence-types.ts';
import { createPersistence, type PersistenceStorage } from '../persistence.ts';
import { FateRequestError } from '../protocol.ts';
import { toEntityId } from '../ref.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createFateServer } from '../server/http.ts';
import { createTRPCTransport, type Transport } from '../transport.ts';
import { memoryStorage } from './persistenceStorage.ts';
import waitFor from './waitFor.ts';

type Note = { __typename: 'Note'; id: string; title: string };
type NoteInput = { id: string; title: string };
type NoteTransport = Transport<{ edit: { input: NoteInput; output: Note } }>;
type RefusalCode = 'BAD_REQUEST' | 'FORBIDDEN' | 'NOT_FOUND';
type Handler = (request: Request) => Promise<Response>;
type EditNote = (input: NoteInput, refusal: (code: RefusalCode, message: string) => Error) => Note;
type NoteServer = Readonly<{
  /** Answers HTTP requests. Each server refuses a mutation with its own kind of error. */
  handler: (edit: EditNote) => Handler;
  transport: (handler: Handler) => NoteTransport;
}>;

const maxBodyBytes = 2000;
const url = 'http://fate.test/api';

const http: NoteServer = {
  handler: (edit) => {
    const receipts = new Map<string, MutationReceipt>();
    const server = createFateServer({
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
      maxBodyBytes,
      mutations: {
        edit: {
          resolve: ({ input }: { input: NoteInput }) =>
            edit(input, (code, message) => new FateRequestError(code, message)),
          type: 'Note',
        },
      },
      roots: {},
      sources: {
        getSource: () => {
          throw new Error('Unused');
        },
        registry: createSourceRegistry([]),
      },
    });
    return (request) => server.handleRequest(request);
  },
  transport: (handler) =>
    createHTTPTransport<{ mutations: { edit: { input: NoteInput; output: Note } } }>({
      fetch: (input, init) => handler(new Request(input, init)),
      live: false,
      url,
    }),
};

const schema = buildSchema(`
  directive @fateDurable on MUTATION
  input NoteInput { id: ID!, title: String! }
  type Note { id: ID!, title: String! }
  type Mutation { edit(input: NoteInput!): Note }
  type Query { note: Note }
`);

const graphql: NoteServer = {
  handler: (edit) => async (request) => {
    const body = await request.text();
    if (body.length > maxBodyBytes) {
      return new Response('Payload too large', { status: 413 });
    }
    const { extensions, query } = JSON.parse(body);
    const rootValue = {
      edit: ({ input }: { input: NoteInput }) => {
        if (extensions.fateMutation.replayOnly) {
          throw new GraphQLError('Missing receipt', {
            extensions: { code: 'NOT_FOUND', fateReceiptMissing: true },
          });
        }
        return edit(input, (code, message) => new GraphQLError(message, { extensions: { code } }));
      },
    };
    return Response.json(await executeGraphQL({ rootValue, schema, source: query }));
  },
  transport: (handler) =>
    createGraphQLTransport({
      durableMutations: ['edit'],
      fetch: (input, init) => handler(new Request(input, init)),
      live: false,
      mutations: { edit: { entity: 'Note', field: 'edit' } },
      types: [{ type: 'Note' }],
      url,
    }) as NoteTransport,
};

const createNoteRouter = (edit: EditNote) => {
  const missingReceipt = new Error('Receipt missing');
  const t = initTRPC.context<Record<string, unknown>>().create({
    errorFormatter({ error, shape }) {
      return error.cause === missingReceipt
        ? { ...shape, data: { ...shape.data, fateReceiptMissing: true } }
        : shape;
    },
  });
  return t.router({
    edit: t.procedure
      .input((value) => value as { identity: MutationIdentity; input: NoteInput })
      .mutation(({ input: { identity, input } }) => {
        if (identity.replayOnly) {
          throw new TRPCError({ cause: missingReceipt, code: 'NOT_FOUND' });
        }
        return edit(input, (code, message) => new TRPCError({ code, message }));
      }),
  });
};

const trpc = (
  createContext = () => ({}),
  trpcClient = { createTRPCClient, httpBatchLink },
): NoteServer => ({
  handler: (edit) => {
    const router = createNoteRouter(edit);
    return (req) => fetchRequestHandler({ createContext, endpoint: '/api', req, router });
  },
  transport: (handler) => {
    const client = trpcClient.createTRPCClient<ReturnType<typeof createNoteRouter>>({
      links: [
        trpcClient.httpBatchLink({
          fetch: (input, init) => handler(new Request(input as string, init as RequestInit)),
          url,
        }),
      ],
    });
    // The setup from "tRPC, GraphQL, and Custom Transports" in the persistence guide.
    return createTRPCTransport({
      byId: {},
      client,
      mutateDurably: (_name, input, _select, identity) =>
        client.edit.mutate({ identity, input: input as NoteInput }),
    }) as NoteTransport;
  },
});

// An adapter can load a different copy of the client with its own error constructor.
const commonJSClient = createRequire(import.meta.url)(
  '@trpc/client',
) as typeof import('@trpc/client');
const servers = { graphql, http, trpc: trpc(), trpcCommonJS: trpc(undefined, commonJSClient) };
const sessions: Array<PersistenceSession> = [];

afterEach(() => {
  vi.useRealTimers();
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
});

const setup = async (
  server: NoteServer,
  {
    intercept,
    mutationServerErrorMaxAge,
    refuse,
    storage = memoryStorage(),
  }: {
    /** Answers instead of the server, like a proxy in front of it. */
    intercept?: () => Response | undefined;
    mutationServerErrorMaxAge?: number;
    /** The server refuses to edit the note `locked` with this code. */
    refuse?: RefusalCode;
    storage?: PersistenceStorage;
  } = {},
) => {
  const resolve = vi.fn<EditNote>((input, refusal) => {
    if (refuse && input.id === 'locked') {
      throw refusal(refuse, 'You cannot edit this note.');
    }
    return { ...input, __typename: 'Note' };
  });
  const handler = server.handler(resolve);
  const respond = vi.fn(async (request: Request) => intercept?.() ?? (await handler(request)));
  const mutations = { edit: mutation<Note, NoteInput, Note>('Note') };
  const client = createClient<[Record<never, never>, typeof mutations]>({
    mutations,
    persistence: createPersistence({
      key: 'account:1',
      mutationServerErrorMaxAge,
      online: () => true,
      retryDelay: 5,
      storage,
    }),
    transport: server.transport(respond),
    types: [{ fields: { title: 'scalar' }, type: 'Note' }],
  });
  const session = client.persistence!;
  sessions.push(session);
  await session.ready;

  const edit = async (id: string, title = 'Edited') => {
    client.write('Note', { id, title: 'Original' }, new Set(['id', 'title']));
    const pending = client.mutations.edit({ input: { id, title }, optimistic: { title } });
    void pending.catch(() => {});
    await pending.locallyPersisted;
    return { pending };
  };
  return {
    edit,
    resolve,
    respond,
    session,
    statuses: () => session.getSnapshot().mutations.map(({ status }) => status),
    title: (id: string) => client.store.read(toEntityId('Note', id))?.title,
  };
};

test.each([
  ['http', 'FORBIDDEN'],
  ['http', 'NOT_FOUND'],
  ['graphql', 'FORBIDDEN'],
  ['graphql', 'NOT_FOUND'],
  ['trpc', 'BAD_REQUEST'],
  ['trpc', 'FORBIDDEN'],
  ['trpcCommonJS', 'FORBIDDEN'],
  ['trpc', 'NOT_FOUND'],
] as const)(
  'a %s mutation refused with %s fails and the next one is sent',
  async (name, refuse) => {
    const { edit, resolve, statuses, title } = await setup(servers[name], { refuse });
    await edit('locked');
    await edit('2');

    await waitFor(() => expect(statuses()).toEqual(['failed']));
    expect(title('locked')).toBe('Original');
    expect(title('2')).toBe('Edited');
    expect(resolve.mock.calls.map(([{ id }]) => id)).toEqual(['locked', '2']);
  },
);

test.each([
  ['http', 404],
  ['http', 405],
  ['http', 410],
  ['http', 500],
  ['http', 503],
  ['graphql', 404],
  ['graphql', 410],
  ['graphql', 415],
  ['graphql', 500],
  ['graphql', 503],
  ['trpc', 403],
  ['trpc', 404],
  ['trpc', 410],
  ['trpc', 500],
  ['trpc', 503],
] as const)('%s mutations wait while a proxy answers with a %s page', async (name, status) => {
  let deploying = true;
  const { edit, resolve, respond, session, statuses, title } = await setup(servers[name], {
    intercept: () => {
      if (!deploying) {
        return;
      }
      // Exercise both plain error pages and JSON responses that preserve tRPC metadata.
      return status === 410
        ? Response.json({ message: 'Gone' }, { status })
        : new Response('<h1>Not available</h1>', {
            headers: { 'content-type': 'text/html' },
            status,
          });
    },
    mutationServerErrorMaxAge: 1,
  });
  await edit('1');
  await edit('2');
  await waitFor(() => expect(respond.mock.calls.length).toBeGreaterThan(1));
  expect(resolve).not.toHaveBeenCalled();
  expect(session.getSnapshot().mutations[0].failureReason).toBeUndefined();
  expect(title('1')).toBe('Edited');
  deploying = false;

  await waitFor(() => expect(statuses()).toEqual([]));
  expect(resolve.mock.calls.map(([{ id }]) => id)).toEqual(['1', '2']);
});

test.each([
  { errors: ['Route missing'] },
  { errors: [null] },
  { errors: [{ detail: 'Route missing' }] },
])('a proxy 404 with invalid GraphQL errors $errors is retried', async (body) => {
  const { edit, resolve, statuses } = await setup(graphql, {
    intercept: vi.fn().mockReturnValueOnce(Response.json(body, { status: 404 })),
  });
  await edit('1');
  await waitFor(() => expect(statuses()).toEqual([]));
  expect(resolve).toHaveBeenCalledOnce();
});

test.each(['UNAUTHORIZED', 'TIMEOUT', 'TOO_MANY_REQUESTS'] as const)(
  'a tRPC mutation waits after %s until access returns',
  async (code) => {
    let blocked = true;
    const { edit, resolve, respond, statuses } = await setup(
      trpc(() => {
        if (blocked) {
          throw new TRPCError({ code });
        }
        return {};
      }),
    );
    await edit('1');
    await waitFor(() => expect(respond.mock.calls.length).toBeGreaterThan(1));
    expect(resolve).not.toHaveBeenCalled();
    blocked = false;

    await waitFor(() => expect(statuses()).toEqual([]));
    expect(resolve).toHaveBeenCalledOnce();
  },
);

test.each([
  ['http', 400],
  ['graphql', 400],
  ['trpc', 400],
  ['trpc', 413],
  ['trpcCommonJS', 413],
] as const)(
  'a %s request rejected with %s fails and the next one is sent',
  async (name, status) => {
    const { edit, resolve, statuses } = await setup(servers[name], {
      // tRPC preserves the HTTP response metadata only if the body parses as JSON.
      intercept: vi
        .fn()
        .mockReturnValueOnce(Response.json({ message: 'Invalid body' }, { status })),
    });
    await edit('1');
    await edit('2');
    await waitFor(() => expect(statuses()).toEqual(['failed']));
    expect(resolve.mock.calls.map(([{ id }]) => id)).toEqual(['2']);
  },
);

// The same body is too large on every attempt, so waiting would block the queue until it expires.
test.each(['http', 'graphql'] as const)(
  'a %s mutation that is too large fails and the next one is sent',
  async (name) => {
    const { edit, resolve, statuses } = await setup(servers[name]);
    await edit('1', 'x'.repeat(maxBodyBytes));
    await edit('2');

    await waitFor(() => expect(statuses()).toEqual(['failed']));
    expect(resolve.mock.calls.map(([{ id }]) => id)).toEqual(['2']);
  },
);

test('a saved mutation retries a 429 and rolls back a 409 using the server status', async () => {
  const { edit, resolve, statuses, title } = await setup(http);
  resolve.mockImplementationOnce(() => {
    throw new FateRequestError('FORBIDDEN', 'Rate limited', { status: 429 });
  });
  await expect((await edit('1')).pending).resolves.toMatchObject({ result: { id: '1' } });
  expect(resolve).toHaveBeenCalledTimes(2);

  resolve.mockImplementationOnce(() => {
    throw new FateRequestError('INTERNAL_ERROR', 'Conflict', { status: 409 });
  });
  await expect((await edit('2')).pending).resolves.toMatchObject({ error: { status: 409 } });
  expect(statuses()).toEqual(['failed']);
  expect(title('2')).toBe('Original');
  expect(resolve).toHaveBeenCalledTimes(3);
});

test('a 410 for a deleted note does not mark the mutation as expired', async () => {
  const { edit, resolve, session } = await setup(http);
  resolve.mockImplementationOnce(() => {
    throw new FateRequestError('NOT_FOUND', 'Note deleted', { status: 410 });
  });
  await expect((await edit('1')).pending).rejects.toMatchObject({ code: 'NOT_FOUND', status: 410 });
  expect(session.getSnapshot().mutations[0].failureReason).toBeUndefined();
});

const hour = 3_600_000;
const fail = () => {
  throw new TypeError('Failure');
};

test.each([
  ['http', 500],
  ['http', 503],
  ['graphql', 500],
  ['trpc', 500],
] as const)(
  'an opted-in %s queue with a %i advances only after the server confirms a missing receipt',
  async (name, status) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { edit, resolve, session, statuses, title } = await setup(servers[name], {
      mutationServerErrorMaxAge: hour,
    });
    resolve.mockImplementation(({ id, title }) => {
      if (id === 'broken') {
        if (name === 'graphql') {
          throw new GraphQLError('Failure', { extensions: { code: 'INTERNAL_SERVER_ERROR' } });
        }
        if (status === 503) {
          throw new FateRequestError('INTERNAL_ERROR', 'Service down', { status });
        }
        throw new Error('Failure');
      }
      return { __typename: 'Note', id, title };
    });
    const first = await edit('broken');
    const second = await edit('2');
    await waitFor(() => expect(session.getSnapshot().mutations[0]?.error).toBeDefined());
    expect(statuses()).toEqual(['queued', 'queued']);
    vi.setSystemTime(Date.now() + hour);
    session.retry();
    await expect(first.pending).rejects.toMatchObject({ code: 'INTERNAL_ERROR', status });
    await expect(second.pending).resolves.toMatchObject({ result: { id: '2' } });
    expect(title('broken')).toBe('Original');
    const [failure] = session.getSnapshot().mutations;
    expect(failure).toMatchObject({
      failureReason: 'server-error',
      input: { id: 'broken' },
      status: 'failed',
    });
    expect(resolve.mock.calls.map(([{ id }]) => id)).toEqual(['broken', 'broken', '2']);
    await session.discard(failure.id);
    expect(statuses()).toEqual([]);
  },
);

test('the first server error survives a reload', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const options = { mutationServerErrorMaxAge: hour, storage: memoryStorage() };
  const first = await setup(http, options);
  first.resolve.mockImplementation(fail);
  await first.edit('1');
  await waitFor(() => expect(first.session.getSnapshot().mutations[0]?.error).toBeDefined());
  first.session.dispose();
  vi.setSystemTime(Date.now() + hour);
  const next = await setup(http, options);
  next.resolve.mockImplementation(fail);
  await waitFor(() => expect(next.statuses()).toEqual(['failed']));
  expect(next.resolve).toHaveBeenCalledOnce();
});

test('without a server error limit a long failure remains retryable', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const { edit, resolve, session } = await setup(http);
  resolve.mockImplementationOnce(fail).mockImplementationOnce(fail);
  const { pending } = await edit('1');
  await waitFor(() => expect(session.getSnapshot().mutations[0]?.error).toBeDefined());
  vi.setSystemTime(Date.now() + hour);
  session.retry();
  await waitFor(() => {
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(session.getSnapshot().mutations[0]?.status).toBe('queued');
  });
  vi.setSystemTime(Date.now() + hour);
  session.retry();
  await expect(pending).resolves.toMatchObject({ result: { id: '1' } });
});

test.each(['proxy', 'missing-mutation'])(
  'a receipt check waits out a %s 404 and recovers an already committed write',
  async (outage) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let available = false;
    const replay = vi.fn();
    const { edit, resolve, session } = await setup(
      {
        ...http,
        handler(edit) {
          const handle = http.handler(edit);
          return async (request) => {
            const {
              operations: [{ id, mutation }],
            } = (await request.clone().json()) as {
              operations: Array<{ id: string; mutation: MutationIdentity }>;
            };
            if (mutation.replayOnly) {
              replay(mutation.id);
              if (available) {
                return handle(request);
              }
              if (outage === 'missing-mutation') {
                return Response.json({
                  results: [{ error: { code: 'NOT_FOUND', message: 'Deploying' }, id, ok: false }],
                  version: 4,
                });
              }
              return new Response('Deploying', { status: 404 });
            }
            await handle(request);
            return Response.json({
              results: [
                { error: { code: 'INTERNAL_ERROR', message: 'Lost result' }, id, ok: false },
              ],
              version: 4,
            });
          };
        },
      },
      { mutationServerErrorMaxAge: hour },
    );
    const { pending } = await edit('1');
    await waitFor(() => expect(session.getSnapshot().mutations[0]?.error).toBeDefined());
    vi.setSystemTime(Date.now() + hour);
    session.retry();
    await waitFor(() =>
      expect(session.getSnapshot().mutations[0]).toMatchObject({
        error: 'Deploying',
        status: 'queued',
      }),
    );
    available = true;
    vi.setSystemTime(Date.now() + hour);
    session.retry();
    await expect(pending).resolves.toMatchObject({ result: { id: '1' } });
    expect(resolve).toHaveBeenCalledOnce();
    expect(replay).toHaveBeenCalledTimes(2);
    expect(replay.mock.calls[0]).toEqual(replay.mock.calls[1]);
  },
);

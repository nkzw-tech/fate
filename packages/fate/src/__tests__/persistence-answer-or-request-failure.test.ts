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
import { createPersistence } from '../persistence.ts';
import { FateRequestError } from '../protocol.ts';
import { toEntityId } from '../ref.ts';
import { createSourceRegistry } from '../server/executor.ts';
import { createFateServer } from '../server/http.ts';
import { createTRPCTransport, type Transport } from '../transport.ts';
import { memoryStorage } from './persistenceStorage.ts';

// A saved mutation can fail in two ways. Either the server answered the mutation, so a refusal is
// final, or the whole request failed, so the mutation should wait and be sent again.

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
    const { query } = JSON.parse(body);
    const rootValue = {
      edit: ({ input }: { input: NoteInput }) =>
        edit(input, (code, message) => new GraphQLError(message, { extensions: { code } })),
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
  const t = initTRPC.context<Record<string, unknown>>().create();
  return t.router({
    edit: t.procedure
      .input((value) => value as { identity: MutationIdentity; input: NoteInput })
      .mutation(({ input: { input } }) =>
        edit(input, (code, message) => new TRPCError({ code, message })),
      ),
  });
};

const trpc = (createContext = () => ({})): NoteServer => ({
  handler: (edit) => {
    const router = createNoteRouter(edit);
    return (req) => fetchRequestHandler({ createContext, endpoint: '/api', req, router });
  },
  transport: (handler) => {
    const client = createTRPCClient<ReturnType<typeof createNoteRouter>>({
      links: [
        httpBatchLink({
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

const servers = { graphql, http, trpc: trpc() };
const sessions: Array<PersistenceSession> = [];

afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.dispose();
  }
});

const setup = async (
  server: NoteServer,
  {
    intercept,
    refuse,
  }: {
    /** Answers instead of the server, like a proxy in front of it. */
    intercept?: () => Response | undefined;
    /** The server refuses to edit the note `locked` with this code. */
    refuse?: RefusalCode;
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
      online: () => true,
      retryDelay: 5,
      storage: memoryStorage(),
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
  };
  return {
    edit,
    resolve,
    respond,
    statuses: () => session.getSnapshot().mutations.map(({ status }) => status),
    title: (id: string) => client.store.read(toEntityId('Note', id))?.title,
  };
};

const expectFinalRefusal = async (server: NoteServer, refuse: RefusalCode) => {
  const { edit, resolve, statuses, title } = await setup(server, { refuse });
  await edit('locked');
  await edit('2');

  await vi.waitFor(() => expect(statuses()).toEqual(['failed']));
  expect(title('locked')).toBe('Original');
  expect(title('2')).toBe('Edited');
  expect(resolve.mock.calls.map(([{ id }]) => id)).toEqual(['locked', '2']);
};

test.fails('a tRPC mutation refused with FORBIDDEN fails and the next one is sent', () =>
  expectFinalRefusal(servers.trpc, 'FORBIDDEN'));

test.each([
  ['http', 'FORBIDDEN'],
  ['http', 'NOT_FOUND'],
  ['graphql', 'FORBIDDEN'],
  ['graphql', 'NOT_FOUND'],
  ['trpc', 'BAD_REQUEST'],
  ['trpc', 'NOT_FOUND'],
] as const)('a %s mutation refused with %s fails and the next one is sent', (name, refuse) =>
  expectFinalRefusal(servers[name], refuse),
);

const expectDeliveryAfterOutage = async (server: NoteServer, status: number) => {
  let deploying = true;
  const { edit, resolve, respond, statuses, title } = await setup(server, {
    intercept: () =>
      deploying
        ? new Response('<h1>Not available</h1>', {
            headers: { 'content-type': 'text/html' },
            status,
          })
        : undefined,
  });
  await edit('1');
  await edit('2');
  await vi.waitFor(() => expect(respond.mock.calls.length).toBeGreaterThan(1));
  expect(resolve).not.toHaveBeenCalled();
  deploying = false;

  await vi.waitFor(() => expect(statuses().filter((status) => status !== 'failed')).toEqual([]));
  expect(statuses()).toEqual([]);
  expect(resolve.mock.calls.map(([{ id }]) => id)).toEqual(['1', '2']);
  expect(title('1')).toBe('Edited');
};

test.fails.each(['http', 'graphql'] as const)(
  '%s mutations wait while a proxy answers with a 404 page',
  (name) => expectDeliveryAfterOutage(servers[name], 404),
);

test.each([
  ['http', 503],
  ['graphql', 503],
  ['trpc', 503],
  ['trpc', 404],
  ['trpc', 403],
] as const)('%s mutations wait while a proxy answers with a %s page', (name, status) =>
  expectDeliveryAfterOutage(servers[name], status),
);

test('a tRPC mutation waits until the user signs in again', async () => {
  let signedOut = true;
  const { edit, resolve, respond, statuses } = await setup(
    trpc(() => {
      if (signedOut) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in again.' });
      }
      return {};
    }),
  );
  await edit('1');
  await vi.waitFor(() => expect(respond.mock.calls.length).toBeGreaterThan(1));
  expect(resolve).not.toHaveBeenCalled();
  signedOut = false;

  await vi.waitFor(() => expect(statuses()).toEqual([]));
  expect(resolve).toHaveBeenCalledOnce();
});

// The same body is too large on every attempt, so waiting would block the queue until it expires.
test.each(['http', 'graphql'] as const)(
  'a %s mutation that is too large fails and the next one is sent',
  async (name) => {
    const { edit, resolve, statuses } = await setup(servers[name]);
    await edit('1', 'x'.repeat(maxBodyBytes));
    await edit('2');

    await vi.waitFor(() => expect(statuses()).toEqual(['failed']));
    expect(resolve.mock.calls.map(([{ id }]) => id)).toEqual(['2']);
  },
);

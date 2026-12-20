// oxlint-disable workspaces/no-absolute-imports -- Check the declarations that consumers import.
import {
  type createHTTPTransport,
  type createClient,
  type createTRPCTransport,
  type FateClient,
  type GraphQLTransportOptions,
  type HydrateOptions,
  mutation,
  type RequestOptions,
  type Pagination,
} from '@nkzw/fate';
import type { PersistenceOptions } from '@nkzw/fate/persistence';
import type { createMutationIdempotency } from '@nkzw/fate/persistence/server';
import {
  createFateServerTypes,
  createFateServer,
  dataView,
  type InferFateAPI,
  type DataViewListOptions,
  type ConnectionPagination,
  type SourceInput,
  memo,
  resolver,
} from '@nkzw/fate/server';
import type { createDrizzleSourceAdapter, DrizzleQueryExtra } from '@nkzw/fate/server/drizzle';
import { createPrismaSourceAdapter } from '@nkzw/fate/server/prisma';
import { z } from 'zod';
// oxlint-enable workspaces/no-absolute-imports

type User = { __typename: 'User'; id: string; name: string };
type UserInput = { id: string; name: string };

const rename = mutation<User, UserInput, User>('User');
declare const client: FateClient<Record<never, never>, { rename: typeof rename }>;

type ClientOptions = Parameters<typeof createClient>[0];
type HTTPTransportOptions = Parameters<typeof createHTTPTransport>[0];
type TRPCTransportOptions = Parameters<typeof createTRPCTransport>[0];
type MutationCall = Parameters<typeof client.mutations.rename>[0];
type ServerOptions = Parameters<typeof createFateServer>[0];
type ServerLiveOptions = Exclude<NonNullable<ServerOptions['live']>, false | { emit: unknown }>;
type ServerMutation = NonNullable<ServerOptions['mutations']>[string];
type ServerQuery = NonNullable<ServerOptions['queries']>[string];
type ServerList = NonNullable<ServerOptions['lists']>[string];
type IdempotencyOptions = Parameters<typeof createMutationIdempotency>[0];
type DrizzleOptions = Parameters<typeof createDrizzleSourceAdapter>[0];
type PrismaOptions = Parameters<typeof createPrismaSourceAdapter>[0];

// Exercise the declarations that consumers import, including newly added options.
declare function allUndefined<T>(): Record<keyof T, undefined>;
declare const pagination: ConnectionPagination;
export const clientPage: Pagination = pagination;

const resolve = () => null;
const server = createFateServerTypes<{ user: User }>();

export const options = [
  allUndefined<RequestOptions>() satisfies RequestOptions,
  allUndefined<HydrateOptions>() satisfies HydrateOptions,
  allUndefined<ClientOptions>() satisfies ClientOptions,
  { ...allUndefined<MutationCall>(), input: { id: '1', name: 'Ada' } } satisfies MutationCall,
  mutation<User, UserInput, User>('User', { optimistic: undefined }),
  { ...allUndefined<HTTPTransportOptions>(), url: '/fate' } satisfies HTTPTransportOptions,
  allUndefined<
    Omit<TRPCTransportOptions, 'byId' | 'client'>
  >() satisfies Partial<TRPCTransportOptions>,
  allUndefined<
    Omit<GraphQLTransportOptions, 'types' | 'url'>
  >() satisfies Partial<GraphQLTransportOptions>,
  allUndefined<Omit<ServerOptions, 'roots' | 'sources'>>() satisfies Partial<ServerOptions>,
  allUndefined<Omit<ServerLiveOptions, 'bus'>>() satisfies Partial<ServerLiveOptions>,
  { input: undefined, resolve, type: 'User' } satisfies ServerMutation,
  { resolve, type: undefined } satisfies ServerQuery,
  {
    defaultSize: undefined,
    resolve: () => ({
      items: [],
      pagination: {
        hasNext: false,
        hasPrevious: false,
        nextCursor: undefined,
        previousCursor: undefined,
      },
    }),
    type: undefined,
  } satisfies ServerList,
  resolver<User>({ authorize: undefined, resolve, select: undefined }),
  memo<User>({ authorize: undefined, resolve, select: undefined }),
  server.resolver<User>({ authorize: undefined, resolve, select: undefined }),
  server.memo<User>({ authorize: undefined, resolve, select: undefined }),
  { orderBy: undefined } satisfies DataViewListOptions,
  { allowLegacyIdentities: undefined, maxAge: undefined } satisfies Partial<IdempotencyOptions>,
  { args: undefined, select: [] } satisfies SourceInput,
  { where: undefined } satisfies DrizzleQueryExtra,
  allUndefined<Omit<DrizzleOptions, 'db' | 'views'>>() satisfies Partial<DrizzleOptions>,
  allUndefined<Omit<PrismaOptions, 'views'>>() satisfies Partial<PrismaOptions>,
  allUndefined<Omit<PersistenceOptions, 'key' | 'storage'>>() satisfies Partial<PersistenceOptions>,
];

// A resolver can still require a concrete shape whenever args are present.
const byName = createFateServer({
  queries: {
    byName: { resolve: ({ input }: { input: { args?: { name: string } } }) => input.args?.name },
  },
  roots: {},
  sources: createPrismaSourceAdapter({ views: [] }),
});
type Args = InferFateAPI<typeof byName>['queries']['byName']['input']['args'];
export const args: Args = { name: 'Ada' };
// @ts-expect-error The argument type is preserved.
export const invalidArgs: Args = { name: 1 };

const reads = createFateServer({
  lists: {
    search: {
      args: z.object({ limit: z.string().transform(Number) }),
      resolve: ({ input }) => {
        const limit: number = input.args.limit;
        return { items: [], pagination: { hasNext: limit > 0, hasPrevious: false } };
      },
    },
  },
  queries: {
    legacy: {
      args: undefined,
      resolve: ({ input }: { input: { args?: { name: string } } }) => input.args?.name,
    },
  },
  roots: {},
  sources: createPrismaSourceAdapter({ views: [] }),
});
type Reads = InferFateAPI<typeof reads>;
export const filter: Reads['lists']['search']['input']['args'] = { after: undefined, limit: '10' };
// @ts-expect-error Clients send the schema input, before transformation.
export const invalidFilter: Reads['lists']['search']['input']['args'] = { limit: 10 };
export const legacy: Reads['queries']['legacy']['input']['args'] = { name: 'Ada' };
// @ts-expect-error Explicit undefined keeps the existing resolver argument type.
export const invalidLegacy: Reads['queries']['legacy']['input']['args'] = { name: 1 };

createFateServer({
  queries: {
    // @ts-expect-error A schema needs a parse method or a Standard Schema validator.
    invalid: { args: {}, resolve: () => null },
  },
  roots: {},
  sources: createPrismaSourceAdapter({ views: [] }),
});

dataView<User>('User')({
  // @ts-expect-error A denied name resolves to null even when its stored value is required.
  label: memo({ resolve: (_: User, { name }) => name.toUpperCase(), select: { name: true } }),
  name: resolver({ authorize: { check: () => false }, resolve: () => 'Ada' }),
});

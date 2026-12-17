// Apps compiled with `exactOptionalPropertyTypes` forward their own optional
// values into fate's options. Each `@ts-expect-error` marks a public optional
// property that still rejects an explicit `undefined`. Remove the directive
// once that property is typed as `?: T | undefined`.
// oxlint-disable workspaces/no-absolute-imports -- Check the declarations that consumers import.
import {
  type createHTTPTransport,
  type createClient,
  type createTRPCTransport,
  type FateClient,
  type HydrateOptions,
  mutation,
  type RequestOptions,
} from '@nkzw/fate';
import type { PersistenceOptions } from '@nkzw/fate/persistence';
import type { createMutationIdempotency } from '@nkzw/fate/persistence/server';
import { type createFateServer, type DataViewListOptions, memo, resolver } from '@nkzw/fate/server';
import type { createDrizzleSourceAdapter } from '@nkzw/fate/server/drizzle';
import type { createPrismaSourceAdapter } from '@nkzw/fate/server/prisma';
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

const input = { id: '1', name: 'Ada' };
const resolve = () => null;
const resolveList = () => ({ items: [], pagination: { hasNext: false, hasPrevious: false } });

// Requests: `fate.request`, `useRequest` in vue-fate, and `useRefetch` in react-fate.
export const requestOptions: ReadonlyArray<RequestOptions> = [
  // @ts-expect-error Remove this directive once fixed: RequestOptions.mode rejects undefined.
  { mode: undefined },
  // @ts-expect-error Remove this directive once fixed: RequestOptions.signal rejects undefined.
  { signal: undefined },
  // @ts-expect-error Remove this directive once fixed: RequestOptions.timeout rejects undefined.
  { timeout: undefined },
];

// `fate.hydrate(snapshot, options)`.
export const hydrateOptions: ReadonlyArray<HydrateOptions> = [
  // @ts-expect-error Remove this directive once fixed: HydrateOptions.merge rejects undefined.
  { merge: undefined },
];

// `createClient(options)`.
export const clientOptions: ReadonlyArray<Partial<ClientOptions>> = [
  // @ts-expect-error Remove this directive once fixed: createClient options.gcReleaseBufferSize rejects undefined.
  { gcReleaseBufferSize: undefined },
  // @ts-expect-error Remove this directive once fixed: createClient options.hydrationScope rejects undefined.
  { hydrationScope: undefined },
  // @ts-expect-error Remove this directive once fixed: createClient options.mutations rejects undefined.
  { mutations: undefined },
  // @ts-expect-error Remove this directive once fixed: createClient options.roots rejects undefined.
  { roots: undefined },
  // @ts-expect-error Remove this directive once fixed: createClient options.transport rejects undefined.
  { transport: undefined },
  // @ts-expect-error Remove this directive once fixed: createClient options.types rejects undefined.
  { types: undefined },
];

// `fate.mutations.rename(options)`. Mutation actions take the same options.
export const mutationCalls: ReadonlyArray<MutationCall> = [
  // @ts-expect-error Remove this directive once fixed: MutationOptions.args rejects undefined.
  { args: undefined, input },
  // @ts-expect-error Remove this directive once fixed: MutationOptions.delete rejects undefined.
  { delete: undefined, input },
  // @ts-expect-error Remove this directive once fixed: MutationOptions.insert rejects undefined.
  { input, insert: undefined },
  // @ts-expect-error Remove this directive once fixed: MutationOptions.invalidate rejects undefined.
  { input, invalidate: undefined },
  // @ts-expect-error Remove this directive once fixed: MutationOptions.optimistic rejects undefined.
  { input, optimistic: undefined },
  // @ts-expect-error Remove this directive once fixed: MutationOptions.persist rejects undefined.
  { input, persist: undefined },
  // @ts-expect-error Remove this directive once fixed: MutationOptions.remove rejects undefined.
  { input, remove: undefined },
  // @ts-expect-error Remove this directive once fixed: MutationOptions.view rejects undefined.
  { input, view: undefined },
];

// `mutation(entity, options)`.
// @ts-expect-error Remove this directive once fixed: mutation options.optimistic rejects undefined.
export const optimisticRename = mutation<User, UserInput, User>('User', { optimistic: undefined });

// `createHTTPTransport(options)` and `createTRPCTransport(options)`.
export const httpTransportOptions: ReadonlyArray<HTTPTransportOptions> = [
  // @ts-expect-error Remove this directive once fixed: createHTTPTransport options.live rejects undefined.
  { live: undefined, url: '/fate' },
  // @ts-expect-error Remove this directive once fixed: createHTTPTransport options.mixedLists rejects undefined.
  { mixedLists: undefined, url: '/fate' },
];
export const trpcTransportOptions: ReadonlyArray<Partial<TRPCTransportOptions>> = [
  // @ts-expect-error Remove this directive once fixed: createTRPCTransport options.lists rejects undefined.
  { lists: undefined },
  // @ts-expect-error Remove this directive once fixed: createTRPCTransport options.mixedLists rejects undefined.
  { mixedLists: undefined },
  // @ts-expect-error Remove this directive once fixed: createTRPCTransport options.mutations rejects undefined.
  { mutations: undefined },
  // @ts-expect-error Remove this directive once fixed: createTRPCTransport options.queries rejects undefined.
  { queries: undefined },
];

// `createFateServer(options)`.
export const serverOptions: ReadonlyArray<Partial<ServerOptions>> = [
  // @ts-expect-error Remove this directive once fixed: createFateServer options.complexity rejects undefined.
  { complexity: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer options.context rejects undefined.
  { context: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer options.fieldErrors rejects undefined.
  { fieldErrors: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer options.idempotency rejects undefined.
  { idempotency: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer options.lists rejects undefined.
  { lists: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer options.live rejects undefined.
  { live: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer options.maxBodyBytes rejects undefined.
  { maxBodyBytes: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer options.maxOperations rejects undefined.
  { maxOperations: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer options.maxPageSize rejects undefined.
  { maxPageSize: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer options.mutations rejects undefined.
  { mutations: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer options.queries rejects undefined.
  { queries: undefined },
];
export const serverLiveOptions: ReadonlyArray<Partial<ServerLiveOptions>> = [
  // @ts-expect-error Remove this directive once fixed: createFateServer live.allowLegacyConnections rejects undefined.
  { allowLegacyConnections: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer live.authorize rejects undefined.
  { authorize: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer live.maxConnections rejects undefined.
  { maxConnections: undefined },
  // @ts-expect-error Remove this directive once fixed: createFateServer live.maxQueueSize rejects undefined.
  { maxQueueSize: undefined },
];

// Operation definitions passed to `createFateServer({ lists, mutations, queries })`.
export const serverMutations: ReadonlyArray<ServerMutation> = [
  // @ts-expect-error Remove this directive once fixed: server mutation definition.input rejects undefined.
  { input: undefined, resolve, type: 'User' },
];
export const serverQueries: ReadonlyArray<ServerQuery> = [
  // @ts-expect-error Remove this directive once fixed: server query definition.type rejects undefined.
  { resolve, type: undefined },
];
export const serverLists: ReadonlyArray<ServerList> = [
  // @ts-expect-error Remove this directive once fixed: server list definition.defaultSize rejects undefined.
  { defaultSize: undefined, resolve: resolveList },
  // @ts-expect-error Remove this directive once fixed: server list definition.type rejects undefined.
  { resolve: resolveList, type: undefined },
];

// Data view fields and `list(view, options)`.
// @ts-expect-error Remove this directive once fixed: resolver options.authorize rejects undefined.
export const authorizedResolver = resolver<User>({ authorize: undefined, resolve });
// @ts-expect-error Remove this directive once fixed: resolver options.select rejects undefined.
export const selectedResolver = resolver<User>({ resolve, select: undefined });
// @ts-expect-error Remove this directive once fixed: memo options.authorize rejects undefined.
export const authorizedMemo = memo<User>({ authorize: undefined, resolve });
export const listOptions: ReadonlyArray<DataViewListOptions> = [
  // @ts-expect-error Remove this directive once fixed: DataViewListOptions.orderBy rejects undefined.
  { orderBy: undefined },
];

// `createMutationIdempotency(options)`.
export const idempotencyOptions: ReadonlyArray<Partial<IdempotencyOptions>> = [
  // @ts-expect-error Remove this directive once fixed: createMutationIdempotency options.allowLegacyIdentities rejects undefined.
  { allowLegacyIdentities: undefined },
  // @ts-expect-error Remove this directive once fixed: createMutationIdempotency options.maxAge rejects undefined.
  { maxAge: undefined },
];

// `createDrizzleSourceAdapter(options)` and `createPrismaSourceAdapter(options)`.
export const drizzleOptions: ReadonlyArray<Partial<DrizzleOptions>> = [
  // @ts-expect-error Remove this directive once fixed: createDrizzleSourceAdapter options.maxPageSize rejects undefined.
  { maxPageSize: undefined },
  // @ts-expect-error Remove this directive once fixed: createDrizzleSourceAdapter options.nestedPaginationBatching rejects undefined.
  { nestedPaginationBatching: undefined },
  // @ts-expect-error Remove this directive once fixed: createDrizzleSourceAdapter options.nestedPaginationConcurrency rejects undefined.
  { nestedPaginationConcurrency: undefined },
  // @ts-expect-error Remove this directive once fixed: createDrizzleSourceAdapter options.schema rejects undefined.
  { schema: undefined },
];
export const prismaOptions: ReadonlyArray<Partial<PrismaOptions>> = [
  // @ts-expect-error Remove this directive once fixed: createPrismaSourceAdapter options.maxPageSize rejects undefined.
  { maxPageSize: undefined },
  // @ts-expect-error Remove this directive once fixed: createPrismaSourceAdapter options.prisma rejects undefined.
  { prisma: undefined },
];

// Control: these optional properties already accept `undefined`.
export const passing = [
  { deferred: undefined, persist: undefined } satisfies RequestOptions,
  {
    hydrationLimits: undefined,
    onFieldError: undefined,
    onLiveError: undefined,
    persistence: undefined,
  } satisfies Partial<ClientOptions>,
  {
    eventSource: undefined,
    fetch: undefined,
    headers: undefined,
    liveRetryMs: undefined,
    liveUrl: undefined,
    releaseHiddenAfter: undefined,
    url: '/fate',
  } satisfies HTTPTransportOptions,
  { mutateDurably: undefined } satisfies Partial<TRPCTransportOptions>,
  {
    autoConnect: undefined,
    clientState: undefined,
    filter: undefined,
    maxAge: undefined,
    maxBytes: undefined,
    mutationMaxAge: undefined,
    online: undefined,
    retryDelay: undefined,
  } satisfies Partial<PersistenceOptions>,
  memo({ resolve: (_user: User) => null, select: undefined }),
];

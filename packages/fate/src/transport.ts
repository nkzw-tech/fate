import type { TRPCClient } from '@trpc/client';
import type { AnyRouter } from '@trpc/server';
import type { FieldError } from './error-boundary.ts';
import type { MutationIdentity } from './persistence-types.ts';
import type { FateLiveConnectionEvent } from './protocol.ts';
import { SelectionArgs, AnyRecord, Pagination, type MutationShape } from './types.ts';

/**
 * Normalized representation of args passed to a transport.
 */
export type ResolvedArgsPayload = AnyRecord;

/** @internal A speculative read must not consume another operation's batch budget. */
export const IsolatedRead = Symbol('fate.isolatedRead');

/** @internal Share the earliest read time across alias projections. */
export const ReadTime = Symbol('fate.readTime');

/** @internal Transport can report server read times for live subscriptions. */
export const TracksReadTime = Symbol('fate.tracksReadTime');

/** @internal Read time to check on first live registration. */
export const LiveSince = Symbol('fate.liveSince');

/** Information a transport uses to resolve a read, including field arguments and refetch information. */
export type ReadContext = Readonly<{
  [ReadTime]?: { at?: number } | undefined;
  refetch?: string;
  /** Arguments for each selected field, keyed by its full path in select. */
  selectionArgs?: SelectionArgs;
  signal?: AbortSignal;
}>;

/** The ID a server can associate with the effects of an immediate mutation. */
export type MutationContext = Readonly<{ mutationId: string }>;

type TransportMutations = Record<string, MutationShape>;
type EmptyTransportMutations = Record<never, MutationShape>;
type Bivariant<Fn extends (...args: Array<any>) => any> = {
  bivarianceHack: Fn;
}['bivarianceHack'];
type TRPCListResult = {
  items: Array<{ cursor?: string; node?: unknown }>;
  pagination: Pagination;
};

/** @internal Fields requested by a live view before adding implicit refetch locators. */
export const LiveAliasPaths = Symbol('fate.liveAliasPaths');

/** @internal The reader orders incoming writes against pending recovery snapshots. */
export const ReconcilesLiveUpdates = Symbol('fate.reconcilesLiveUpdates');

export type LiveHandlers = Readonly<{
  fieldErrors?: boolean;
  [LiveAliasPaths]?: ReadonlySet<string>;
  [LiveSince]?: number | undefined;
  /** The transport has permanently stopped this subscription. */
  onClose?: () => void;
  onError?: (error: unknown) => void;
  /** Refresh the selected record or loaded list after a gap in live events. */
  onRecover?: (signal: AbortSignal) => Promise<void>;
  [ReconcilesLiveUpdates]?: boolean;
}>;

type LiveEventHandlers = LiveHandlers &
  Readonly<{
    onData: (
      record: unknown,
      select?: ReadonlyArray<string>,
      fieldErrors?: ReadonlyArray<FieldError>,
    ) => void;
    onDelete?: (id?: string | number, revision?: number) => void;
  }>;

type LiveConnectionEventHandlers = LiveHandlers &
  Readonly<{
    onEvent: (event: FateLiveConnectionEvent) => void;
  }>;

/**
 * Contract the fate client expects from a network transport. The transport is
 * responsible for fetching records by ID, fetching lists, and executing
 * mutations with the provided selections.
 */
export interface Transport<Mutations extends TransportMutations = EmptyTransportMutations> {
  /** Close the live stream and discard its subscriptions without individual unsubscribe requests. */
  closeLiveSubscriptions?(): void;
  /** Mutation names the transport can deliver from the persistent queue. */
  durableMutations?: ReadonlyArray<string>;
  /** Reads the selected fields for a batch of entity IDs. */
  fetchById(
    type: string,
    ids: Array<string | number>,
    select: Iterable<string>,
    selectionArgs?: SelectionArgs,
    context?: ReadContext,
  ): Promise<Array<unknown>>;
  /** Loads a connection page for a list procedure. */
  fetchList?(
    proc: string,
    select: Iterable<string>,
    args?: ResolvedArgsPayload,
    context?: ReadContext,
  ): Promise<{
    items: Array<{ cursor: string | undefined; node: unknown }>;
    pagination: Pagination;
  } | null>;
  /** Runs a root query with the requested selection. */
  fetchQuery?(
    proc: string,
    select: Iterable<string>,
    args?: ResolvedArgsPayload,
    context?: ReadContext,
  ): Promise<unknown>;
  /** List procedures that handle aliases and type conditions on the server. */
  mixedLists?: ReadonlyArray<string>;
  /** Sends a mutation and reads the selected fields of its result. */
  mutate?<K extends Extract<keyof Mutations, string>>(
    proc: K,
    input: Mutations[K]['input'],
    select: ReadonlySet<string>,
    selectionArgs?: SelectionArgs,
    context?: MutationContext,
  ): Promise<Mutations[K]['output']>;
  /**
   * Deliver through an endpoint that durably deduplicates this identity. Required
   * for persisted mutations; never falls back to ordinary mutate.
   */
  mutateDurably?<K extends Extract<keyof Mutations, string>>(
    proc: K,
    input: Mutations[K]['input'],
    select: ReadonlySet<string>,
    identity: MutationIdentity,
    selectionArgs?: SelectionArgs,
  ): Promise<Mutations[K]['output']>;
  /** Listens for changes to an individual entity. */
  subscribeById?(
    type: string,
    id: string | number,
    select: Iterable<string>,
    selectionArgs: SelectionArgs | undefined,
    handlers: LiveEventHandlers,
  ): () => void;
  /** Listens for updates to a list with the supplied arguments. */
  subscribeConnection?(
    procedure: string,
    type: string,
    args: ResolvedArgsPayload | undefined,
    select: Iterable<string>,
    selectionArgs: SelectionArgs | undefined,
    handlers: LiveConnectionEventHandlers,
  ): () => void;
  /** Accept resultName:schemaField selection paths and return records with those encoded keys. */
  supportsAliases?: boolean;
  /** Whether the transport can deliver partial data with errors for individual fields. */
  supportsFieldErrors?: boolean;
  [TracksReadTime]?: true;
}

/**
 * Mapping of entity type to tRPC procedures used for fetching entities by ID.
 */
export type TRPCByIdResolvers<AppRouter extends AnyRouter> = Record<
  string,
  (client: TRPCClient<AppRouter>) => (
    input: {
      ids: Array<string | number>;
      select: Array<string>;
      selectionArgs?: SelectionArgs;
    },
    options?: Pick<ReadContext, 'signal'>,
  ) => Promise<unknown>
>;

/**
 * Mapping of list procedure name to a tRPC resolver factory.
 */
export type TRPCListResolvers<AppRouter extends AnyRouter> = Record<
  string,
  (
    client: TRPCClient<AppRouter>,
  ) => Bivariant<(input: any, options?: Pick<ReadContext, 'signal'>) => Promise<TRPCListResult>>
>;

/**
 * Mapping of query procedure name to a tRPC resolver factory.
 */
export type TRPCQueryResolvers<AppRouter extends AnyRouter> = Record<
  string,
  (client: TRPCClient<AppRouter>) => (
    input: {
      args?: ResolvedArgsPayload;
      select: Array<string>;
      selectionArgs?: SelectionArgs;
    },
    options?: Pick<ReadContext, 'signal'>,
  ) => Promise<unknown>
>;

/**
 * Mapping of a mutation procedure name to a tRPC resolver factory.
 */
type MutationResolver<AppRouter extends AnyRouter> = (
  client: TRPCClient<AppRouter>,
) => (input: any) => Promise<any>;

export type TRPCMutationResolvers<AppRouter extends AnyRouter> = Record<
  string,
  MutationResolver<AppRouter>
>;

type MutationMapFromResolvers<R extends Record<string, MutationResolver<any>>> = {
  [K in keyof R]: R[K] extends (client: any) => (input: infer Input) => Promise<infer Output>
    ? { input: Input; output: Output }
    : never;
};

type EmptyMutationResolvers<AppRouter extends AnyRouter> = Record<
  never,
  MutationResolver<AppRouter>
>;

/**
 * Builds a `Transport` backed by a tRPC client using the configured resolvers
 * for by-id queries, lists, and mutations.
 */
export function createTRPCTransport<
  AppRouter extends AnyRouter,
  Mutations extends TRPCMutationResolvers<AppRouter> = EmptyMutationResolvers<AppRouter>,
>({
  byId,
  client,
  lists,
  mixedLists,
  mutateDurably,
  mutations,
  queries,
}: {
  byId: TRPCByIdResolvers<AppRouter>;
  client: TRPCClient<AppRouter>;
  lists?: TRPCListResolvers<AppRouter> | undefined;
  mixedLists?: ReadonlyArray<string> | undefined;
  mutateDurably?: Transport<MutationMapFromResolvers<Mutations>>['mutateDurably'];
  mutations?: Mutations | undefined;
  queries?: TRPCQueryResolvers<AppRouter> | undefined;
}): Transport<MutationMapFromResolvers<Mutations>> {
  const transport: Transport<MutationMapFromResolvers<Mutations>> = {
    async fetchById(type, ids, select, args, context) {
      const resolver = byId[type];
      if (!resolver) {
        throw new Error(`fate(trpc): No 'byId' resolver configured for entity type '${type}'.`);
      }
      return (await resolver(client)(
        {
          ids,
          select: [...select],
          selectionArgs: args,
        },
        ...(context?.signal ? [{ signal: context.signal }] : []),
      )) as Array<unknown>;
    },
    async fetchList(procedure, select, args, context) {
      if (!lists) {
        throw new Error(`fate(trpc): No list resolvers configured; cannot call "${procedure}".`);
      }
      const resolver = lists[procedure];
      if (!resolver) {
        throw new Error(`fate(trpc): Missing list resolver for procedure "${procedure}"`);
      }
      return (await resolver(client)(
        {
          args,
          select: [...select],
          selectionArgs: context?.selectionArgs,
        },
        ...(context?.signal ? [{ signal: context.signal }] : []),
      )) as {
        items: Array<{ cursor: string | undefined; node: unknown }>;
        pagination: Pagination;
      };
    },
    async fetchQuery(procedure, select, args, context) {
      if (!queries) {
        throw new Error(`fate(trpc): No query resolvers configured; cannot call "${procedure}".`);
      }

      const resolver = queries[procedure];
      if (!resolver) {
        throw new Error(`fate(trpc): Missing query resolver for procedure "${procedure}"`);
      }

      return resolver(client)(
        {
          args,
          select: [...select],
          selectionArgs: context?.selectionArgs,
        },
        ...(context?.signal ? [{ signal: context.signal }] : []),
      );
    },
    mixedLists,
    mutateDurably,
  };

  transport.mutate = async <K extends Extract<keyof Mutations, string>>(
    procedure: K,
    input: MutationMapFromResolvers<Mutations>[K]['input'],
    select: ReadonlySet<string>,
    selectionArgs?: SelectionArgs,
  ) => {
    const resolver = mutations?.[procedure];
    if (!resolver) {
      throw new Error(`fate(trpc): Missing mutation resolver for procedure '${procedure}'.`);
    }
    return await resolver(client)({
      ...(input as AnyRecord),
      select: [...select],
      selectionArgs,
    });
  };

  return transport;
}

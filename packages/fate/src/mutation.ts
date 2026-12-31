import type { TRPCError } from '@trpc/server';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import { schemaField } from './alias.ts';
import type { FateClient } from './client.js';
import { isFieldFailure } from './field-errors.ts';
import { GraphQLRequestError } from './graphql-error.ts';
import type {
  SelectedMutationResult,
  MutationCallResult,
  MutationSelectionBrand,
} from './graphql-types.ts';
import { getNodeRefId, isNodeRef } from './node-ref.ts';
import {
  isOptimisticFieldKey,
  optimisticSnapshotKey,
  readOptimisticSnapshot,
  withoutOptimisticSnapshot,
} from './optimistic-snapshot.ts';
import { waitForRestore } from './persistence-restore.ts';
import type { MutationIdentity } from './persistence-types.ts';
import { FateRequestError, isErrorStatus } from './protocol.ts';
import { isDate, isRecord, setRecordValue } from './record.ts';
import { toEntityId } from './ref.ts';
import type {
  Intersect,
  MergeSelectedResults,
  OpenName,
  SelectedResult,
  WithBoundaries,
} from './selection-result.ts';
import { getSelectionPlan, type SelectionPlan } from './selection.ts';
import type {
  AnyRecord,
  ConnectionMetadata,
  Deferred,
  Entity,
  EntityId,
  MutationDefinition,
  MutationEntity,
  MutationIdentifier,
  MutationInput,
  MutationResult,
  OptimisticUpdate,
  OptimisticUpdater,
  SelectionOf,
  TypeConfig,
  ValidateSelection,
  View,
  ViewRef,
  __FateEntityBrand,
  __FateSelectionBrand,
} from './types.ts';
import { getViewTag, MutationKind, ViewKind } from './types.ts';

type MutationDefinitionFor<T extends Entity, I, R> = [R] extends [
  SelectedMutationResult<infer Result, infer Objects>,
]
  ? MutationDefinition<T, I, Result> & { readonly [MutationSelectionBrand]: [Result, Objects] }
  : MutationDefinition<T, I, R>;

const registeredOptimisticUpdaters = new WeakMap<object, OptimisticUpdater<any, any>>();

/** @internal Read updater metadata without changing the structural mutation definition type. */
export const getRegisteredOptimisticUpdater = (definition: object) =>
  registeredOptimisticUpdaters.get(definition);

/**
 * Defines a mutation for a given entity type, preserving the input and output
 * types for transports.
 */
export function mutation<T extends Entity, I, R>(
  entity: T['__typename'],
  options?: { optimistic?: OptimisticUpdater<T, I> | undefined },
): MutationDefinitionFor<T, I, R> {
  const definition = Object.freeze({
    entity,
    [MutationKind]: true,
  }) as MutationDefinitionFor<T, I, R>;
  if (options?.optimistic) {
    registeredOptimisticUpdaters.set(definition, options.optimistic);
  }
  return definition;
}

/** Defines the input and result of a mutation that returns a value instead of an entity. */
export function valueMutation<I, R>(): MutationDefinitionFor<{ __typename: '__value__' }, I, R> {
  return mutation<{ __typename: '__value__' }, I, R>('__value__');
}

/** Call once per new optimistic record to give it a unique string ID until the server responds. */
export const temporaryId = () =>
  `optimistic:${crypto.getRandomValues(new Uint32Array(4)).join('-')}`;

/** Where (or if) to insert the resulting record into relevant lists. */
export type InsertPosition = 'after' | 'before' | 'none';

type ResolvedInsertionTarget<TName extends string> =
  | ReadonlyArray<Readonly<{ __typename: TName }> | null>
  | Readonly<{
      items: ReadonlyArray<Readonly<{ node: Readonly<{ __typename: TName }> | null }>>;
    }>;

export type InvalidationTarget = ResolvedInsertionTarget<string> | ViewRef<string>;

/** A list, connection, or deferred list reference returned by this client. */
export type InsertionTarget<TName extends string = string> =
  | ResolvedInsertionTarget<TName>
  | Deferred<ResolvedInsertionTarget<TName> | null | undefined>;

/** Insert the returned entity into one specific list, preserving its query scope. */
export type ListInsertion<TName extends string = string> = Readonly<{
  into: InsertionTarget<TName>;
  position: Exclude<InsertPosition, 'none'>;
}>;

/** Where to insert a mutation result in one or more lists. */
export type MutationInsertion<TName extends string = string> =
  | InsertPosition
  | ListInsertion<TName>
  | ReadonlyArray<ListInsertion<TName>>;

/** Remove a node from one specific list while keeping its record. */
export type ListRemoval<TName extends string = string> = Readonly<{
  from: InsertionTarget<TName>;
  node: ViewRef<TName>;
}>;

/** Which list entries to remove when a mutation succeeds. */
export type MutationRemoval<TName extends string = string> =
  | ListRemoval<TName>
  | ReadonlyArray<ListRemoval<TName>>;

/** @internal Serializable removal targets captured before executing a mutation. */
export type ResolvedRemoval = Readonly<{ list: ConnectionMetadata; node: EntityId }>;

/** @internal Serializable insertion targets captured before executing a mutation. */
export type ResolvedInsertion = Readonly<{
  list: ConnectionMetadata;
  position: Exclude<InsertPosition, 'none'>;
}>;
export type ResolvedMutationInsertion = InsertPosition | ReadonlyArray<ResolvedInsertion>;

const isResolvedMutationList = (list: unknown): list is ConnectionMetadata =>
  isRecord(list) &&
  typeof list.key === 'string' &&
  list.key.length > 0 &&
  ['owner', 'field', 'procedure', 'type'].every(
    (key) => typeof list[key] === 'string' && list[key].length > 0,
  ) &&
  (list.hash === undefined || typeof list.hash === 'string') &&
  typeof list.root === 'boolean';

/** @internal Validate serialized removal targets before journal replay. */
export function isResolvedMutationRemoval(value: unknown): value is ReadonlyArray<ResolvedRemoval> {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.node === 'string' &&
        entry.node.includes(':') &&
        isResolvedMutationList(entry.list),
    )
  );
}

/** @internal Validate serialized insertion descriptors before journal replay. */
export function isResolvedMutationInsertion(value: unknown): value is ResolvedMutationInsertion {
  if (typeof value === 'string') {
    return value === 'none' || value === 'before' || value === 'after';
  }
  if (!Array.isArray(value)) {
    return false;
  }
  const keys = new Set<string>();
  return value.every((entry) => {
    if (
      !isRecord(entry) ||
      (entry.position !== 'before' && entry.position !== 'after') ||
      !isResolvedMutationList(entry.list) ||
      keys.has(entry.list.key)
    ) {
      return false;
    }
    keys.add(entry.list.key);
    return true;
  });
}
type MutationInputKeys<T> = T extends unknown ? keyof Omit<T, 'select'> : never;

// Optional fields still describe input. Only a known empty contract may omit it.
type HasNoMutationInput<T> = 0 extends 1 & T
  ? false
  : [T] extends [never]
    ? false
    : unknown extends T
      ? false
      : [T] extends [void]
        ? true
        : [T] extends [Record<string, never>]
          ? true
          : [T] extends [object]
            ? [MutationInputKeys<T>] extends [never]
              ? true
              : false
            : false;

type MutationArguments<I extends MutationIdentifier<any, any, any>, Options> =
  HasNoMutationInput<MutationInput<I>> extends true ? [options?: Options] : [options: Options];

// Imported mutations expose the published view even when the owner returns a wider row.
type MutationFields<I> = I extends { readonly [MutationSelectionBrand]: [unknown, true] }
  ? MutationEntity<I>
  : MutationResult<I>;

type OptimisticOptions<I extends MutationIdentifier<any, any, any>> =
  | true
  | OptimisticUpdater<MutationEntity<I>, MutationInput<I>>
  | OptimisticUpdate<MutationFields<I>>;

// Defer the recursive view selection until the mutation is known.
// Keep union identifiers together so the view still covers the whole result.
type MutationView<Identifier> = [Identifier] extends [infer Mutation]
  ? View<MutationEntity<Mutation>>
  : never;

/**
 * Options accepted by a mutation invocation, including optimistic updates and
 * optional selection for the returned payload.
 */
type MutationBaseOptions<
  Identifier extends MutationIdentifier<any, any, any>,
  V = unknown,
  S = unknown,
> = {
  /** If true, deletes the record with the ID specified in the input. */
  delete?: boolean | undefined;
  insert?: MutationInsertion<MutationEntity<Identifier>['__typename']> | undefined;
  /** Mark these lists or records stale after the server confirms the mutation. */
  invalidate?: ReadonlyArray<InvalidationTarget> | undefined;
  /** Supply a patch, compute one on replay, or use the updater registered for this mutation. */
  optimistic?: OptimisticOptions<Identifier> | undefined;
  /** Skip durable delivery for this call, even when persistence is configured. */
  persist?: boolean | undefined;
  /** Remove nodes from the specified lists as part of the optimistic update. */
  remove?: MutationRemoval | undefined;
  /** Fields to select from a value mutation result. */
  select?:
    | (S & {
        [K in keyof NonNullable<MutationFields<Identifier>>]?: true | Record<string, unknown>;
      })
    | undefined;
  /** Optional view specifying which fields to select from the server. */
  view?: (V & MutationView<Identifier>) | undefined;
};

/** Mutation options. Input may be omitted only for mutations with no input fields. */
export type MutationOptions<
  Identifier extends MutationIdentifier<any, any, any>,
  V = unknown,
  S = unknown,
> = MutationBaseOptions<Identifier, V, S> &
  (HasNoMutationInput<MutationInput<Identifier>> extends true
    ? { input?: Omit<MutationInput<Identifier>, 'select'> | undefined }
    : { input: Omit<MutationInput<Identifier>, 'select'> });

/**
 * Callable mutation entry point returned on the client that resolves to either
 * a successful result or an error.
 */
type MutationResponse<Result> = Promise<
  { error: undefined; result: Result } | { error: Error; result: undefined }
> & {
  /** Resolves after local storage commits this mutation; rejects if it is not persisted. */
  readonly locallyPersisted: Promise<void>;
};

type LocalPersistence = Pick<PromiseWithResolvers<void>, 'reject' | 'resolve'>;

function createMutationResponse<Result>(
  run: (persistence: LocalPersistence) => Promise<Awaited<MutationResponse<Result>>>,
): MutationResponse<Result> {
  const persistence = Promise.withResolvers<void>();
  // Most callers only await the result. The optional milestone must not produce
  // an unhandled rejection when persistence is unavailable or admission fails.
  void persistence.promise.catch(() => {});
  const execute = async () => {
    try {
      const response = await run(persistence);
      if (response.error) {
        persistence.reject(response.error);
      }
      return response;
    } catch (error) {
      persistence.reject(error);
      throw error;
    }
  };
  return Object.assign(execute(), { locallyPersisted: persistence.promise });
}

export type MutationFunction<I extends MutationIdentifier<any, any, any>> = I extends {
  readonly [MutationSelectionBrand]: [unknown, infer Objects];
}
  ? <
      const V extends MutationBaseOptions<I>['view'] = undefined,
      const S extends MutationBaseOptions<I>['select'] = undefined,
    >(
      ...args: MutationArguments<
        I,
        Omit<MutationOptions<I>, 'view' | 'select'> & {
          select?: Objects extends true ? S & ValidateSelection<MutationEntity<I>, S> : S;
          view?: V;
        }
      >
    ) => MutationResponse<MutationCallResult<I, { select: S; view: V }, MutationResult<I>>>
  : <const V = unknown, const S = unknown>(
      ...args: MutationArguments<I, MutationOptions<I, V, S>>
    ) => MutationResponse<
      WithBoundaries<MutationResult<I>, V extends View<any, any> ? SelectionOf<V> : S>
    >;

type ActionEntity<I extends MutationIdentifier<any, any, any>> =
  MutationEntity<I>['__typename'] extends '__value__'
    ? Extract<NonNullable<MutationResult<I>>, object> & Entity
    : MutationEntity<I>;

type ActionSelection<S> = typeof __FateSelectionBrand extends keyof S ? SelectionOf<S> : S;

type ValidateActionSelection<I extends MutationIdentifier<any, any, any>, S> = S extends (
  ...args: Array<any>
) => unknown
  ? never
  : typeof __FateEntityBrand extends keyof S
    ? S extends View<ActionEntity<I>, any>
      ? unknown
      : never
    : ValidateSelection<ActionEntity<I>, S>;

type ActionOptions<
  I extends MutationIdentifier<any, any, any>,
  Bound extends boolean,
> = Bound extends true
  ? Omit<MutationOptions<I>, 'select' | 'view'> & { select?: never; view?: never }
  : MutationOptions<I>;

type ExpandedActionResult<
  I extends MutationIdentifier<any, any, any>,
  Result,
  Added,
  Bound extends boolean,
> = MergeSelectedResults<
  Bound extends true ? Result : SelectedResult<MutationResult<I>, Record<never, never>>,
  SelectedResult<MutationResult<I>, ActionSelection<Added>>
>;

/** React action state has a fixed result contract, expanded by binding selections with `.with()`. */
export type MutationAction<
  I extends MutationIdentifier<any, any, any>,
  Result = MutationCallResult<I, Record<never, never>, MutationResult<I>>,
  Bound extends boolean = false,
> = {
  (previousState: unknown, options: ActionOptions<I, Bound>): MutationResponse<Result>;
  (previousState: unknown, options: 'reset'): Promise<null>;
  (
    previousState: unknown,
    options: ActionOptions<I, Bound> | 'reset',
  ): Promise<Awaited<MutationResponse<Result>> | null>;
  with<const Added extends object>(
    selection: Added & ValidateActionSelection<I, Added>,
  ): MutationAction<I, ExpandedActionResult<I, Result, Added, Bound>, true>;
};

/** @internal Bind reusable selections without changing the underlying mutation's behavior. */
export function wrapAction<I extends MutationIdentifier<any, any, any>>(
  mutation: MutationFunction<I>,
  selections: ReadonlyArray<AnyRecord> = [],
): MutationAction<I> {
  const view = selections.length
    ? (Object.fromEntries(
        selections.map((select, index) => [
          getViewTag(`action:${index}`),
          { select, [ViewKind]: true },
        ]),
      ) as View<MutationEntity<I>>)
    : undefined;
  if (view) {
    getSelectionPlan(view, null);
  }
  return Object.assign(
    (_previousState: unknown, options: MutationOptions<I> | 'reset' = {} as MutationOptions<I>) => {
      if (options === 'reset') {
        return Promise.resolve(null);
      }
      if (view && ('view' in options || 'select' in options)) {
        return createMutationResponse(async () => {
          throw new Error('fate: An action selection bound with .with() cannot be overridden.');
        });
      }
      const invoke = mutation as (
        options: MutationOptions<I>,
      ) => MutationResponse<MutationResult<I>>;
      return invoke(view ? { ...options, view } : options);
    },
    {
      with: (selection: AnyRecord) => {
        if (!isRecord(selection)) {
          throw new Error('fate: Action .with() requires a selection with view parameters bound.');
        }
        return wrapAction(mutation, [...selections, selection]);
      },
    },
  ) as MutationAction<I>;
}

type MutationIdentifierFor<K extends string, Def extends MutationDefinition<any, any, any>> = Def &
  Readonly<{ key: K }>;

/** Maps mutation names to the definitions available on a client. */
export type FateMutations = Record<string, MutationDefinition<any, any, any>>;

type Segment<Path> = Path extends `${infer Name}.${string}` ? Name : Path;
type Tail<Path> = Path extends `${string}.${infer Rest}` ? Rest : never;

// Group sibling keys in one mapped type instead of intersecting a tree per
// mutation. A path can be both callable and a namespace, e.g. edit and edit.title.
type Branches<Values, Paths extends string, Prefix extends string = ''> = [Paths] extends [never]
  ? object
  : {
      [Path in Paths as Segment<Path>]: (Segment<Path> extends Path
        ? Values[Extract<`${Prefix}${Segment<Path>}`, keyof Values>]
        : unknown) &
        ([Tail<Path>] extends [never]
          ? unknown
          : Branches<Values, Tail<Path>, `${Prefix}${Segment<Path>}.`>);
    };

// An open key such as `notes.${string}` would absorb `notes.edit.${string}`
// when we group their tails. Only those schemas need a branch per path.
type MutationTree<Values, Paths extends string = keyof Values & string> = [
  OpenName<Paths>,
] extends [never]
  ? Branches<Values, Paths>
  : Intersect<{ [Path in Paths]: Branches<Values, Path> }[Paths]>;

export type MutationFunctionsFor<Mutations extends FateMutations> = MutationTree<{
  [K in keyof Mutations & string]: MutationFunction<MutationIdentifierFor<K, Mutations[K]>>;
}>;

export type MutationActionsFor<Mutations extends FateMutations> = MutationTree<{
  [K in keyof Mutations & string]: MutationAction<MutationIdentifierFor<K, Mutations[K]>>;
}>;

export const collectImplicitSelectedPaths = (
  value: AnyRecord,
  durable?: { command: MutationCommand; types: ReadonlyMap<string, TypeConfig> },
): Set<string> => {
  const paths = new Set<string>();

  const walk = (current: unknown, prefix: string | null, type?: TypeConfig) => {
    if (
      !current ||
      typeof current !== 'object' ||
      isFieldFailure(current) ||
      (durable && isDate(current))
    ) {
      if (prefix) {
        paths.add(prefix);
      }
      return;
    }

    if (Array.isArray(current)) {
      if (prefix && (!durable || current.every((child) => child == null))) {
        paths.add(prefix);
      }

      for (const child of current) {
        if (child != null) {
          walk(child, prefix, type);
        }
      }
      return;
    }

    const entries = Object.entries(current as AnyRecord);
    if (durable && prefix && !entries.length) {
      paths.add(prefix);
    }
    for (const [key, child] of entries) {
      if (key === optimisticSnapshotKey) {
        continue;
      }
      const next = prefix ? `${prefix}.${key}` : key;
      if (!durable) {
        paths.add(next);
        walk(child, next);
        continue;
      }
      const field = type?.fields?.[schemaField(key)];
      // JSON scalars and explicitly selected whole values replace the entire
      // field. Only partial objects need leaf paths to preserve siblings.
      if (field === 'scalar' || durable.command.plan?.paths.has(next)) {
        paths.add(next);
        continue;
      }
      const related =
        field && ('type' in field ? field.type : 'listOf' in field ? field.listOf : field.embedded);
      walk(child, next, related ? durable.types.get(related) : undefined);
    }
  };

  walk(value, null, durable?.types.get(durable.command.entity));
  return paths;
};

const maybeGetId = (getId: TypeConfig['getId'], input: AnyRecord) => {
  try {
    return getId(input);
  } catch {
    return null;
  }
};

const emptySet: ReadonlySet<string> = new Set();

type RecordUpdater = OptimisticUpdater<AnyRecord, AnyRecord>;

const cachedOptimisticRecord = (client: FateClient<any, any>, id: EntityId) => {
  const copies = new Map<AnyRecord, AnyRecord>();
  const copy = (value: unknown): unknown => {
    if (isNodeRef(value)) {
      return copy(client.store.read(getNodeRefId(value)));
    }
    if (Array.isArray(value)) {
      return Object.freeze(value.map(copy));
    }
    if (isDate(value)) {
      // oxlint-disable-next-line quality/no-known-value-widening -- The recursive copy also returns opaque scalar values from the store.
      return new Date(value.getTime());
    }
    if (!isRecord(value)) {
      return value;
    }
    const previous = copies.get(value);
    if (previous) {
      return previous;
    }
    const result: AnyRecord = {};
    copies.set(value, result);
    for (const [key, child] of Object.entries(value)) {
      if (key !== optimisticSnapshotKey && !isOptimisticFieldKey(key) && !isFieldFailure(child)) {
        Object.defineProperty(result, key, { enumerable: true, get: () => copy(child) });
      }
    }
    return Object.freeze(result);
  };
  return copy(client.store.read(id)) as Readonly<AnyRecord> | undefined;
};

/** @internal Serializable input to a live or restored mutation. */
export type MutationCommand = {
  delete?: boolean;
  entity: string;
  input: AnyRecord;
  insert: ResolvedMutationInsertion;
  invalidate?: ReadonlyArray<string>;
  invalidateRecords?: ReadonlyArray<EntityId>;
  key: string;
  optimistic?: AnyRecord;
  optimisticUpdater?: true;
  plan?: SelectionPlan;
  remove?: ReadonlyArray<ResolvedRemoval>;
};

const validateMutationCommand = (command: MutationCommand, config: TypeConfig | undefined) => {
  if (!config && (command.delete || command.optimistic || command.optimisticUpdater)) {
    throw new Error(`fate: Value mutation '${command.key}' does not support entity updates.`);
  }
  if (config && command.delete && maybeGetId(config.getId, command.input) == null) {
    throw new Error(`fate: Mutation '${command.key}' requires an 'id' to delete.`);
  }
};

/** @internal Creates the same optimistic/confirmation machinery for live and restored calls. */
const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  value !== null &&
  typeof value === 'object' &&
  'then' in value &&
  typeof value.then === 'function';

export function prepareMutation(
  client: FateClient<any, any>,
  command: MutationCommand,
  config: TypeConfig | undefined,
  options: {
    durable?: boolean;
    id?: string;
    onRemote?: (() => void) | undefined;
    updater?: RecordUpdater;
  } = {},
) {
  const { delete: deleteRecord, entity, input, insert, key, optimistic, plan, remove } = command;
  const { durable, id: mutationId } = options;
  const position = typeof insert === 'string' ? insert : 'none';
  validateMutationCommand(command, config);
  const updater = command.optimisticUpdater ? client.getOptimisticUpdater(key) : options.updater;
  if (command.optimisticUpdater && !updater) {
    throw new Error(`fate: Mutation '${key}' has no registered optimistic updater.`);
  }
  if (updater && !config) {
    throw new Error(`fate: Value mutation '${key}' does not support entity updates.`);
  }
  if (!config) {
    const release = client.retainMutationTargets(command);
    let settle: ReturnType<typeof client.store.optimisticUpdate> | undefined;
    try {
      if (remove?.length) {
        settle = client.store.optimisticUpdate(() => client.removeMutationTargets(remove), durable);
      }
    } catch (error) {
      release();
      throw error;
    }
    const finish = (commit?: () => void) => {
      try {
        if (settle) {
          settle(commit);
        } else {
          commit?.();
        }
      } finally {
        release();
      }
    };
    return {
      commit: (result: unknown) =>
        finish(() => {
          if (plan) {
            client.writeMutationPayload(key, result, plan);
          }
          client.removeMutationTargets(remove);
          client.invalidateMutationTargets(command);
        }),
      entityId: null,
      execute: (identity?: MutationIdentity) =>
        client.executeMutation(key, input, plan?.paths ?? new Set(), { identity, plan }),
      rollback: () => finish(),
    };
  }
  const id = maybeGetId(config.getId, input);
  if (updater && (id == null || deleteRecord || insert !== 'none' || remove?.length)) {
    throw new Error(
      `fate: Optimistic updater for '${key}' requires an existing entity ID and cannot insert, remove, or delete records.`,
    );
  }
  const optimisticWithId = optimistic
    ? id != null
      ? { id, ...optimistic }
      : optimistic
    : undefined;
  const optimisticId = optimisticWithId ? maybeGetId(config.getId, optimisticWithId) : null;
  const optimisticRecord = optimisticId == null ? optimistic : optimisticWithId;
  const optimisticRecordId = optimisticRecord ? (optimisticId ?? id) : null;
  const inputEntityId = id != null ? toEntityId(entity, id) : null;
  const optimisticEntityId =
    optimisticRecordId != null && optimisticRecordId !== id
      ? toEntityId(entity, optimisticRecordId)
      : inputEntityId;
  const optimisticSelection = optimisticRecord
    ? collectImplicitSelectedPaths(optimisticRecord)
    : undefined;
  const calculatePatch = () => {
    if (!updater || !inputEntityId) {
      return;
    }
    const current = cachedOptimisticRecord(client, inputEntityId);
    if (!current) {
      return;
    }
    const updated = updater(current, input);
    if (updated === undefined) {
      return;
    }
    if (!isRecord(updated)) {
      throw new Error(`fate: Optimistic updater for '${key}' must return a patch or undefined.`);
    }
    const patch: AnyRecord = {};
    for (const [field, value] of Object.entries(updated)) {
      if (field !== 'id' && field !== '__typename' && value !== undefined) {
        setRecordValue(patch, field, value);
      }
    }
    return Object.keys(patch).length ? patch : undefined;
  };
  const replayPatch = () => {
    try {
      return calculatePatch();
    } catch {
      // A replay with missing or incompatible data must leave the confirmed write intact.
      return undefined;
    }
  };
  let initialPatch = updater ? (durable ? replayPatch() : calculatePatch()) : undefined;
  const selection = new Set([
    ...(plan?.paths ?? []),
    ...(optimisticSelection ?? []),
    ...(!durable && initialPatch ? collectImplicitSelectedPaths(initialPatch) : []),
  ]);
  const local = client.prepareClientMutation(key, input, selection, plan);
  const release = client.retainMutationTargets(command);
  let settle: ReturnType<typeof client.store.optimisticUpdate>;
  let firstApply = true;
  try {
    settle = client.store.optimisticUpdate(
      (deleted) => {
        if (!deleted && updater && id != null) {
          const ignoreFailure = Boolean(durable) || !firstApply;
          const patch = firstApply ? initialPatch : replayPatch();
          initialPatch = undefined;
          firstApply = false;
          if (patch) {
            client.store.applyOptimisticPatch(
              () =>
                client.writeOptimistic(
                  entity,
                  id,
                  patch,
                  collectImplicitSelectedPaths(patch),
                  plan,
                  'none',
                  mutationId,
                ),
              ignoreFailure,
            );
          }
        }
        if (!deleted && optimisticRecord && optimisticEntityId && optimisticRecordId != null) {
          const paths = optimisticSelection ?? emptySet;
          if (optimisticId == null) {
            client.writeOptimistic(
              entity,
              optimisticRecordId,
              optimisticRecord,
              paths,
              plan,
              position,
            );
          } else {
            client.write(entity, optimisticRecord, paths, plan, position);
          }
          if (!deleteRecord && typeof insert !== 'string') {
            client.insertMutationTargets(optimisticEntityId, insert);
          }
        }
        if (deleteRecord && id != null) {
          client.deleteRecord(entity, id);
        }
        client.removeMutationTargets(remove);
      },
      durable,
      Boolean(updater),
      !local && !deleteRecord && insert === 'none' ? (optimisticEntityId ?? undefined) : undefined,
    );
  } catch (error) {
    release();
    throw error;
  }
  return {
    commit: (result: unknown) => {
      try {
        (local
          ? (apply: () => void) => client.store.transaction(apply)
          : (apply: () => void) => apply())(() =>
          settle((deleted) => {
            const receipt =
              result && typeof result === 'object' ? (result as AnyRecord) : undefined;
            let snapshot = !deleteRecord || plan ? receipt : undefined;
            const receiptRevision =
              deleteRecord && !local && receipt
                ? readOptimisticSnapshot(receipt)?.revision
                : undefined;
            const resultId =
              receipt && (snapshot || receiptRevision !== undefined)
                ? maybeGetId(config.getId, receipt)
                : null;
            const resultEntityId = resultId != null ? toEntityId(entity, resultId) : undefined;
            const deletionRevision =
              resultEntityId === undefined || resultEntityId === inputEntityId
                ? receiptRevision
                : undefined;
            if (
              deleted &&
              snapshot &&
              resultEntityId === optimisticEntityId &&
              (!client.hasVersionedDeletion(resultEntityId) || !readOptimisticSnapshot(snapshot))
            ) {
              snapshot = undefined;
            }
            if (snapshot && !local) {
              client.writeMutationResult(
                entity,
                snapshot,
                collectImplicitSelectedPaths(
                  snapshot,
                  durable ? { command, types: client.getPersistenceTypes() } : undefined,
                ),
                plan,
                position,
              );
            }
            // Client results are action payloads; only explicit staged writes change the graph.
            // A returned snapshot can predate edits made while an async resolver was waiting.
            local?.commit();
            if (
              id != null &&
              deletionRevision !== undefined &&
              !client.commitVersionedMutationDeletion(entity, id, deletionRevision)
            ) {
              return;
            }
            if (snapshot && resultEntityId !== undefined) {
              if (!deleteRecord && !local && !client.canReferenceEntity(resultEntityId, snapshot)) {
                return;
              }
              if (!deleteRecord && typeof insert !== 'string') {
                client.insertMutationTargets(resultEntityId, insert);
              }
              // A mutation can return a copy of its input. Only replace an optimistic record.
              if (
                optimisticRecordId != null &&
                optimisticEntityId &&
                optimisticEntityId !== resultEntityId
              ) {
                client.resolveOptimisticEntity(optimisticEntityId, resultEntityId);
                client.deleteRecord(entity, optimisticRecordId);
              }
            }
            if (deleteRecord && id != null && deletionRevision === undefined) {
              client.deleteRecord(entity, id);
            }
            client.removeMutationTargets(remove);
            client.invalidateMutationTargets(command);
          }),
        );
      } finally {
        if (!client.store.isPreviewing) {
          release();
        }
      }
    },
    entityId: optimisticEntityId,
    execute: (identity?: MutationIdentity) =>
      local
        ? local.execute(options.onRemote)
        : client.executeMutation(key, input, selection, { identity, mutationId, plan }),
    rollback: () => {
      try {
        local?.rollback();
        settle();
      } finally {
        release();
      }
    },
  };
}

/** Binds a mutation's optimistic updates, cache writes, and error handling. */
export function wrapMutation<
  I extends MutationIdentifier<any, any, any>,
  M extends Record<string, MutationDefinition<any, any, any>>,
>(client: FateClient<any, M>, identifier: I): MutationFunction<I> {
  const config =
    identifier.entity === '__value__' ? undefined : client.getTypeConfig(identifier.entity);

  return ((
    {
      delete: deleteRecord,
      input = {} as Omit<MutationInput<I>, 'select'>,
      insert = 'none',
      invalidate,
      optimistic,
      persist,
      remove,
      select,
      view,
    }: MutationOptions<I> = {} as MutationOptions<I>,
  ) =>
    createMutationResponse<MutationResult<I>>(async (persistence) => {
      const updater = typeof optimistic === 'function' ? (optimistic as RecordUpdater) : undefined;
      const entityResult = identifier.entity !== '__value__';
      const command: MutationCommand = {
        delete: deleteRecord,
        entity: identifier.entity,
        input,
        insert: client.resolveMutationInsertion(identifier.entity, insert),
        ...(invalidate && client.resolveMutationInvalidation(invalidate)),
        key: identifier.key,
        optimistic:
          updater || optimistic === true ? undefined : (optimistic as AnyRecord | undefined),
        ...(optimistic === true && { optimisticUpdater: true }),
        plan: view
          ? getSelectionPlan(view, null)
          : select
            ? getSelectionPlan(select as View<any, any>, null)
            : undefined,
        ...(remove && { remove: client.resolveMutationRemoval(remove) }),
      };
      validateMutationCommand(command, config);
      if (command.optimisticUpdater && !client.getOptimisticUpdater(command.key)) {
        throw new Error(`fate: Mutation '${command.key}' has no registered optimistic updater.`);
      }
      // Durable admission can await restoration and disk writes before preparation
      // acquires its own pins. Keep the caller's targets alive throughout that gap.
      const release = client.persistence ? client.retainMutationTargets(command) : undefined;
      try {
        const local = client.isClientMutation(identifier.key);
        if (command.plan?.boundaries) {
          if (local) {
            throw new Error('fate: Client mutations do not support errorBoundary.');
          }
          client.assertBoundaries(command.plan);
        }
        const output = (result: MutationResult<I>) =>
          local
            ? result
            : client.projectMutationResult(
                entityResult && client.hasOptimisticSnapshots
                  ? withoutOptimisticSnapshot(result)
                  : result,
                command.plan,
              );
        if (
          !local &&
          (persist ??
            (client.persistence !== undefined && client.supportsDurableMutations(identifier.key)))
        ) {
          if (updater) {
            throw new Error(
              'fate: Inline optimistic updaters require persist: false or a registered mutation updater.',
            );
          }
          if (command.optimisticUpdater && !command.plan) {
            throw new Error('fate: A persistent optimistic updater requires a view or select.');
          }
          try {
            const result = (await client.withPersistenceLifecycle(() =>
              client.persistMutation(command, persistence.resolve),
            )) as MutationResult<I>;
            return {
              error: undefined,
              result: output(result),
            };
          } catch (error) {
            return handleMutationError(identifier.key, error);
          }
        }

        if (!local || !client.persistence || persist === false) {
          persistence.reject(new Error('fate: This mutation is not persisted locally.'));
        }
        if (client.persistence) {
          await client.withPersistenceLifecycle(() => waitForRestore(client.persistence!));
        }
        const run = async (
          commit: (apply: () => void) => void | Promise<void>,
          onRemote?: () => void,
        ) => {
          client.assertPersistenceActive();
          // Preparation failures reject directly, as they did before persistence.
          const operation = prepareMutation(client, command, config, {
            id:
              !local && (updater || command.optimisticUpdater)
                ? globalThis.crypto?.randomUUID?.()
                : undefined,
            onRemote,
            updater,
          });
          const performMutation = async () => {
            let result: MutationResult<I>;
            try {
              const execution = operation.execute();
              result = (isThenable(execution) ? await execution : execution) as MutationResult<I>;
              client.assertPersistenceActive();
              const saved = commit(() => operation.commit(result));
              if (saved) {
                await saved;
              }
            } catch (error) {
              operation.rollback();
              return handleMutationError(identifier.key, error);
            }
            return { error: undefined, result: output(result) };
          };
          const mutationPromise = client.trackPendingRequest(performMutation);

          if (operation.entityId) {
            client.registerPendingOptimisticMutation(operation.entityId, mutationPromise);
          }

          return await mutationPromise;
        };
        return await (client.persistence && persist !== false && local
          ? client.persistClientMutation(run, persistence)
          : run((apply) => apply()));
      } finally {
        release?.();
      }
    })) as MutationFunction<I>;
}

const handleMutationError = (key: string, error: unknown) => {
  if (error instanceof Error) {
    const statusCode = getErrorStatusCode(error);
    const errorCategory = statusCode
      ? categorizeHTTPErrorStatus(statusCode)
      : error instanceof GraphQLRequestError && error.kind === 'execution' && error.errors.length
        ? 'callSite'
        : 'boundary';
    if (errorCategory === 'boundary') {
      throw error;
    }
    return { error, result: undefined };
  }
  throw new Error(`fate: Mutation '${key}' failed.`, { cause: error });
};

export type ErrorHandlingScope = 'callSite' | 'boundary';

const graphQLErrorStatuses = new Map<string, number>([
  ['BAD_REQUEST', 400],
  ['BAD_USER_INPUT', 400],
  ['GRAPHQL_PARSE_FAILED', 400],
  ['GRAPHQL_VALIDATION_FAILED', 400],
  ['VALIDATION_ERROR', 400],
  ['UNAUTHENTICATED', 401],
  ['UNAUTHORIZED', 401],
  ['FORBIDDEN', 403],
  ['NOT_FOUND', 404],
  ['TIMEOUT', 408],
  ['CONFLICT', 409],
  ['MUTATION_EXPIRED', 410],
  ['PRECONDITION_FAILED', 412],
  ['UNPROCESSABLE_CONTENT', 422],
  ['TOO_MANY_REQUESTS', 429],
  ['INTERNAL_ERROR', 500],
  ['INTERNAL_SERVER_ERROR', 500],
  ['NOT_IMPLEMENTED', 501],
  ['BAD_GATEWAY', 502],
  ['SERVICE_UNAVAILABLE', 503],
  ['GATEWAY_TIMEOUT', 504],
]);

export const getErrorStatusCode = (error: Error): number | undefined => {
  if (error instanceof FateRequestError) {
    return error.status;
  }

  if (error instanceof GraphQLRequestError) {
    if (error.kind === 'protocol') {
      return undefined;
    }
    let statusCode = isErrorStatus(error.status) ? error.status : undefined;
    if (statusCode && categorizeHTTPErrorStatus(statusCode) === 'boundary') {
      return statusCode;
    }
    for (const { extensions } of error.errors) {
      const httpStatus = isRecord(extensions?.http) ? extensions.http.status : undefined;
      const codeStatus =
        typeof extensions?.code === 'string'
          ? graphQLErrorStatuses.get(extensions.code)
          : undefined;
      for (const status of [httpStatus, codeStatus]) {
        if (isErrorStatus(status)) {
          if (categorizeHTTPErrorStatus(status) === 'boundary') {
            return status;
          }
          statusCode ??= status;
        }
      }
    }
    return statusCode;
  }

  const { data } = error as { data?: unknown };
  if (!data || typeof data !== 'object') {
    return undefined;
  }

  return getHTTPStatusCodeFromError(data as TRPCError);
};

const categorizeHTTPErrorStatus = (statusCode: number): ErrorHandlingScope => {
  switch (statusCode) {
    case 400: // BAD_REQUEST
    case 402: // PAYMENT_REQUIRED
    case 404: // NOT_FOUND (resource-level)
    case 408: // TIMEOUT
    case 409: // CONFLICT
    case 412: // PRECONDITION_FAILED
    case 413: // PAYLOAD_TOO_LARGE
    case 415: // UNSUPPORTED_MEDIA_TYPE
    case 422: // UNPROCESSABLE_CONTENT
    case 429: // TOO_MANY_REQUESTS
    case 499: // CLIENT_CLOSED_REQUEST
      return 'callSite';

    case 401: // UNAUTHORIZED
    case 403: // FORBIDDEN
    case 405: // METHOD_NOT_SUPPORTED
    case 428: // PRECONDITION_REQUIRED
    case 500: // INTERNAL_SERVER_ERROR
    case 501: // NOT_IMPLEMENTED
    case 502: // BAD_GATEWAY
    case 503: // SERVICE_UNAVAILABLE
    case 504: // GATEWAY_TIMEOUT
    default:
      return 'boundary';
  }
};

import type { TRPCClientError } from '@trpc/client';
import type { AnyRouter } from '@trpc/server';
import { UnsupportedSelectionError } from './alias-transport.ts';
import { ClientPersistence } from './client-persistence.ts';
import {
  resolveClientStateOptions,
  type ClientStatePersistenceOptions,
} from './client-state-migration.ts';
import type { FateClient } from './client.ts';
import { getPartial } from './field-errors.ts';
import { GraphQLRequestError, getGraphQLMutationExtensions } from './graphql-error.ts';
import {
  decodeClientHydrationState,
  decodeHydrationValue,
  encodeHydrationValue,
  HydrationEncodingError,
} from './hydration.ts';
import {
  createMutationId,
  defaultMutationMaxAge,
  readMutationLifetime,
  validateMutationMaxAge,
} from './mutation-identity.ts';
import {
  getErrorStatusCode,
  isResolvedMutationInsertion,
  isResolvedMutationRemoval,
  prepareMutation,
  type MutationCommand,
} from './mutation.ts';
import { PersistenceAccount } from './persistence-account.ts';
import { PersistenceCache, PersistenceScopeError } from './persistence-cache.ts';
import { deserializePlan, serializePlan } from './persistence-codec.ts';
import {
  PersistenceJournal,
  type ConfirmedJournalEntry,
  type FailedJournalEntry,
  type JournalData as Data,
  type JournalEntry,
  type PendingJournalEntry,
} from './persistence-journal.ts';
import type {
  ClientMutationRun,
  Persistence,
  PersistenceRuntime,
  PersistenceSnapshot,
} from './persistence-types.ts';
import { persistencePageSize, yieldPersistenceTask } from './persistence-utils.ts';
import {
  errorCodeFromStatus,
  FateHTTPError,
  FateMutationError,
  FateRequestError,
} from './protocol.ts';
import { isRecord } from './record.ts';
import type { RequestDescriptor } from './request-descriptor.ts';
import type { StoreChange } from './store.ts';
import type { AnyRecord, EntityId, ServerTypeName } from './types.ts';

export type {
  PersistedMutationStatus,
  Persistence,
  PersistenceSession,
  PersistenceSnapshot,
  RequestPersistenceOptions,
} from './persistence-types.ts';
export type {
  ClientStateMigration,
  ClientStateMigrationState,
  ClientStatePersistenceOptions,
} from './client-state-migration.ts';
type Encoded = ReturnType<typeof encodeHydrationValue>;
type PreparedOperation = Omit<ReturnType<typeof prepareMutation>, 'commit' | 'rollback'> & {
  commit(result: unknown, persist?: boolean): void;
  getCacheUpdates(): Encoded | undefined;
  localResult?: Encoded;
  rollback(persist?: boolean): void;
  trackPendingReads(): void;
};

const isPendingMutation = (entry: JournalEntry): entry is PendingJournalEntry =>
  entry.status === 'queued' || entry.status === 'sending';

function assertDiscardable(entry: JournalEntry) {
  if (entry.attempts > 0 && isPendingMutation(entry)) {
    throw new Error(
      'fate: An attempted mutation may have committed remotely and cannot be discarded until its outcome is known.',
    );
  }
}

const replaceMutation = (
  data: Data,
  id: string,
  replace: (entry: JournalEntry) => JournalEntry,
) => {
  const index = data.mutations.findIndex((entry) => entry.id === id);
  if (index >= 0) {
    data.mutations[index] = replace(data.mutations[index]);
  }
};

// The adapter may use a different copy of @trpc/client with its own error constructor.
const isTRPCClientError = (error: unknown): error is TRPCClientError<AnyRouter> =>
  error instanceof Error && error.name === 'TRPCClientError' && 'shape' in error && 'data' in error;

// A generic 500 or 404 says nothing about this particular mutation.
const mutationError = (error: unknown, status: number) => {
  if (error instanceof GraphQLRequestError) {
    return getGraphQLMutationExtensions(error, status);
  }
  if (isTRPCClientError(error) && error.data?.path) {
    return error.data;
  }
  if (error instanceof FateMutationError) {
    return {
      code: error.code,
      fateReceiptMissing: isRecord(error.issues) && error.issues.fateReceiptMissing,
    };
  }
};

const isMutationResponse = (error: unknown, status: number) => {
  if (error instanceof GraphQLRequestError) {
    return status === 403
      ? getGraphQLMutationExtensions(error, status)?.code === 'FORBIDDEN'
      : error.errors.length > 0;
  }
  if (isTRPCClientError(error)) {
    return !!error.data;
  }
  // Custom adapters can also throw FateRequestError for a rejected mutation.
  return status === 403 ? error instanceof FateMutationError : !(error instanceof FateHTTPError);
};

const getDeliveryStatus = (error: unknown) => {
  if (isTRPCClientError(error) && !error.data) {
    const response = error.meta?.response;
    return isRecord(response) && typeof response.status === 'number' ? response.status : undefined;
  }
  return error instanceof Error ? getErrorStatusCode(error) : undefined;
};

// A missing route says nothing about a receipt. Only an explicit marker
// proves that a queued mutation has no stored result.
const receiptFailure = (error: unknown, status: number | undefined) => {
  if (
    (status !== 404 && status !== 410) ||
    !isMutationResponse(error, status) ||
    (error instanceof FateRequestError && error.code !== errorCodeFromStatus(status))
  ) {
    return 'unavailable';
  }
  if (status === 410) {
    return 'expired';
  }
  const detail = mutationError(error, status);
  return detail?.code === 'NOT_FOUND' && detail.fateReceiptMissing === true
    ? 'missing'
    : 'unmarked';
};

const isTerminalDeliveryError = (error: unknown, status?: number) =>
  // Retrying the same malformed or oversized request body won't help.
  status === 400 ||
  status === 413 ||
  (status !== undefined &&
    status >= 400 &&
    status < 500 &&
    ![401, 408, 429].includes(status) &&
    isMutationResponse(error, status));

const mutationDiscardedError = () => new Error('fate: Mutation was discarded.');

/**
 * Backend-neutral durable storage. Batches apply atomically and resolve only after
 * commit. Exclusive sections must coordinate ALL instances using this key
 * (including other tabs/processes). Use distinct lock names independently.
 */
export type PersistenceStorageEntry = Readonly<{ key: string; value: unknown }>;
/** A key and its replacement value in a batch of storage writes. */
export type PersistenceStorageWrite = readonly [key: string, value: unknown];

/** Storage contract for loading, updating and removing persisted client data. */
export interface PersistenceStorage {
  /** Atomically remove exact keys and all rows under the prefixes. Notify the exact keys. */
  deleteRanges?(ranges: {
    keys: ReadonlyArray<string>;
    prefixes: ReadonlyArray<string>;
  }): Promise<void>;
  /** Runs a storage operation under an exclusive lock for this key. */
  exclusive<T>(key: string, run: () => Promise<T>): Promise<T>;
  /** Reads the value saved under a storage key. */
  read(key: string): Promise<unknown>;
  /** Read a bounded batch in input order, including undefined for absent keys. */
  readMany?(keys: ReadonlyArray<string>): Promise<Array<unknown>>;
  /** Ordered, bounded scan. Return keys strictly after `after`, under `prefix`. */
  scan(prefix: string, after?: string, limit?: number): Promise<Array<PersistenceStorageEntry>>;
  /** Listens for changes to a storage key and returns an unsubscribe function. */
  subscribe?(key: string, listener: () => void): () => void;
  /** Atomically apply a batch. Undefined deletes the key. */
  writeBatch(entries: ReadonlyArray<PersistenceStorageWrite>): Promise<void>;
}

/** Configures storage, synchronization and delivery of persisted mutations. */
export type PersistenceOptions = Readonly<{
  /** Start storage subscriptions and mutation delivery when the client is created. Defaults to true. */
  autoConnect?: boolean | undefined;
  /** Durable client state configuration, independent of cache schema and expiry. */
  clientState?: ClientStatePersistenceOptions | undefined;
  /** Choose which normalized server record types to cache. All types are saved by default. */
  filter?: ((type: ServerTypeName) => boolean) | undefined;
  key: string;
  /** Maximum disk retention since a successful fetch, in milliseconds. Defaults to one day. */
  maxAge?: number | undefined;
  /** Encoded storage budget, including the mutation journal. Defaults to 25 MiB. */
  maxBytes?: number | undefined;
  /** Validity of newly queued mutations. Defaults to 30 days. Retries keep the original expiry. */
  mutationMaxAge?: number | undefined;
  /** Optional time to retry a mutation-specific server failure, in milliseconds. */
  mutationServerErrorMaxAge?: number | undefined;
  /** Override connectivity for native runtimes or controlled offline testing. */
  online?: (() => boolean) | undefined;
  retryDelay?: number | undefined;
  storage: PersistenceStorage;
}>;

const encodeCommand = (command: MutationCommand) =>
  encodeHydrationValue(
    {
      ...command,
      plan: command.plan ? serializePlan(command.plan) : undefined,
    },
    'persistence',
  );

const decodeCommand = (value: Encoded): MutationCommand => {
  const command = decodeHydrationValue(value, 'persistence') as Omit<MutationCommand, 'plan'> & {
    plan?: ReturnType<typeof serializePlan>;
  };
  if (
    !command ||
    typeof command.key !== 'string' ||
    typeof command.entity !== 'string' ||
    (command.optimisticUpdater !== undefined && command.optimisticUpdater !== true) ||
    !isResolvedMutationInsertion(command.insert) ||
    (command.remove !== undefined && !isResolvedMutationRemoval(command.remove)) ||
    (command.invalidate !== undefined &&
      (!Array.isArray(command.invalidate) ||
        !command.invalidate.every((key) => typeof key === 'string'))) ||
    (command.invalidateRecords !== undefined &&
      (!Array.isArray(command.invalidateRecords) ||
        !command.invalidateRecords.every((id) => typeof id === 'string')))
  ) {
    throw new Error('fate: Invalid persisted mutation.');
  }
  return { ...command, plan: command.plan ? deserializePlan(command.plan) : undefined };
};

/**
 * Enables cache persistence and durable delivery through the existing mutation API.
 * Import this entry point only in applications using persistence. Storage keys must
 * isolate authenticated accounts/workspaces and match the server's identity scope.
 */
export function createPersistence({
  autoConnect = true,
  clientState,
  filter,
  key,
  maxAge = 86_400_000,
  maxBytes = 25 * 1024 * 1024,
  mutationMaxAge = defaultMutationMaxAge,
  mutationServerErrorMaxAge,
  online = () => typeof navigator === 'undefined' || navigator.onLine !== false,
  retryDelay = 1000,
  storage,
}: PersistenceOptions): Persistence {
  if (!key || key.length > 1024) {
    throw new Error('fate: Persistence requires an account-scoped key of 1–1024 characters.');
  }
  if (!Number.isFinite(retryDelay) || retryDelay <= 0) {
    throw new Error('fate: retryDelay must be a positive finite number.');
  }
  if (
    !Number.isSafeInteger(maxAge) ||
    maxAge < 0 ||
    maxAge > Number.MAX_SAFE_INTEGER - Date.now()
  ) {
    throw new Error('fate: Persistence maxAge must be a non-negative finite duration.');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('fate: Persistence maxBytes must be a positive safe integer.');
  }
  validateMutationMaxAge(mutationMaxAge);
  if (mutationServerErrorMaxAge !== undefined) {
    validateMutationMaxAge(mutationServerErrorMaxAge);
  }
  const clientStateOptions = resolveClientStateOptions(clientState, maxBytes);
  return {
    attach: (client) =>
      new Session(
        client,
        storage,
        key,
        online,
        retryDelay,
        maxAge,
        maxBytes,
        clientStateOptions,
        mutationMaxAge,
        mutationServerErrorMaxAge,
        autoConnect,
        filter,
      ),
  };
}

class Session implements PersistenceRuntime {
  private connection: 'initial' | 'connected' | 'disconnected';
  private restoration?: Promise<void>;
  private readonly pendingRestores = new Map<string, Promise<void>>();
  private snapshot: PersistenceSnapshot = { mutations: [], status: 'restoring' };
  private listeners = new Set<() => void>();
  private commands = new Map<
    string,
    { command: MutationCommand; input: unknown; value: Encoded }
  >();
  private operations = new Map<string, PreparedOperation>();
  private mutationAdmission: Promise<unknown> = Promise.resolve();
  private cacheChangeRevision = 0;
  private baseCheckpointRevision = 0;
  private checkpointedCacheUpdates = new Set<string>();
  private needsCacheRecovery = false;
  private needsCheckpoint = false;
  private waiters = new Map<
    string,
    { reject(error: Error): void; resolve(value: unknown): void }
  >();
  private readonly mutationError?: Error;
  private blocked?: { error: Error; id: string };
  private disposed = false;
  private draining = false;
  private drainRequested = false;
  private timer?: ReturnType<typeof setTimeout>;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private flushRequested = false;
  private flushing?: Promise<void>;
  private unsubscribe?: () => void;
  private unsubscribeClientState?: () => void;
  private refreshRequested = false;
  private refreshing?: Promise<void>;
  private readonly account: PersistenceAccount;
  private readonly cache: PersistenceCache;
  private readonly clientState: ClientPersistence;
  private readonly journal: PersistenceJournal;
  private readonly onOnline = () => this.retry();

  constructor(
    private readonly client: FateClient<any, any, any>,
    private readonly storage: PersistenceStorage,
    private readonly key: string,
    private readonly online: () => boolean,
    private readonly retryDelay: number,
    maxAge: number,
    maxBytes: number,
    clientStateOptions: ReturnType<typeof resolveClientStateOptions>,
    private readonly mutationMaxAge: number,
    private readonly mutationServerErrorMaxAge: number | undefined,
    autoConnect: boolean,
    filter: PersistenceOptions['filter'],
  ) {
    this.connection = autoConnect ? 'connected' : 'initial';
    this.journal = new PersistenceJournal(storage, key, (entry) => {
      decodeCommand(entry.command);
    });
    this.account = new PersistenceAccount(
      storage,
      key,
      () => this.assertActive(),
      () => this.retire(true),
    );
    this.cache = new PersistenceCache(client, storage, this.account, maxAge, maxBytes, filter);
    this.clientState = new ClientPersistence(
      client,
      storage,
      this.account,
      clientStateOptions,
      this.cache,
    );
    try {
      client.validatePersistence();
    } catch (error) {
      this.mutationError = error instanceof Error ? error : new Error(String(error));
    }
    if (this.connected) {
      void this.ready;
    }
  }

  private get connected() {
    return this.connection === 'connected';
  }

  get ready(): Promise<void> {
    if (!this.restoration) {
      this.restoration = this.restore();
      void this.restoration.catch((error: unknown) => {
        if (!this.disposed) {
          this.disconnect();
          this.cache.reset();
          this.snapshot = { ...this.snapshot, status: 'error' };
          this.report(error);
        }
      });
    }
    return this.restoration;
  }

  setConnected(connected: boolean) {
    if (this.disposed || this.connection === (connected ? 'connected' : 'disconnected')) {
      return;
    }
    if (!connected) {
      this.disconnect();
      return;
    }
    this.connection = 'connected';
    for (const operation of this.operations.values()) {
      operation.trackPendingReads();
    }
    if (!this.restoration) {
      void this.ready;
    } else {
      // Subscribe before catching up on commits made while disconnected.
      void this.ready
        .then(async () => {
          if (!this.connected) {
            return;
          }
          this.watchJournal();
          await this.restoreClientState();
          await this.refresh();
          if (this.flushRequested) {
            this.scheduleSave();
          }
        })
        .catch((error: unknown) => this.report(error));
    }
  }

  private disconnect(erased = false) {
    this.connection = 'disconnected';
    this.flushRequested ||= this.saveTimer !== undefined;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.unsubscribeClientState?.();
    this.unsubscribeClientState = undefined;
    globalThis.removeEventListener?.('online', this.onOnline);
    for (const operation of this.operations.values()) {
      operation.rollback();
    }
    this.operations.clear();
    for (const waiter of this.waiters.values()) {
      waiter.reject(
        erased
          ? new Error('fate: Saved data for this account was erased.')
          : new Error(
              `fate: Persistence ${this.disposed ? 'was disposed' : 'disconnected'}; pending mutations remain stored.`,
            ),
      );
    }
    this.waiters.clear();
  }

  private assertConnected() {
    this.assertActive();
    if (!this.connected) {
      throw new Error('fate: Persistence is disconnected.');
    }
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private command(entry: Data['mutations'][number]) {
    let cached = this.commands.get(entry.id);
    if (cached?.value !== entry.command) {
      cached = {
        command: decodeCommand(entry.command),
        // Snapshot consumers must not be able to change the queued invocation.
        input: (decodeHydrationValue(entry.command, 'persistence') as { input: unknown }).input,
        value: entry.command,
      };
      this.commands.set(entry.id, cached);
    }
    return cached!.command;
  }

  private publish(data?: Data) {
    if (data) {
      const previousError = this.blocked?.error ?? this.mutationError;
      if (this.blocked && data.mutations.find(isPendingMutation)?.id !== this.blocked.id) {
        this.blocked = undefined;
      }
      const deliveryError =
        this.blocked?.error ??
        (this.mutationError && data.mutations.some(isPendingMutation)
          ? this.mutationError
          : undefined);
      this.snapshot = {
        ...this.snapshot,
        error:
          deliveryError ??
          (this.snapshot.error === previousError ? undefined : this.snapshot.error),
        mutations: data.mutations
          .filter((entry) => entry.status !== 'confirmed')
          .map((entry) => ({
            error: entry.error?.message,
            expiresAt: readMutationLifetime(entry.id)?.expiresAt,
            ...(entry.status === 'failed' &&
              entry.error.status === 410 &&
              (entry.error.code === undefined || entry.error.code === 'MUTATION_EXPIRED') && {
                failureReason: 'expired' as const,
              }),
            ...(entry.status === 'failed' &&
              entry.failureReason && { failureReason: entry.failureReason }),
            id: entry.id,
            input: this.commands.get(entry.id)!.input,
            name: this.command(entry).key,
            status: entry.status as 'queued' | 'sending' | 'failed',
          })),
      };
    }
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* Observers cannot interrupt durable delivery. */
      }
    }
  }

  private report(error: unknown) {
    if (this.disposed) {
      return;
    }
    this.snapshot = {
      ...this.snapshot,
      error: error instanceof Error ? error : new Error(String(error)),
      status: this.snapshot.status === 'restoring' ? 'error' : this.snapshot.status,
    };
    this.publish();
  }

  private clearError() {
    if (
      this.snapshot.error &&
      this.snapshot.error !== (this.blocked?.error ?? this.mutationError)
    ) {
      this.snapshot = { ...this.snapshot, error: this.blocked?.error };
      this.publish();
    }
  }

  private assertActive() {
    if (this.disposed) {
      throw new Error('fate: Persistence was disposed.');
    }
  }

  private loadJournal = (initialize = false) =>
    this.account.exclusive(async () => {
      const data = await this.journal.load();
      if (initialize && this.cache.excluded && data.mutations.length) {
        // Keep offline commands across policy changes, dropping excluded rollback data.
        for (const entry of data.mutations) {
          if (isPendingMutation(entry) && entry.base) {
            entry.base = this.cache.filterBase(entry.base);
          }
        }
        await this.journal.save(data);
      }
      return data;
    });

  private updateJournal = <T>(apply: (data: Data) => T | Promise<T>, admit = false): Promise<T> =>
    this.account.exclusive(async () => {
      await this.cache.assertCurrent();
      const data = await this.journal.load();
      const result = await apply(data);
      const plan = await this.journal.prepare(data);
      const { bytes } = plan;
      if (admit && !this.cache.fitsWithoutEviction(bytes)) {
        throw new Error(
          'fate: Persistence size limit exceeded; unconfirmed mutations have been preserved.',
        );
      }
      try {
        await this.cache.prune(bytes);
      } catch (error) {
        if (admit) {
          throw error;
        }
        this.report(error);
      }
      if (admit && !(await this.cache.fits(bytes))) {
        throw new Error(
          'fate: Persistence size limit exceeded; unconfirmed mutations have been preserved.',
        );
      }
      this.assertActive();
      await this.journal.commit(plan);
      return result;
    });

  private async restore() {
    await this.cache.initialize();
    const data = await this.loadJournal(true);
    if (this.disposed) {
      return;
    }
    await this.restoreClientState();
    for (const entry of data.mutations) {
      if (isPendingMutation(entry)) {
        if (entry.base && this.client.isPersistenceScopeCompatible(entry.base.scope)) {
          this.cache.restoreBase(decodeClientHydrationState(entry.base.data, 'persistence', true));
        }
      }
    }
    this.snapshot = { mutations: [], status: 'ready' };
    await this.reconcile(data);
    if (this.needsCacheRecovery) {
      // Reapply the small confirmed-write journal before serving saved reads.
      // A failed cache repair remains retryable and must not expose stale data.
      try {
        await this.flushCache();
      } catch (error) {
        this.report(error);
      }
    }
    if (this.connected) {
      this.watchJournal();
      this.retry();
    }
  }

  private async restoreClientState() {
    if (this.client.hasClientState()) {
      // Subscribe before reading so a commit during restoration cannot be missed.
      if (this.connected) {
        this.unsubscribeClientState ??= this.clientState.subscribe(() => {
          if (this.connected) {
            void this.clientState.restore().catch((error: unknown) => this.report(error));
          }
        });
      }
      await this.clientState.restore();
    }
  }

  private watchJournal() {
    this.unsubscribe ??= this.storage.subscribe?.(this.key, () => {
      if (this.connected) {
        void this.refresh().catch((error: unknown) => this.report(error));
      }
    });
    globalThis.addEventListener?.('online', this.onOnline);
  }

  private async reconcile(data: Data) {
    if (this.disposed) {
      return;
    }
    let processed = 0;
    for (const entry of data.mutations) {
      if (++processed % persistencePageSize === 0) {
        await yieldPersistenceTask();
      }
      if (this.disposed) {
        return;
      }
      this.command(entry);
      if (entry.status === 'confirmed' || entry.status === 'failed') {
        const operation = this.operations.get(entry.id);
        if (entry.status === 'confirmed') {
          this.needsCheckpoint = true;
          if (entry.cacheUpdates && this.client.isPersistenceScopeCompatible(entry.scope)) {
            this.needsCacheRecovery = true;
          }
          const encoded = entry.result ?? operation?.localResult;
          if (!encoded) {
            // Other tabs recover the result from the server receipt during delivery.
            continue;
          }
          const result =
            operation || this.waiters.has(entry.id)
              ? decodeHydrationValue(encoded, 'persistence', false, () =>
                  this.client.noteFieldFailure(),
                )
              : undefined;
          operation?.commit(result);
          this.waiters.get(entry.id)?.resolve(result);
        } else {
          operation?.rollback();
          const { code, message, status = 400 } = entry.error;
          const fallback =
            status === 403 || status === 410 || entry.failureReason
              ? errorCodeFromStatus(status)
              : 'BAD_REQUEST';
          this.waiters
            .get(entry.id)
            ?.reject(new FateRequestError(code ?? fallback, message, { status }));
        }
        this.operations.delete(entry.id);
        this.waiters.delete(entry.id);
      } else if (
        this.connection !== 'disconnected' &&
        !this.operations.has(entry.id) &&
        this.client.isPersistenceScopeCompatible(entry.scope)
      ) {
        if (entry.base) {
          this.cache.restoreBase(decodeClientHydrationState(entry.base.data, 'persistence', true));
        }
        const command = this.command(entry);
        if (
          (this.mutationError || this.client.supportsDurableMutations(command.key)) &&
          this.client.hasMutation(command.key, command.entity) &&
          (!command.optimisticUpdater || this.client.getOptimisticUpdater(command.key))
        ) {
          this.operations.set(entry.id, this.prepareOperation(command, entry.id));
        }
      }
    }
    const retained = new Set(data.mutations.map(({ id }) => id));
    for (const id of this.commands.keys()) {
      if (!retained.has(id)) {
        this.commands.delete(id);
      }
    }
    this.publish(data);
  }

  private prepareOperation(command: MutationCommand, id: string) {
    const operation = prepareMutation(
      this.client,
      command,
      command.entity === '__value__' ? undefined : this.client.getTypeConfig(command.entity),
      { durable: true, id },
    );
    const { promise, resolve } = Promise.withResolvers<void>();
    let cacheUpdates: Encoded | undefined;
    let commitError: unknown;
    let commitFailed = false;
    const trackPendingReads = () => {
      if (operation.entityId) {
        this.client.registerPendingOptimisticMutation(operation.entityId, promise, 'durable');
      }
    };
    // A read for missing fields can suspend the provider before its first commit.
    // Start waiting for confirmation only once the provider can deliver the mutation.
    if (this.connected) {
      trackPendingReads();
    }
    return {
      ...operation,
      commit: (result: unknown, persist = true) => {
        if (commitFailed) {
          throw commitError;
        }
        try {
          if (persist) {
            cacheUpdates ??= this.cache.captureChanges(() => operation.commit(result));
          } else {
            this.cache.withoutChanges(() => operation.commit(result));
          }
        } catch (error) {
          // Settlement is idempotent, so a second invocation could otherwise
          // appear to succeed after the first local normalization failed.
          commitFailed = true;
          commitError = error;
          throw error;
        }
        resolve();
      },
      getCacheUpdates: () => cacheUpdates,
      rollback: (persist = true) => {
        try {
          if (persist) {
            operation.rollback();
          } else {
            this.cache.withoutChanges(() => operation.rollback());
          }
        } finally {
          resolve();
        }
      },
      trackPendingReads,
    };
  }

  private refresh(): Promise<void> {
    this.refreshRequested = true;
    return (this.refreshing ??= this.drainRefreshes());
  }

  private async drainRefreshes() {
    try {
      while (this.refreshRequested && !this.disposed) {
        this.refreshRequested = false;
        await this.reconcile(await this.loadJournal());
      }
      this.retry();
    } finally {
      this.refreshing = undefined;
      if (this.refreshRequested && !this.disposed) {
        void this.refresh().catch((error: unknown) => this.report(error));
      }
    }
  }

  async mutate(command: MutationCommand, onPersisted: () => void): Promise<unknown> {
    if (this.mutationError) {
      throw this.mutationError;
    }
    // Capture values at invocation, before any asynchronous restoration.
    const encoded = encodeCommand(command);
    await this.ready;
    this.assertConnected();
    const id = createMutationId(this.mutationMaxAge);
    const admission = this.mutationAdmission.then(async () => {
      this.assertConnected();
      if (this.needsCheckpoint) {
        await this.flushCache().catch((error: unknown) => this.report(error));
      }
      return this.updateJournal(async (data) => {
        // Restore earlier commands under the journal lock before preparing this
        // invocation, including work queued by tabs without storage notifications.
        await this.reconcile(data);
        const base = await this.cache.mutationBase(decodeCommand(encoded));
        const entry = {
          attempts: 0,
          base,
          command: encoded,
          id,
          scope: base.scope,
          status: 'queued',
        } satisfies PendingJournalEntry;
        data.mutations.push(entry);
        return { data, entry };
      }, true);
    });
    // Failed admission must not prevent the next invocation from being saved.
    this.mutationAdmission = admission.catch(() => {});
    const { data, entry } = await admission;
    // The write committed even if we disconnected or the next journal read fails.
    onPersisted();
    this.assertConnected();
    this.cache.restoreBase(decodeClientHydrationState(entry.base.data, 'persistence', true));
    const result = new Promise((resolve, reject) => this.waiters.set(id, { reject, resolve }));
    try {
      if (!this.operations.has(id)) {
        this.operations.set(id, this.prepareOperation(this.command(entry), id));
      }
    } catch (error) {
      await this.fail(id, error);
      return result;
    }
    this.publish(data);
    this.retry();
    return result;
  }

  async mutateClient<T>(run: ClientMutationRun<T>): Promise<T> {
    await this.ready;
    this.assertConnected();
    return this.clientState.mutate(run);
  }

  private get cacheUnavailable() {
    return this.disposed || this.snapshot.status === 'error';
  }

  restoreRequest(request: RequestDescriptor) {
    if (this.snapshot.status === 'error') {
      return Promise.resolve();
    }
    const { key } = request;
    let pending = this.pendingRestores.get(key);
    if (!pending) {
      pending = this.restoreFromCache(request).finally(() => this.pendingRestores.delete(key));
      this.pendingRestores.set(key, pending);
    }
    return pending;
  }

  private async restoreFromCache(request: RequestDescriptor) {
    await this.ready;
    this.assertActive();
    try {
      if (
        await this.cache.restore(request, this.needsCacheRecovery ? () => this.flush() : undefined)
      ) {
        this.changed();
      }
    } catch (error) {
      if (this.disposed) {
        throw error;
      }
      // Read-cache failures are observable, but must not prevent a network read.
      this.report(error);
    }
  }

  fetched(request: RequestDescriptor, options?: { maxAge: number }) {
    if (this.cacheUnavailable) {
      return;
    }
    this.cache.fetched(request, options?.maxAge);
    this.changed();
  }

  used(request: RequestDescriptor, options?: { maxAge: number }) {
    if (this.cacheUnavailable) {
      return;
    }
    this.cache.fetched(request, options?.maxAge, false);
    this.changed();
  }

  changed(change?: StoreChange) {
    if (this.cacheUnavailable) {
      return;
    }
    if (change?.kind === 'record' && this.client.hasClientState()) {
      this.clientState.recordChanged(change.key, change.referencesChanged);
    }
    if (this.cache.changedNode(change)) {
      this.needsCacheRecovery = true;
      this.cacheChangeRevision++;
    }
    if (this.disposed || this.snapshot.status !== 'ready') {
      return;
    }
    if (!this.connected || this.flushing || this.draining) {
      this.flushRequested = true;
    } else {
      this.scheduleSave();
    }
  }

  clientRecordCollected(id: EntityId, record: AnyRecord | undefined) {
    if (!this.cacheUnavailable && this.client.hasClientState()) {
      this.clientState.trackRecordReferences(id, record);
    }
  }

  async flush() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    await this.ready;
    await this.flushCache();
    this.clearError();
  }

  private scheduleSave() {
    if (!this.saveTimer && this.connected) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = undefined;
        void this.flush().catch((error: unknown) => this.report(error));
      }, 25);
    }
  }

  private confirmedCacheEntries(data: Data): Array<readonly [id: string, updates: Encoded]> {
    return data.mutations.flatMap((entry) =>
      entry.status === 'confirmed' && this.client.isPersistenceScopeCompatible(entry.scope)
        ? [[entry.id, entry.cacheUpdates] as const]
        : [],
    );
  }

  private confirmedCacheUpdates(data: Data): Array<Encoded> {
    return this.confirmedCacheEntries(data).map(([, updates]) => updates);
  }

  private async checkpointPendingBases(data: Data) {
    const revision = this.cacheChangeRevision;
    const cacheUpdateIds = this.confirmedCacheEntries(data).map(([id]) => id);
    if (
      revision === this.baseCheckpointRevision &&
      cacheUpdateIds.every((id) => this.checkpointedCacheUpdates.has(id))
    ) {
      return;
    }
    if (
      !data.mutations.some(
        (entry) =>
          isPendingMutation(entry) && this.client.isPersistenceScopeCompatible(entry.scope),
      )
    ) {
      this.baseCheckpointRevision = revision;
      for (const id of cacheUpdateIds) {
        this.checkpointedCacheUpdates.add(id);
      }
      return;
    }
    for (const entry of data.mutations) {
      if (isPendingMutation(entry) && this.client.isPersistenceScopeCompatible(entry.scope)) {
        try {
          entry.base = await this.cache.mutationBase(this.command(entry), entry.base);
        } catch (error) {
          // Keep the last recoverable base if a later read cannot be stored.
          if (!entry.base || !(error instanceof HydrationEncodingError)) {
            throw error;
          }
        }
      }
    }
    const plan = await this.journal.prepare(data);
    await this.cache.prune(plan.bytes);
    this.assertActive();
    await this.journal.commit(plan);
    this.baseCheckpointRevision = revision;
    for (const id of cacheUpdateIds) {
      this.checkpointedCacheUpdates.add(id);
    }
  }

  private async removeConfirmedEntries(data: Data) {
    const confirmedIds = new Set(
      data.mutations.filter((entry) => entry.status === 'confirmed').map(({ id }) => id),
    );
    if (!confirmedIds.size) {
      return;
    }
    data.mutations = data.mutations.filter(({ id }) => !confirmedIds.has(id));
    await this.journal.commit(await this.journal.prepare(data));
    for (const id of confirmedIds) {
      this.checkpointedCacheUpdates.delete(id);
    }
  }

  private flushCache(): Promise<void> {
    this.assertActive();
    this.flushRequested = true;
    if (!this.flushing) {
      const flushing = this.drainCacheFlushes();
      this.flushing = flushing;
      void flushing.then(
        () => this.finishCacheFlush(flushing),
        () => this.finishCacheFlush(flushing),
      );
    }
    return this.flushing;
  }

  private finishCacheFlush(flushing: Promise<void>) {
    if (this.flushing !== flushing) {
      return;
    }
    this.flushing = undefined;
    if (this.flushRequested && !this.disposed) {
      this.scheduleSave();
    }
  }

  private async drainCacheFlushes() {
    while (this.flushRequested && !this.disposed) {
      this.flushRequested = false;
      await this.flushCacheOnce();
    }
  }

  private async flushCacheOnce() {
    await this.cache.withScope(async (active) => {
      if (!active) {
        this.cache.reset();
        return;
      }
      const data = await this.journal.load();
      await this.reconcile(data);
      // Re-read recovery work under the write lock: another tab may have
      // checkpointed it and saved newer data since our last notification.
      this.cache.replayChanges(this.confirmedCacheUpdates(data));
      // Preserve live confirmed changes beneath pending optimism on restart.
      await this.checkpointPendingBases(data);
      await this.cache.flush((await this.journal.prepare(data)).bytes);
      this.assertActive();
      await this.removeConfirmedEntries(data);
      this.needsCacheRecovery = this.cache.hasChanges;
      this.needsCheckpoint = false;
    });
  }

  retry() {
    if (!this.connected || this.mutationError || this.snapshot.status !== 'ready') {
      return;
    }
    if (this.draining) {
      // A commit can land after the last journal read but before the delivery lock releases.
      this.drainRequested = true;
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.drain().catch((error: unknown) => {
        this.report(error);
        if (error instanceof PersistenceScopeError) {
          this.disconnect();
        } else {
          this.scheduleRetry();
        }
      });
    }, 0);
  }

  private scheduleRetry(delay = this.retryDelay) {
    if (this.connected && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.retry();
      }, delay);
    }
  }

  private async fail(
    id: string,
    error: unknown,
    status?: number,
    failureReason?: FailedJournalEntry['failureReason'],
  ) {
    const failure = error instanceof Error ? error : new Error(String(error));
    status ??= getErrorStatusCode(failure);
    await this.updateJournal((data) => {
      replaceMutation(data, id, (entry) => ({
        attempts: entry.attempts,
        ...(failureReason && { failureReason }),
        command: entry.command,
        error: {
          ...(failure instanceof FateRequestError && { code: failure.code }),
          message: failure.message,
          status,
        },
        id: entry.id,
        scope: entry.scope,
        status: 'failed',
      }));
    });
    await this.reconcile(await this.loadJournal());
  }

  private forgetOperation(id: string) {
    this.operations.delete(id);
    this.waiters.delete(id);
  }

  /** Recover a result that was filtered or already removed by another tab. */
  private async recoverOperation(id: string, operation: PreparedOperation) {
    try {
      const result = await operation.execute({ id, replayOnly: true, scope: this.key });
      if (this.operations.get(id) !== operation) {
        return;
      }
      operation.commit(result, false);
      this.waiters.get(id)?.resolve(result);
    } catch (error) {
      if (this.operations.get(id) !== operation) {
        return;
      }
      const reason = receiptFailure(error, getDeliveryStatus(error));
      if (!(error instanceof Error) || reason === 'unavailable') {
        throw error;
      }
      // Another tab can discard an entry. Existing adapters may return an unmarked 404.
      operation.rollback(false);
      this.waiters.get(id)?.reject(reason === 'expired' ? error : mutationDiscardedError());
      if (reason === 'expired') {
        this.report(error);
      }
    }
    this.forgetOperation(id);
  }

  private async recoverReceipts(data: Data): Promise<boolean> {
    const retained = new Set<string>();
    for (const entry of data.mutations) {
      if (entry.status !== 'confirmed' || entry.result !== null) {
        retained.add(entry.id);
      }
    }
    for (const [id, operation] of this.operations) {
      if (retained.has(id)) {
        continue;
      }
      try {
        await this.recoverOperation(id, operation);
      } catch (error) {
        this.report(error);
        this.scheduleRetry();
        return false;
      }
      if (!this.connected) {
        return false;
      }
    }
    return true;
  }

  private async claim(entry: JournalEntry): Promise<boolean> {
    const data = await this.updateJournal((data) => {
      const current = data.mutations.find((item) => item.id === entry.id);
      if (!current || !isPendingMutation(current)) {
        return;
      }
      replaceMutation(data, entry.id, () => ({
        ...current,
        attempts: current.attempts + 1,
        status: 'sending',
      }));
      return data;
    });
    if (!data) {
      return false;
    }
    await this.reconcile(data);
    return true;
  }

  private async confirm(entry: JournalEntry, operation: PreparedOperation, encodedResult: Encoded) {
    const cacheUpdates = operation.getCacheUpdates();
    if (!cacheUpdates) {
      throw new Error('fate: Mutation confirmation did not capture its cache updates.');
    }
    // Raw entity results may include nested records outside the filtered cache.
    if (this.cache.excluded && this.command(entry).entity !== '__value__') {
      operation.localResult = encodedResult;
    }
    await this.updateJournal((data) => {
      replaceMutation(data, entry.id, (current): ConfirmedJournalEntry => ({
        attempts: current.attempts,
        cacheUpdates,
        command: current.command,
        id: current.id,
        result: operation.localResult ? null : encodedResult,
        scope: this.client.getPersistenceScope(),
        status: 'confirmed',
      }));
    });
    await this.reconcile(await this.loadJournal());
  }

  /** Deliver one claimed entry. False means the queue must pause for a retry. */
  private async deliver(
    entry: PendingJournalEntry,
    operation: PreparedOperation,
  ): Promise<boolean> {
    let result: unknown;
    try {
      result = await operation.execute({ id: entry.id, scope: this.key });
    } catch (error) {
      if (this.operations.get(entry.id) !== operation) {
        return this.connected;
      }
      const status = getDeliveryStatus(error);
      if (
        error instanceof UnsupportedSelectionError ||
        getPartial(error)?.committed ||
        isTerminalDeliveryError(error, status)
      ) {
        await this.fail(entry.id, error, status);
        return true;
      }
      const limit = this.mutationServerErrorMaxAge;
      const code =
        limit !== undefined && status !== undefined && status >= 500 && status < 600
          ? mutationError(error, status)?.code
          : undefined;
      const serverError = code === 'INTERNAL_ERROR' || code === 'INTERNAL_SERVER_ERROR';
      const first = entry.firstServerErrorAt;
      if (
        !serverError ||
        limit === undefined ||
        first === undefined ||
        Date.now() - first < limit
      ) {
        await this.queueRetry(entry.id, error, status, serverError);
        return false;
      }

      // Only give up after the server confirms it has no receipt. If the
      // store itself is unavailable, the next retry keeps the same identity.
      try {
        result = await operation.execute({ id: entry.id, replayOnly: true, scope: this.key });
      } catch (receiptError) {
        if (this.operations.get(entry.id) !== operation) {
          return this.connected;
        }
        const receiptStatus = getDeliveryStatus(receiptError);
        if (receiptFailure(receiptError, receiptStatus) === 'missing') {
          await this.fail(entry.id, error, status, 'server-error');
          return true;
        }
        await this.queueRetry(entry.id, receiptError, receiptStatus);
        return false;
      }
    }
    if (this.operations.get(entry.id) !== operation) {
      return this.connected;
    }

    let encodedResult: Encoded;
    try {
      encodedResult = encodeHydrationValue(result, 'persistence');
      operation.commit(result);
    } catch (error) {
      // A receipt exists, so repeating delivery cannot fix a local codec or
      // normalization failure. Keep the failed entry available for inspection.
      await this.fail(entry.id, error, 500);
      return true;
    }

    try {
      await this.confirm(entry, operation, encodedResult);
      return true;
    } catch (error) {
      if (!this.connected) {
        return false;
      }
      const status = error instanceof Error ? getErrorStatusCode(error) : undefined;
      await this.queueRetry(entry.id, error, status);
      return false;
    }
  }

  private async drain() {
    if (this.draining || !this.connected || !this.online()) {
      return;
    }
    this.draining = true;
    try {
      await this.storage.exclusive(`${this.key}:delivery`, async () => {
        while (this.connected && this.online()) {
          this.drainRequested = false;
          const data = await this.loadJournal();
          await this.reconcile(data);
          // Missing local entries may have been checkpointed while this tab was
          // suspended. A receipt-only lookup also distinguishes discarded work.
          if (!this.connected || !(await this.recoverReceipts(data))) {
            return;
          }
          const entry = data.mutations.find(isPendingMutation);
          if (!entry) {
            return;
          }
          if (entry.nextAttemptAt && entry.nextAttemptAt > Date.now()) {
            this.scheduleRetry(entry.nextAttemptAt - Date.now());
            return;
          }
          const command = this.command(entry);
          let error: Error | undefined;
          if (
            !this.client.isPersistenceScopeCompatible(entry.scope) ||
            !this.client.hasMutation(command.key, command.entity) ||
            (command.optimisticUpdater && !this.client.getOptimisticUpdater(command.key))
          ) {
            error = new FateRequestError(
              'BAD_REQUEST',
              'Persisted mutation is incompatible with this client. Its input has been preserved.',
            );
          } else if (!this.client.supportsDurableMutations(command.key)) {
            error = new FateRequestError(
              'BAD_REQUEST',
              `Durable delivery for '${command.key}' is disabled. Restore the idempotency adapter to resume delivery.`,
            );
          } else if (entry.attempts && command.plan) {
            // Check compatibility before claiming another delivery attempt.
            try {
              this.client.validatePersistence(command.key, command);
            } catch (error_) {
              if (!(error_ instanceof UnsupportedSelectionError)) {
                throw error_;
              }
              error = error_;
            }
          }
          if (error) {
            // An attempted write may already have committed. Keep its place in the
            // queue until a compatible client can recover its receipt.
            if (entry.attempts) {
              this.blocked = { error, id: entry.id };
              this.report(error);
              return;
            }
            await this.fail(entry.id, error);
            continue;
          }
          const operation = this.operations.get(entry.id);
          if (!operation) {
            throw new Error(`fate: Missing restored mutation operation '${entry.id}'.`);
          }
          const claimed = await this.claim(entry);
          if (!this.connected) {
            return;
          }
          if (!claimed) {
            continue;
          }
          if (!(await this.deliver(entry, operation))) {
            return;
          }
        }
      });
      if ((this.needsCheckpoint || this.flushRequested) && this.connected) {
        await this.flush().catch((error: unknown) => this.report(error));
      }
    } finally {
      this.draining = false;
      if (this.drainRequested && !this.timer) {
        this.drainRequested = false;
        this.retry();
      }
    }
  }

  private async queueRetry(id: string, error: unknown, status?: number, serverError = false) {
    await this.updateJournal((latest) => {
      const item = latest.mutations.find((item) => item.id === id);
      if (item && isPendingMutation(item)) {
        replaceMutation(latest, id, () => ({
          ...item,
          ...(serverError &&
            item.firstServerErrorAt === undefined && { firstServerErrorAt: Date.now() }),
          error: {
            message: error instanceof Error ? error.message : String(error),
            status,
          },
          nextAttemptAt:
            Date.now() + Math.min(30_000, this.retryDelay * 2 ** Math.min(item.attempts - 1, 10)),
          status: 'queued',
        }));
      }
    });
    await this.reconcile(await this.loadJournal());
    this.scheduleRetry();
  }

  async discard(id: string) {
    await this.ready;
    const outcome = await this.updateJournal((data) => {
      const entry = data.mutations.find((entry) => entry.id === id);
      if (entry) {
        assertDiscardable(entry);
      }
      if (entry?.status === 'confirmed') {
        return 'confirmed' as const;
      }
      if (!entry) {
        return 'missing' as const;
      }
      data.mutations = data.mutations.filter((entry) => entry.id !== id);
      return 'discarded' as const;
    });
    if (outcome === 'missing') {
      const operation = this.operations.get(id);
      if (operation) {
        await this.recoverOperation(id, operation);
      }
    } else if (outcome === 'discarded') {
      this.operations.get(id)?.rollback();
      this.waiters.get(id)?.reject(mutationDiscardedError());
      this.forgetOperation(id);
    }
    await this.refresh();
  }

  async clearCache() {
    await this.ready;
    this.assertActive();
    await this.cache.initialize('clear');
    this.clearError();
  }

  async erase({ discardPending = false } = {}) {
    await this.ready;
    this.assertActive();
    await this.account.exclusive(async () => {
      const { mutations } = await this.journal.load();
      for (const entry of mutations) {
        assertDiscardable(entry);
        if (discardPending !== true && entry.status !== 'confirmed') {
          throw new Error('fate: Cannot erase pending mutations without discardPending.');
        }
      }
      await this.account.erase(this.clientState.storageKey, [
        this.cache.prefix,
        this.journal.prefix,
        this.clientState.prefix,
      ]);
      this.retire(true);
    });
  }

  dispose() {
    this.retire(false);
  }

  private retire(erased: boolean) {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.client.disposePersistence();
    this.cache.dispose();
    this.journal.dispose();
    this.disconnect(erased);
    this.commands.clear();
    this.snapshot = erased
      ? { mutations: [], status: 'disposed' }
      : { ...this.snapshot, status: 'disposed' };
    this.publish();
  }
}

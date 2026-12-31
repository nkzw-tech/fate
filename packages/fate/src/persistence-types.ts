import type { FateClient } from './client.ts';
import type { MutationCommand } from './mutation.ts';
import type { RequestDescriptor } from './request-descriptor.ts';
import type { StoreChange } from './store.ts';
import type { AnyRecord, EntityId } from './types.ts';

/** Identity of one logical mutation, reused across every delivery attempt. */
export type MutationIdentity = Readonly<{
  id: string;
  /** Return an existing receipt; never execute a new mutation. */
  replayOnly?: true;
  scope: string;
}>;

/** A persistence integration. Implementations are imported separately from fate core. */
export interface Persistence {
  /** @internal */
  attach(client: FateClient<any, any, any>): PersistenceRuntime;
}

/** Delivery status for a saved mutation, including any failure or expiry information. */
export type PersistedMutationStatus = Readonly<{
  error?: string;
  expiresAt?: number;
  failureReason?: 'expired' | 'server-error';
  id: string;
  input: unknown;
  name: string;
  status: 'queued' | 'sending' | 'failed';
}>;

/** The current state of persistence, including queued mutations and storage errors. */
export type PersistenceSnapshot = Readonly<{
  error?: Error;
  mutations: ReadonlyArray<PersistedMutationStatus>;
  status: 'restoring' | 'ready' | 'error' | 'disposed';
}>;

/** Sets how long a saved request can be reused, in milliseconds. */
export type RequestPersistenceOptions = Readonly<{ maxAge: number }>;

/** User-facing observability and lifecycle of an attached persistence integration. */
export interface PersistenceSession {
  clearCache(): Promise<void>;
  discard(id: string): Promise<void>;
  dispose(): void;
  /** Atomically erase saved data for this key and dispose the session. */
  erase(options?: { discardPending?: boolean | undefined }): Promise<void>;
  flush(): Promise<void>;
  getSnapshot(): PersistenceSnapshot;
  readonly ready: Promise<void>;
  retry(): void;
  /** Connect or disconnect background delivery and storage subscriptions. */
  setConnected?(connected: boolean): void;
  subscribe(listener: () => void): () => void;
}

/** @internal */
export type ClientMutationRun<T> = (
  commit: (apply: () => void) => Promise<void>,
  onRemote: () => void,
) => Promise<T>;

/** Contract used internally by fate to drive an attached persistence session. @internal */
export interface PersistenceRuntime extends PersistenceSession {
  changed(change?: StoreChange): void;
  clientRecordCollected?(id: EntityId, record: AnyRecord | undefined): void;
  fetched(request: RequestDescriptor, options?: RequestPersistenceOptions): void;
  mutate(command: MutationCommand, onPersisted: () => void): Promise<unknown>;
  mutateClient?<T>(run: ClientMutationRun<T>): Promise<T>;
  restoreRequest(request: RequestDescriptor): Promise<void>;
  /** @internal */
  used(request: RequestDescriptor, options?: RequestPersistenceOptions): void;
}

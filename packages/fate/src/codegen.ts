import type { RequestMode } from './client.ts';
import type { FieldError } from './error-boundary.ts';
import type { EventSourceConstructor } from './httpTransport.ts';
import type { Persistence } from './persistence-types.ts';

export { createGraphSource } from './codegen/graph.ts';
export { createClientSource, type ClientSourceOptions } from './codegen/client.ts';

/** State of the shared Void stream, independent of individual topics. */
export type LiveConnectionStatus =
  | { state: 'closed' | 'connecting' | 'open' | 'paused' }
  | { retryAt: number; state: 'retrying' };

// The generated Void client declares the shape required by its hooks and loaders.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface VoidClientState {}

/** Options for the client factory generated for Void. */
export type VoidClientOptions<MutationName extends string = never> = {
  batchAcrossTasks?: boolean | undefined;
  /** Server mutations eligible for persistence. Omit for all, or pass [] for none. */
  durableMutations?: ReadonlyArray<MutationName> | undefined;
  eventSource?: EventSourceConstructor | undefined;
  fetch?: typeof fetch | undefined;
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>) | undefined;
  livePath?: string | undefined;
  liveRetryMs?: number | undefined;
  liveUrl?: string | URL | undefined;
  onFieldError?: ((error: FieldError) => void) | undefined;
  onLiveError?: ((error: unknown) => void) | undefined;
  onLiveStatus?: ((status: LiveConnectionStatus) => void) | undefined;
  origin?: string | URL | undefined;
  persistence?: Persistence | undefined;
  /** Milliseconds before Void releases a hidden tab's stream, or false to keep it open. */
  releaseHiddenAfter?: number | false | undefined;
  requestMode?: RequestMode | undefined;
  rpcPath?: string | undefined;
  streaming?: boolean | undefined;
  url?: string | URL | undefined;
  userId?: null | string | undefined;
};

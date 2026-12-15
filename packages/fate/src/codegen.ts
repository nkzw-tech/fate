import type { FieldError } from './error-boundary.ts';
import type { Persistence } from './persistence-types.ts';

export { createClientSource, type ClientSourceOptions } from './codegen/client.ts';

/** Options for the client factory generated for Void. */
export type VoidClientOptions = {
  fetch?: typeof fetch | undefined;
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>) | undefined;
  livePath?: string | undefined;
  liveRetryMs?: number | undefined;
  liveUrl?: string | URL | undefined;
  onFieldError?: ((error: FieldError) => void) | undefined;
  onLiveError?: ((error: unknown) => void) | undefined;
  origin?: string | URL | undefined;
  persistence?: Persistence | undefined;
  rpcPath?: string | undefined;
  url?: string | URL | undefined;
  userId?: null | string | undefined;
};

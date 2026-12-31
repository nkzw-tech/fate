import type { MutationIdentity } from '../persistence-types.ts';
import type { SelectionArgs } from '../types.ts';

/** Server enforcement for a durable mutation. The resolver must use the supplied context. */
export interface MutationIdempotency<Context> {
  /** Runs a mutation once or returns its previous result for a matching retry. */
  execute<Result>(options: MutationIdempotencyOptions<Context, Result>): Promise<Result>;
}

/** Supplies the request context and mutation identity needed to recognize a retry. */
export type MutationIdempotencyOptions<Context, Result> = Readonly<{
  ctx: Context;
  identity: MutationIdentity;
  input: unknown;
  name: string;
  resolve(ctx: Context): Promise<Result>;
  select: ReadonlyArray<string>;
  selectionArgs?: SelectionArgs;
}>;

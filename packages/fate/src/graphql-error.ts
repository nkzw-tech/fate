import { isRecord } from './record.ts';

/** The message, response path and extensions supplied by a GraphQL error. */
export type GraphQLErrorPayload = Readonly<{
  extensions?: Record<string, unknown>;
  message?: string;
  path?: ReadonlyArray<number | string>;
}>;

/** A failed GraphQL operation. Only selected boundaries may recover partial data. */
export class GraphQLRequestError extends Error {
  override readonly name = 'GraphQLRequestError';
  readonly errors: ReadonlyArray<GraphQLErrorPayload>;
  readonly kind: 'execution' | 'protocol';
  readonly status?: number;
  readonly data?: unknown;

  constructor(
    errors: ReadonlyArray<GraphQLErrorPayload>,
    options: {
      data?: unknown;
      kind?: 'execution' | 'protocol';
      message?: string;
      status?: number;
    } = {},
  ) {
    super(errors[0]?.message ?? options.message ?? 'GraphQL request failed.');
    this.errors = Object.freeze([...errors]);
    this.kind = options.kind ?? 'execution';
    this.status = options.status;
    this.data = options.data;
  }

  get extensions() {
    return this.errors[0]?.extensions;
  }

  get path() {
    return this.errors[0]?.path;
  }
}

export const durableMutationAlias = 'result';

// A nested error can follow a successful write, even when null bubbles to the root.
export function getGraphQLMutationExtensions(error: GraphQLRequestError, status: number) {
  if (error.status !== 200 || error.data !== null || error.kind !== 'execution') {
    return;
  }
  const { extensions, path } = error;
  if (
    error.errors.length === 1 &&
    Array.isArray(path) &&
    path.length === 1 &&
    path[0] === durableMutationAlias &&
    (!isRecord(extensions?.http) ||
      extensions.http.status === undefined ||
      extensions.http.status === status)
  ) {
    return extensions;
  }
}

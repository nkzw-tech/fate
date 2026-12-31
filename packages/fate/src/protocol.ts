import type { FieldError } from './error-boundary.ts';
import type { LiveRow } from './live-row.ts';
import type { MutationIdentity } from './persistence-types.ts';
import type { SelectionArgs, Pagination } from './types.ts';

// Version 4 separates operation arguments from selection arguments.
export type FateProtocolVersion = 4;

export type FateOperationKind = 'byId' | 'list' | 'mutation' | 'query';

/** A single read, write or subscription operation in a native protocol batch. */
export type FateOperation = Readonly<{
  args?: Record<string, unknown>;
  id: string;
  ids?: Array<string | number>;
  input?: unknown;
  kind: FateOperationKind;
  liveRow?: LiveRow;
  /** A graph host can lower the owner's result limit without changing the receipt identity. */
  maxPageSize?: number;
  mutation?: MutationIdentity;
  mutationId?: string;
  name?: string;
  select: Array<string>;
  selectionArgs?: SelectionArgs;
  type?: string;
}>;

export type FateOperationResult =
  | Readonly<{
      data: unknown;
      id: string;
      ok: true;
      readAt?: number;
    }>
  | Readonly<{
      committed?: true;
      data?: unknown;
      error: FateProtocolError;
      fieldErrors?: ReadonlyArray<FieldError>;
      id: string;
      ok: false;
      readAt?: number;
    }>;

/** A versioned batch of operations sent to a native server. */
export type FateProtocolRequest = Readonly<{
  operations: Array<FateOperation>;
  version: FateProtocolVersion;
}>;

/** A versioned set of results returned for a batch of operations. */
export type FateProtocolResponse = Readonly<{
  results: Array<FateOperationResult>;
  version: FateProtocolVersion;
}>;

export type FateLiveDataEvent = Readonly<{
  data: unknown;
  delete?: false;
  fieldErrors?: ReadonlyArray<FieldError>;
  select?: Array<string>;
  type?: 'data' | 'update';
}>;

export type FateLiveDeleteEvent = Readonly<{
  delete: true;
  id?: string | number;
  revision?: number;
  type?: 'delete';
}>;

/** An update or deletion delivered to a live entity subscriber. */
export type FateLiveEvent = FateLiveDataEvent | FateLiveDeleteEvent;

/** A live change to the membership or ordering of a connection. */
export type FateLiveConnectionEvent =
  | Readonly<{
      edge: { cursor?: string; node: unknown };
      fieldErrors?: ReadonlyArray<FieldError>;
      nodeType: string;
      targetCursor?: string;
      type:
        | 'appendEdge'
        | 'appendNode'
        | 'insertEdgeAfter'
        | 'insertEdgeBefore'
        | 'prependEdge'
        | 'prependNode'
        | 'updateNode';
    }>
  | Readonly<{
      id: string | number;
      nodeType: string;
      type: 'deleteEdge';
    }>
  | Readonly<{
      type: 'invalidate';
    }>;

export type FateLiveSubscribeOperation = Readonly<{
  entityId: string | number;
  fieldErrors?: true;
  id: string;
  kind: 'subscribe';
  lastEventId?: string;
  resume?: true;
  select: Array<string>;
  selectionArgs?: SelectionArgs;
  since?: number;
  type: string;
}>;

export type FateLiveConnectionSubscribeOperation = Readonly<{
  args?: Record<string, unknown>;
  fieldErrors?: true;
  id: string;
  kind: 'subscribeConnection' | 'subscribeScopedConnection';
  lastEventId?: string;
  /** A relay must explicitly allow the same owner after filter normalization. */
  ownerScope?: string | false;
  procedure: string;
  resume?: true;
  rowUpdates?: true;
  select: Array<string>;
  selectionArgs?: SelectionArgs;
  since?: number;
  type: string;
}>;

export type FateLiveUnsubscribeOperation = Readonly<{
  id: string;
  kind: 'unsubscribe';
}>;

export type FateLiveControlOperation =
  | FateLiveConnectionSubscribeOperation
  | FateLiveSubscribeOperation
  | FateLiveUnsubscribeOperation;

export type FateLiveControlRequest = Readonly<{
  connectionId: string;
  operations: Array<FateLiveControlOperation>;
  version: FateProtocolVersion;
}>;

export type FateLiveMessage =
  | Readonly<{
      event: FateLiveConnectionEvent;
      id: string;
      kind: 'connection';
    }>
  | Readonly<{
      event: FateLiveEvent;
      id: string;
      kind: 'next';
    }>
  | Readonly<{
      error: FateProtocolError;
      id: string;
      kind: 'error';
    }>;

export type FateConnectionResult = Readonly<{
  items: Array<{ cursor?: string; node: unknown }>;
  pagination: Pagination;
}>;

export type FateProtocolErrorCode =
  | 'BAD_REQUEST'
  | 'FORBIDDEN'
  | 'INTERNAL_ERROR'
  | 'NOT_FOUND'
  | 'MUTATION_EXPIRED'
  | 'UNAUTHORIZED'
  | 'VALIDATION_ERROR';

export type FateProtocolError = Readonly<{
  code: FateProtocolErrorCode;
  issues?: unknown;
  message: string;
  path?: string;
  status?: number;
}>;

/** A failed protocol operation with a machine-readable error code and optional validation issues. */
export class FateRequestError extends Error {
  /** Identifies the failed operation's protocol error. */
  readonly code: FateProtocolErrorCode;
  /** Validation details supplied with the failure, when available. */
  readonly issues?: unknown;
  /** HTTP status associated with the request failure. */
  readonly status: number;

  /** Creates a request error with a protocol code and optional validation details. */
  constructor(
    code: FateProtocolErrorCode,
    message: string,
    options: { issues?: unknown; status?: number } = {},
  ) {
    super(message);
    this.name = 'FateRequestError';
    this.code = code;
    this.issues = options.issues;
    this.status = options.status ?? statusFromErrorCode(code);
  }
}

// The HTTP request failed before the transport received any operation results.
export class FateHTTPError extends FateRequestError {}

// A by-ID result or entity event, never a shared HTTP or live control failure.
export class FateEntityError extends FateRequestError {}

// The server answered this durable mutation, not the entire HTTP request.
export class FateMutationError extends FateRequestError {}

// A list registration failed. A single failed edge read must not end the list.
export class FateLiveListError extends FateRequestError {}

export const statusFromErrorCode = (code: FateProtocolErrorCode): number => {
  switch (code) {
    case 'BAD_REQUEST':
    case 'VALIDATION_ERROR':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'MUTATION_EXPIRED':
      return 410;
    case 'INTERNAL_ERROR':
      return 500;
  }
};

export const errorCodeFromStatus = (status: number): FateProtocolErrorCode => {
  if (status === 400 || status === 413) {
    return 'BAD_REQUEST';
  }
  if (status === 401) {
    return 'UNAUTHORIZED';
  }
  if (status === 403) {
    return 'FORBIDDEN';
  }
  if (status === 404) {
    return 'NOT_FOUND';
  }
  if (status === 410) {
    return 'MUTATION_EXPIRED';
  }
  return 'INTERNAL_ERROR';
};

export const isErrorStatus = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599;

export function fromProtocolError(
  { code, issues, message, status }: FateProtocolError,
  ErrorType = FateRequestError,
) {
  return new ErrorType(code, message, isErrorStatus(status) ? { issues, status } : { issues });
}

export const toProtocolError = (error: unknown): FateProtocolError => {
  if (error instanceof FateRequestError) {
    return {
      code: error.code,
      issues: error.issues,
      message: error.message,
      status: error.status !== statusFromErrorCode(error.code) ? error.status : undefined,
    };
  }

  if (error instanceof Error) {
    return {
      code: 'INTERNAL_ERROR',
      message: 'Internal server error.',
    };
  }

  return {
    code: 'INTERNAL_ERROR',
    message: 'Internal server error.',
  };
};

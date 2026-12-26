import type { TRPCQueryProcedure } from '@trpc/server';
import { z } from 'zod';
import { FateRequestError } from '../protocol.ts';
import { isRecord } from '../record.ts';
import type { Pagination } from '../types.ts';
import { rowFailures } from './partial-row.ts';

export type ConnectionInput = z.infer<typeof connectionInput>;

type AdditionalInputSchema = z.ZodObject<Record<string, z.ZodTypeAny>>;

type ConnectionInputWithAdditional<TAdditionalInput extends AdditionalInputSchema | undefined> =
  ConnectionInput & {
    args?: ConnectionInput['args'] extends infer A
      ? A & (TAdditionalInput extends AdditionalInputSchema ? z.infer<TAdditionalInput> : object)
      : never;
  };

type ConnectionCursor = string;

const getIdCursor = (node: unknown): ConnectionCursor =>
  String((node as { id: string | number }).id);

/**
 * Connection item including the node and opaque cursor.
 */
export type ConnectionItem<TNode> = {
  cursor: ConnectionCursor;
  node: TNode;
};

/**
 * Pagination metadata returned with connection lists.
 */
export type ConnectionPagination = Pagination;

/**
 * Connection payload that mirrors what the client expects for list fields.
 */
export type ConnectionResult<TNode> = {
  items: Array<ConnectionItem<TNode>>;
  pagination: ConnectionPagination;
};

type AnyRecord = Record<string, unknown>;

type ArrayToConnectionOptions<TNode> = {
  args?: Record<string, unknown>;
  cursorApplied?: boolean | 'auto';
  getCursor?: (node: TNode) => ConnectionCursor;
  window?: ConnectionWindow;
};

type ProcedureLike = {
  input: (schema: any) => {
    query: (resolver: (options: any) => unknown) => unknown;
  };
};

type ProcedureContext<TProcedure> = TProcedure extends {
  input: (schema: any) => {
    query: (resolver: (options: { ctx: infer TContext }) => unknown) => unknown;
  };
}
  ? TContext
  : unknown;

export type ConnectionProcedure<TInput, TOutput> = TRPCQueryProcedure<{
  input: TInput;
  meta: unknown;
  output: TOutput;
}>;

export type QueryOptions<TContext, TInput extends ConnectionInput> = {
  ctx: TContext;
  cursor?: ConnectionCursor;
  direction: 'forward' | 'backward';
  input: TInput;
  skip?: number;
  take: number;
};
type QueryFn<TContext, TItem, TInput extends ConnectionInput> = (
  options: QueryOptions<TContext, TInput>,
) => Promise<Array<TItem>>;

// Sources can trim the lookahead before resolving fields. Capture both page flags
// before mapping changes the row count or the type of the rows.
export type Page<T> = { hasNext: boolean; hasPrevious: boolean; nodes: Array<T> };
export const sourcePage = Symbol('fate.sourcePage');
type SourceQueryFn<Context, Item, Input extends ConnectionInput> = QueryFn<Context, Item, Input> & {
  [sourcePage]?: (options: QueryOptions<Context, Input>) => Promise<Page<Item>>;
};

type MapFn<TContext, TItem, TNode, TInput extends ConnectionInput> = (options: {
  ctx: TContext;
  input: TInput;
  items: Array<TItem>;
}) => Promise<Array<TNode>> | Array<TNode>;

export const isConnectionResult = <TNode>(value: unknown): value is ConnectionResult<TNode> =>
  isRecord(value) &&
  !rowFailures(value) &&
  Array.isArray(value.items) &&
  isRecord(value.pagination) &&
  typeof value.pagination.hasNext === 'boolean' &&
  typeof value.pagination.hasPrevious === 'boolean';

const args = z.record(z.string(), z.unknown());

/** Per-field argument objects keyed by selection path. */
export const selectionArgs = z.record(z.string(), args).optional();

/**
 * Zod schema for connection args (`after`, `before`, `first`, `last`, etc.).
 */
export const connectionArgs = args.optional();

export const connectionInput = z.strictObject({
  args: connectionArgs,
  select: z.array(z.string()),
  selectionArgs,
});

export type ConnectionWindow = {
  cursor?: string;
  direction: 'backward' | 'forward';
  take: number;
};

export function pageLimit(limit?: number, adapterLimit?: number) {
  if (limit === undefined) {
    return adapterLimit;
  }
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit >= Number.MAX_SAFE_INTEGER) {
    throw new Error(
      'fate: maxPageSize must be a positive safe integer with room for a lookahead row.',
    );
  }
  return adapterLimit === undefined ? limit : Math.min(limit, adapterLimit);
}

// A low-level adapter takes the extra row needed to detect another page.
export function checkPageTake(take: number, maxPageSize?: number) {
  if (
    maxPageSize !== undefined &&
    (!Number.isSafeInteger(take) || take < 0 || take > maxPageSize + 1)
  ) {
    throw new FateRequestError('BAD_REQUEST', 'Invalid pagination arguments.');
  }
}

// Share sizing with the batch cost estimate. Cursor and limit errors belong to each operation.
export function requestedPageSize(
  { first, last }: AnyRecord = {},
  defaultSize = 20,
  maxPageSize?: number,
) {
  const size = first !== undefined ? first : last !== undefined ? last : defaultSize;
  return typeof size === 'number' &&
    Number.isSafeInteger(size) &&
    size >= 0 &&
    size < Number.MAX_SAFE_INTEGER
    ? Math.min(size, maxPageSize ?? size)
    : undefined;
}

export function connectionWindow(
  args: AnyRecord = {},
  defaultSize = 20,
  maxPageSize?: number,
): ConnectionWindow {
  const { after, before, first, last } = args;
  const size = requestedPageSize(args, defaultSize, maxPageSize);
  if (
    (after !== undefined && typeof after !== 'string') ||
    (before !== undefined && typeof before !== 'string') ||
    (after !== undefined && before !== undefined) ||
    (last !== undefined && (first !== undefined || after !== undefined)) ||
    size === undefined
  ) {
    throw new FateRequestError('BAD_REQUEST', 'Invalid pagination arguments.');
  }
  const backward = before !== undefined || last !== undefined;
  return {
    cursor: backward ? before : after,
    direction: backward ? 'backward' : 'forward',
    take: size + 1,
  };
}

// Keep the caller's argument key, including first with a before cursor.
// Only copy when applying a default or reducing the requested size.
export function pageArgs(args: AnyRecord | undefined, { direction, take }: ConnectionWindow) {
  const key = args?.first !== undefined || direction === 'forward' ? 'first' : 'last';
  return args && args[key] === take - 1 ? args : { ...args, [key]: take - 1 };
}

export function isPaginated(args?: AnyRecord, maxPageSize?: number) {
  return (
    maxPageSize !== undefined ||
    (!!args &&
      (args.after !== undefined ||
        args.before !== undefined ||
        args.first !== undefined ||
        args.last !== undefined))
  );
}

export function nestedWindow(args?: AnyRecord, maxPageSize?: number) {
  return isPaginated(args, maxPageSize) ? connectionWindow(args, 20, maxPageSize) : undefined;
}

// "auto" is for sources where the adapter may have removed the cursor.
// A missing cursor in an unpositioned array restarts the window instead.
export type CursorMode = 'array' | 'positioned' | 'auto';

export const cursorMode = (applied?: boolean | 'auto'): CursorMode =>
  applied === true ? 'positioned' : applied === 'auto' ? 'auto' : 'array';

function planPage<T>(
  rows: ReadonlyArray<T>,
  { cursor, direction, take }: ConnectionWindow,
  mode: CursorMode,
  locate: (row: T) => string = getIdCursor,
) {
  const backward = direction === 'backward';
  let start = 0;
  let end = rows.length;
  if (mode !== 'positioned' && cursor !== undefined) {
    let index = 0;
    while (index < end && locate(rows[index]) !== cursor) {
      index++;
    }
    if (index === end) {
      if (mode === 'array') {
        cursor = undefined;
      }
    } else if (backward) {
      end = index;
    } else {
      start = index + 1;
    }
  }
  // The extra row determines the continuation before any fields are resolved.
  const more = end - start >= take;
  if (backward) {
    start = Math.max(0, end - take + 1);
  } else {
    end = Math.min(end, start + take - 1);
  }
  return {
    end,
    hasNext: backward ? Boolean(cursor) : more,
    hasPrevious: backward ? more : Boolean(cursor),
    start,
  };
}

export function selectPage<T>(
  rows: Array<T>,
  window: ConnectionWindow,
  mode: CursorMode,
  locate?: (row: T) => string,
): Page<T> {
  const { end, hasNext, hasPrevious, start } = planPage(rows, window, mode, locate);
  const nodes = start === 0 && end === rows.length ? rows : rows.slice(start, end);
  return { hasNext, hasPrevious, nodes };
}

function finishPage<T>(
  items: Array<ConnectionItem<T>>,
  { hasNext, hasPrevious }: Pick<Page<T>, 'hasNext' | 'hasPrevious'>,
): ConnectionResult<T> {
  return {
    items,
    pagination: {
      hasNext,
      hasPrevious,
      nextCursor: items.at(-1)?.cursor,
      previousCursor: hasPrevious ? items[0]?.cursor : undefined,
    },
  };
}

export function connectionPage<T>(
  page: Page<T>,
  getCursor: (node: T) => string = getIdCursor,
): ConnectionResult<T> {
  return finishPage(
    page.nodes.map((node) => ({ cursor: getCursor(node), node })),
    page,
  );
}

export function fromWindow<T>(
  rows: ReadonlyArray<T>,
  window: ConnectionWindow,
  mode: CursorMode,
  getCursor: (row: T) => string = getIdCursor,
): ConnectionResult<T> {
  const plan = planPage(rows, window, mode, getCursor);
  const items = new Array<ConnectionItem<T>>(plan.end - plan.start);
  for (let i = plan.start; i < plan.end; i++) {
    const node = rows[i];
    items[i - plan.start] = { cursor: getCursor(node), node };
  }
  return finishPage(items, plan);
}

export async function resolveConnection<TContext, TItem, TNode, TInput extends ConnectionInput>({
  ctx,
  defaultSize = 20,
  getCursor = getIdCursor,
  input,
  map,
  maxPageSize,
  query,
}: {
  ctx: TContext;
  defaultSize?: number;
  getCursor?: (node: TNode) => ConnectionCursor;
  input: TInput;
  map?: MapFn<TContext, TItem, TNode, TInput>;
  maxPageSize?: number;
  query: (options: QueryOptions<TContext, TInput>) => Promise<Array<TItem> | Page<TItem>>;
}): Promise<ConnectionResult<TNode>> {
  const window = connectionWindow(input.args, defaultSize, maxPageSize);
  if (maxPageSize !== undefined) {
    const args = pageArgs(input.args, window);
    if (args !== input.args) {
      input = { ...input, args };
    }
  }
  const rawItems = await query({ ctx, input, ...window, skip: window.cursor ? 1 : undefined });
  const page = Array.isArray(rawItems) ? selectPage(rawItems, window, 'positioned') : rawItems;
  if (map) {
    // A custom mapper can mutate its input. Keep the query's original array intact.
    const items = page.nodes === rawItems ? page.nodes.slice() : page.nodes;
    const nodes = await map({ ctx, input, items });
    return connectionPage({ ...page, nodes }, getCursor);
  }
  // oxlint-disable-next-line quality/no-chained-type-assertions -- The public overload defaults TNode to TItem when no mapper is supplied.
  return connectionPage(page as unknown as Page<TNode>, getCursor);
}

export function completeConnection<T>(
  nodes: Array<T>,
  getCursor: (row: T) => string = getIdCursor,
): ConnectionResult<T> {
  return {
    items: nodes.map((node) => ({ cursor: getCursor(node), node })),
    pagination: {
      hasNext: false,
      hasPrevious: false,
      nextCursor: undefined,
      previousCursor: undefined,
    },
  };
}

/**
 * Converts an array of nodes into a list view connection result the client
 * can normalize.
 */
export function arrayToConnection<TNode extends { id: string | number }>(
  nodes?: Array<TNode>,
  {
    args,
    cursorApplied = false,
    getCursor = getIdCursor,
    window = nestedWindow(args),
  }: ArrayToConnectionOptions<TNode> = {},
): ConnectionResult<TNode> | undefined {
  if (!nodes) {
    return undefined;
  }

  if (!window) {
    return completeConnection(nodes, getCursor);
  }
  return fromWindow(nodes, window, cursorMode(cursorApplied), getCursor);
}

// Only tRPC procedures need this optional peer, and only on rejected requests.
export async function rethrowProcedureError(error: unknown): Promise<never> {
  if (error instanceof FateRequestError && error.code === 'BAD_REQUEST') {
    const { TRPCError } = await import('@trpc/server');
    throw new TRPCError({ cause: error, code: error.code });
  }
  throw error;
}

/**
 * Wraps a tRPC procedure to handle cursor-based pagination with consistent
 * connection semantics.
 */
export function withConnection<TProcedure extends ProcedureLike>(
  procedure: TProcedure,
  options?: { maxPageSize?: number },
): <
  TItem,
  TNode = TItem,
  TAdditionalInput extends AdditionalInputSchema | undefined = undefined,
>(options: {
  defaultSize?: number;
  getCursor?: (node: TNode) => ConnectionCursor;
  input?: TAdditionalInput;
  map?: MapFn<
    ProcedureContext<TProcedure>,
    TItem,
    TNode,
    ConnectionInputWithAdditional<TAdditionalInput>
  >;
  query: QueryFn<
    ProcedureContext<TProcedure>,
    TItem,
    ConnectionInputWithAdditional<TAdditionalInput>
  >;
}) => ConnectionProcedure<ConnectionInputWithAdditional<TAdditionalInput>, ConnectionResult<TNode>>;
export function withConnection(procedure: ProcedureLike, options?: { maxPageSize?: number }) {
  const maxPageSize = pageLimit(options?.maxPageSize);
  return <
    TItem,
    TNode = TItem,
    TAdditionalInput extends AdditionalInputSchema | undefined = undefined,
  >({
    defaultSize = 20,
    getCursor = getIdCursor,
    input: additionalInput,
    map,
    query,
  }: {
    defaultSize?: number;
    getCursor?: (node: TNode) => ConnectionCursor;
    input?: TAdditionalInput;
    map?: MapFn<
      ProcedureContext<ProcedureLike>,
      TItem,
      TNode,
      ConnectionInputWithAdditional<TAdditionalInput>
    >;
    query: SourceQueryFn<
      ProcedureContext<ProcedureLike>,
      TItem,
      ConnectionInputWithAdditional<TAdditionalInput>
    >;
  }) => {
    type Input = ConnectionInputWithAdditional<TAdditionalInput>;

    const inputSchema = additionalInput
      ? connectionInput.extend({
          args: connectionArgs.and(additionalInput),
        })
      : connectionInput;

    return procedure.input(inputSchema).query(async (resolverOptions: unknown) => {
      const { ctx, input } = resolverOptions as {
        ctx: ProcedureContext<ProcedureLike>;
        input: Input;
      };

      return resolveConnection({
        ctx,
        defaultSize,
        getCursor,
        input: maxPageSize === undefined ? input : { ...input, maxPageSize },
        map,
        maxPageSize,
        query: query[sourcePage] ?? query,
      }).catch(rethrowProcedureError);
    }) as ConnectionProcedure<
      ConnectionInputWithAdditional<TAdditionalInput>,
      ConnectionResult<TNode>
    >;
  };
}

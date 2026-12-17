import type { TRPCQueryProcedure } from '@trpc/server';
import { z } from 'zod';
import { FateRequestError } from '../protocol.ts';
import { isRecord } from '../record.ts';
import type { Pagination } from '../types.ts';
import type { ViewPlanNode } from './dataView.ts';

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

type QueryFn<TContext, TItem, TInput extends ConnectionInput> = (options: {
  ctx: TContext;
  cursor?: ConnectionCursor;
  direction: 'forward' | 'backward';
  input: TInput;
  skip?: number;
  take: number;
}) => Promise<Array<TItem>>;

type MapFn<TContext, TItem, TNode, TInput extends ConnectionInput> = (options: {
  ctx: TContext;
  input: TInput;
  items: Array<TItem>;
}) => Promise<Array<TNode>> | Array<TNode>;

export const isConnectionResult = <TNode>(value: unknown): value is ConnectionResult<TNode> =>
  isRecord(value) &&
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
  const fallback = maxPageSize === undefined ? defaultSize : Math.min(defaultSize, maxPageSize);
  const size = first !== undefined ? first : last !== undefined ? last : fallback;
  return typeof size === 'number' &&
    Number.isSafeInteger(size) &&
    size >= 0 &&
    size < Number.MAX_SAFE_INTEGER
    ? size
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
    size === undefined ||
    (maxPageSize !== undefined && size > maxPageSize)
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

export function limitPage<T>(items: ReadonlyArray<T>, { direction, take }: ConnectionWindow) {
  return direction === 'backward' && take > 1 ? items.slice(1 - take) : items.slice(0, take - 1);
}

export function connectionPage<TNode>(
  nodes: Array<TNode>,
  getCursor: (node: TNode) => string,
  { cursor, direction, take }: ConnectionWindow,
  count: number,
): ConnectionResult<TNode> {
  const isBackward = direction === 'backward';
  const hasMore = count >= take;
  const items = nodes.map((node) => ({
    cursor: getCursor(node),
    node,
  }));
  const firstItem = items[0];
  const lastItem = items.at(-1);

  return {
    items,
    pagination: {
      hasNext: isBackward ? Boolean(cursor) : hasMore,
      hasPrevious: isBackward ? hasMore : Boolean(cursor),
      nextCursor: lastItem?.cursor,
      previousCursor: (isBackward ? hasMore : Boolean(cursor)) ? firstItem?.cursor : undefined,
    },
  };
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
  query: QueryFn<TContext, TItem, TInput>;
}): Promise<ConnectionResult<TNode>> {
  const window = connectionWindow(input.args, defaultSize, maxPageSize);
  const rawItems = await query({ ctx, input, ...window, skip: window.cursor ? 1 : undefined });
  const limitedItems = limitPage(rawItems, window);
  const nodes = map
    ? await map({ ctx, input, items: limitedItems })
    : // oxlint-disable-next-line quality/no-chained-type-assertions -- Without a row mapper the connection returns the original items; the public overload defaults TNode to TItem.
      (limitedItems as unknown as Array<TNode>);

  return connectionPage(nodes, getCursor, window, rawItems.length);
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

  const { cursor, direction } = window;
  const isBackward = direction === 'backward';
  const cursorIndex =
    cursorApplied === true || cursor === undefined
      ? -1
      : nodes.findIndex((node) => getCursor(node) === cursor);

  const selectedNodes =
    cursorIndex < 0
      ? nodes
      : isBackward
        ? nodes.slice(0, cursorIndex)
        : nodes.slice(cursorIndex + 1);
  // A database skips the cursor row. A missing cursor in a full array starts a new window.
  const page =
    !cursorApplied && cursor !== undefined && cursorIndex < 0
      ? { ...window, cursor: undefined }
      : window;
  return connectionPage(limitPage(selectedNodes, window), getCursor, page, selectedNodes.length);
}

const assignIfChanged = <Value>(
  current: AnyRecord | null,
  key: string,
  next: Value,
  existing: Value | Array<unknown>,
): AnyRecord | null => {
  if (next === existing) {
    return current;
  }

  if (!current) {
    return { [key]: next };
  }

  current[key] = next;
  return current;
};

export function toConnectionResult<Item extends AnyRecord, Context>(
  item: Item,
  node: ViewPlanNode<Context>,
  cursorApplied?: boolean | 'auto',
): Item {
  if (!isRecord(item)) {
    return item;
  }

  let result: AnyRecord | null = null;

  for (const [field, relation] of node.relations) {
    const current = item[field];
    if (relation.view.kind === 'list') {
      if (isConnectionResult(current)) {
        const wrappedItems = current.items.map((entry) => ({
          ...entry,
          node: toConnectionResult(entry.node as AnyRecord, relation, cursorApplied),
        }));
        const connection =
          wrappedItems.some((entry, index) => entry.node !== current.items[index]?.node) ||
          wrappedItems.length !== current.items.length
            ? { ...current, items: wrappedItems }
            : current;
        result = assignIfChanged(result, field, connection, current);
        continue;
      }

      if (!Array.isArray(current)) {
        continue;
      }

      const wrappedItems = current.map((item) => toConnectionResult(item, relation, cursorApplied));
      const connection = arrayToConnection(wrappedItems, {
        cursorApplied,
        window: relation.window,
      });
      result = assignIfChanged(result, field, connection, current);
      continue;
    }

    if (Array.isArray(current)) {
      const wrapped = current.map((entry) =>
        toConnectionResult(entry as AnyRecord, relation, cursorApplied),
      );
      result = assignIfChanged(result, field, wrapped, current);
      continue;
    }

    if (isRecord(current)) {
      const wrapped = toConnectionResult(current, relation, cursorApplied);
      result = assignIfChanged(result, field, wrapped, current);
    }
  }

  return (result ? { ...item, ...result } : item) as Item;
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
    query: QueryFn<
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
        query,
      }).catch(rethrowProcedureError);
    }) as ConnectionProcedure<
      ConnectionInputWithAdditional<TAdditionalInput>,
      ConnectionResult<TNode>
    >;
  };
}

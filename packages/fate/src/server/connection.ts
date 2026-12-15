import type { TRPCQueryProcedure } from '@trpc/server';
import { z } from 'zod';
import { isRecord } from '../record.ts';
import type { DataView } from './dataView.ts';
import { getScopedArgs } from './queryArgs.ts';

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
export type ConnectionPagination = {
  hasNext: boolean;
  hasPrevious: boolean;
  nextCursor?: ConnectionCursor;
  previousCursor?: ConnectionCursor;
};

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
  cursorApplied?: boolean;
  getCursor?: (node: TNode) => ConnectionCursor;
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

const args: z.ZodType<Record<string, unknown>> = z
  .object({})
  .catchall(z.union([z.unknown(), z.lazy(() => args)]));

/**
 * Zod schema for connection args (`after`, `before`, `first`, `last`, etc.).
 */
export const connectionArgs = args.optional();

export const connectionInput = z.strictObject({
  args: connectionArgs,
  select: z.array(z.string()),
});

const paginationArgKeys = new Set(['after', 'before', 'first', 'last']);

const paginationArgsSchema = z
  .strictObject({
    after: z.string().optional(),
    before: z.string().optional(),
    first: z.number().int().positive().optional(),
    last: z.number().int().positive().optional(),
  })
  .partial()
  .refine(
    ({ after, before }) => !(after && before),
    "Connection args can't include both 'after' and 'before'.",
  )
  .refine(
    ({ first, last }) => !(first && last),
    "Connection args can't include both 'first' and 'last'.",
  );

const extractPaginationArgs = (
  args: Record<string, unknown> | undefined,
): Record<string, unknown> =>
  args
    ? Object.fromEntries(Object.entries(args).filter(([key]) => paginationArgKeys.has(key)))
    : {};

export function connectionWindow(args?: AnyRecord, defaultSize = 20) {
  const paginationArgs = paginationArgsSchema.parse(extractPaginationArgs(args));
  const isBackward = paginationArgs.before !== undefined || paginationArgs.last !== undefined;
  const cursor = isBackward ? paginationArgs.before : paginationArgs.after;
  const direction: 'backward' | 'forward' = isBackward ? 'backward' : 'forward';
  const pageSize = paginationArgs.first ?? paginationArgs.last ?? defaultSize;
  return { cursor, direction, take: pageSize + 1 };
}

type Window = Pick<ReturnType<typeof connectionWindow>, 'direction' | 'take'> & { cursor?: string };

export function limitPage<T>(items: ReadonlyArray<T>, { direction, take }: Window) {
  return direction === 'backward' ? items.slice(1 - take) : items.slice(0, take - 1);
}

export function connectionPage<TNode>(
  nodes: Array<TNode>,
  getCursor: (node: TNode) => string,
  { cursor, direction, take }: Window,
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
  query,
}: {
  ctx: TContext;
  defaultSize?: number;
  getCursor?: (node: TNode) => ConnectionCursor;
  input: TInput;
  map?: MapFn<TContext, TItem, TNode, TInput>;
  query: QueryFn<TContext, TItem, TInput>;
}): Promise<ConnectionResult<TNode>> {
  const window = connectionWindow(input.args, defaultSize);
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
  { args, cursorApplied = false, getCursor = getIdCursor }: ArrayToConnectionOptions<TNode> = {},
): ConnectionResult<TNode> | undefined {
  if (!nodes) {
    return undefined;
  }

  const paginationArgs = paginationArgsSchema.parse(extractPaginationArgs(args));

  if (Object.keys(paginationArgs).length === 0) {
    return {
      items: nodes.map((node) => ({
        cursor: getCursor(node),
        node,
      })),
      pagination: {
        hasNext: false,
        hasPrevious: false,
        nextCursor: undefined,
        previousCursor: undefined,
      },
    };
  }

  const isBackward = paginationArgs.before !== undefined || paginationArgs.last !== undefined;
  const cursor = isBackward ? paginationArgs.before : paginationArgs.after;
  const pageSize = paginationArgs.first ?? paginationArgs.last ?? nodes.length;
  const cursorIndex =
    cursorApplied || cursor === undefined
      ? -1
      : nodes.findIndex((node) => getCursor(node) === cursor);

  const selectedNodes =
    cursorIndex < 0
      ? nodes
      : isBackward
        ? nodes.slice(0, cursorIndex)
        : nodes.slice(cursorIndex + 1);
  const hasNext = selectedNodes.length > pageSize;
  const hasPrevious = cursorApplied ? cursor !== undefined : cursorIndex >= 0;

  const items = (
    isBackward
      ? selectedNodes.slice(Math.max(0, selectedNodes.length - pageSize))
      : selectedNodes.slice(0, pageSize)
  ).map((node) => ({ cursor: getCursor(node), node }));
  const firstItem = items[0];
  const lastItem = items.at(-1);

  return {
    items,
    pagination: {
      hasNext: isBackward ? hasPrevious : hasNext,
      hasPrevious: isBackward ? hasNext : hasPrevious,
      nextCursor: lastItem?.cursor,
      previousCursor:
        (isBackward ? hasNext : hasPrevious) && firstItem ? firstItem.cursor : undefined,
    },
  };
}

const isDataViewField = (field: unknown): field is DataView<AnyRecord> =>
  Boolean(field) && typeof field === 'object' && 'fields' in (field as AnyRecord);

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

export function toConnectionResult<Item extends AnyRecord>({
  args,
  cursorApplied,
  item,
  path,
  view,
}: {
  args?: Record<string, unknown>;
  cursorApplied?: boolean;
  item: Item;
  path?: string;
  view: DataView<Item>;
}): Item {
  if (!isRecord(item)) {
    return item;
  }

  let result: AnyRecord | null = null;

  const base = () => (result ? { ...item, ...result } : item);

  for (const [field, config] of Object.entries(view.fields)) {
    if (!isDataViewField(config)) {
      continue;
    }

    const current = base()[field];
    const nextPath = path ? `${path}.${field}` : field;

    if (config.kind === 'list') {
      if (isConnectionResult(current)) {
        const wrappedItems = current.items.map((entry) => ({
          ...entry,
          node: toConnectionResult({
            args,
            cursorApplied,
            item: entry.node as AnyRecord,
            path: nextPath,
            view: config,
          }),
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

      const wrappedItems = current.map((item) =>
        toConnectionResult({
          args,
          cursorApplied,
          item,
          path: nextPath,
          view: config,
        }),
      );
      const connection = arrayToConnection(wrappedItems, {
        args: getScopedArgs(args, nextPath),
        cursorApplied,
      });
      result = assignIfChanged(result, field, connection, current);
      continue;
    }

    if (Array.isArray(current)) {
      const wrapped = current.map((entry) =>
        toConnectionResult({
          args,
          cursorApplied,
          item: entry as AnyRecord,
          path: nextPath,
          view: config,
        }),
      );
      result = assignIfChanged(result, field, wrapped, current);
      continue;
    }

    if (isRecord(current)) {
      const wrapped = toConnectionResult({
        args,
        cursorApplied,
        item: current,
        path: nextPath,
        view: config,
      });
      result = assignIfChanged(result, field, wrapped, current);
    }
  }

  return (result ? { ...item, ...result } : item) as Item;
}

/**
 * Wraps a tRPC procedure to handle cursor-based pagination with consistent
 * connection semantics.
 */
export function withConnection<TProcedure extends ProcedureLike>(
  procedure: TProcedure,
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
export function withConnection(procedure: ProcedureLike) {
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
        input,
        map,
        query,
      });
    }) as ConnectionProcedure<
      ConnectionInputWithAdditional<TAdditionalInput>,
      ConnectionResult<TNode>
    >;
  };
}

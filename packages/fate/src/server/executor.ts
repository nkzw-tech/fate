import type { AnyRecord } from '../types.ts';
import { checkPageTake, selectPage } from './connection.ts';
import { dynamicColumns } from './dataView.ts';
import { readGraph } from './graph-read.ts';
import { getBinding } from './graph.ts';
import { referenceScope } from './reference-reads.ts';
import { readReferences, type ReferenceScope } from './reference-reads.ts';
import {
  createSourcePlan,
  type SourceInput,
  type SourceOrder,
  type SourcePlan,
  type SourceDefinition,
} from './source.ts';

export type SourceConnectionHandler<
  Context,
  Extra = unknown,
  Item extends AnyRecord = AnyRecord,
> = (options: {
  ctx: Context;
  cursor?: string;
  direction: 'backward' | 'forward';
  extra?: Extra;
  plan: SourcePlan<Item, Context>;
  skip?: number;
  take: number;
}) => Promise<Array<Item>>;

export type SourceByIdHandler<
  Context,
  Extra = unknown,
  Item extends AnyRecord = AnyRecord,
> = (options: {
  ctx: Context;
  extra?: Extra;
  id: string;
  plan: SourcePlan<Item, Context>;
}) => Promise<Item | null>;

export type SourceByIdsHandler<
  Context,
  Extra = unknown,
  Item extends AnyRecord = AnyRecord,
> = (options: {
  ctx: Context;
  extra?: Extra;
  ids: Array<string>;
  plan: SourcePlan<Item, Context>;
}) => Promise<Array<Item>>;

export type SourceExecutor<
  Context,
  Item extends AnyRecord = AnyRecord,
  ByIdExtra = unknown,
  ByIdsExtra = unknown,
  ConnectionExtra = unknown,
> = {
  /** Combine matching native byId reads. Return rows keyed by id and omit missing rows.
   * A thrown error fails every operation sharing the batch. */
  batchByIds?: boolean;
  byId?: SourceByIdHandler<Context, ByIdExtra, Item>;
  byIds?: SourceByIdsHandler<Context, ByIdsExtra, Item>;
  connection?: SourceConnectionHandler<Context, ConnectionExtra, Item>;
};

/** Maps source definitions to the adapters that execute their reads. */
export type SourceRegistry<Context> = Map<
  SourceDefinition<AnyRecord, unknown>,
  SourceExecutor<Context, AnyRecord, any, any, any>
>;

export const createSourceRegistry = <Context>(
  entries: Array<
    [SourceDefinition<AnyRecord, unknown>, SourceExecutor<Context, AnyRecord, any, any, any>]
  >,
): SourceRegistry<Context> => new Map(entries);

const getSourceExecutor = <Context, Item extends AnyRecord>({
  plan,
  registry,
}: {
  plan: SourcePlan<Item, Context>;
  registry: SourceRegistry<Context>;
}) => {
  const executor = registry.get(plan.source as SourceDefinition<AnyRecord, unknown>);

  if (!executor) {
    throw new Error(`No executor registered for source ${plan.source.view.typeName}.`);
  }

  return executor;
};

type ByIdsOptions<Context, Item extends AnyRecord> = {
  ctx: Context;
  extra?: unknown;
  ids: Array<string>;
  input: SourceInput;
  registry: SourceRegistry<Context>;
  source: SourceDefinition<Item, unknown>;
};

/** Loads a batch of records by ID using a shared selection and request context. */
export const resolveSourceByIds = <Context, Item extends AnyRecord>(
  options: ByIdsOptions<Context, Item>,
) => resolveReadByIds(options);

// Only the native read batch and sibling mixed-list aliases can opt into
// sharing rows. Each selection still gets its own plan and field checks.
export const resolveReadByIds = async <Context, Item extends AnyRecord>(
  { ctx, extra, ids, input, registry, source }: ByIdsOptions<Context, Item>,
  scope?: ReferenceScope,
) => {
  const binding = getBinding(source);
  if (binding) {
    const parent = input[referenceScope] ?? scope;
    return readGraph(
      binding,
      parent && parent.ctx === ctx && parent.registry === registry ? parent : { ctx, registry },
      source,
      ids,
      input,
    );
  }
  const plan = createSourcePlan({ ...input, ctx, registry, source });
  const executor = getSourceExecutor({ plan, registry });
  const planRecord = plan as SourcePlan<AnyRecord, Context>;

  if (executor.byIds) {
    if (scope && executor.batchByIds) {
      const select = new Set(input.select);
      if (source.view.fields.id === true) {
        select.add('id');
      }
      const rows = await readReferences(
        scope,
        source,
        {
          maxPageSize: input.maxPageSize,
          projection: plan.root[dynamicColumns],
          select,
          selectionArgs: input.selectionArgs,
        },
        ids,
        (ids) => executor.byIds!({ ctx, ids, plan: planRecord }),
      );
      return plan.resolveMany(rows);
    }
    return plan.resolveMany(await executor.byIds({ ctx, extra, ids, plan: planRecord }));
  }

  if (!executor.byId) {
    throw new Error(`Source ${plan.source.view.typeName} does not support byIds execution.`);
  }

  const items = await Promise.all(
    ids.map((id) => executor.byId?.({ ctx, extra, id, plan: planRecord })),
  );
  return plan.resolveMany(items.flatMap((item) => (item ? [item] : [])));
};

/** Loads a single record by ID and resolves the fields selected for it. */
export const resolveSourceById = async <Context, Item extends AnyRecord>({
  ctx,
  extra,
  id,
  input,
  registry,
  source,
}: {
  ctx: Context;
  extra?: unknown;
  id: string;
  input: SourceInput;
  registry: SourceRegistry<Context>;
  source: SourceDefinition<Item, unknown>;
}) => {
  if (getBinding(source)) {
    const [record] = await resolveReadByIds({ ctx, ids: [id], input, registry, source });
    return record ?? null;
  }
  const plan = createSourcePlan({ ...input, ctx, registry, source });
  const executor = getSourceExecutor({ plan, registry });
  const planRecord = plan as SourcePlan<AnyRecord, Context>;

  if (executor.byId) {
    const item = await executor.byId({ ctx, extra, id, plan: planRecord });
    return item ? plan.resolve(item as Item) : null;
  }

  if (!executor.byIds) {
    throw new Error(`Source ${plan.source.view.typeName} does not support byId execution.`);
  }

  const items = await executor.byIds({ ctx, extra, ids: [id], plan: planRecord });
  return items[0] ? plan.resolve(items[0] as Item) : null;
};

type SourceConnectionOptions<Context, Item extends AnyRecord> = {
  ctx: Context;
  cursor?: string;
  direction: 'backward' | 'forward';
  extra?: unknown;
  input: SourceInput;
  orderBy?: SourceOrder;
  registry: SourceRegistry<Context>;
  skip?: number;
  source: SourceDefinition<Item, unknown>;
  take: number;
};

/** Resolves a page of records and its connection metadata from a source. */
export async function resolveSourceConnection<Context, Item extends AnyRecord>(
  options: SourceConnectionOptions<Context, Item>,
) {
  const { items, plan } = await readConnection(options);
  return plan.resolveMany(items);
}

export async function resolveSourcePage<Context, Item extends AnyRecord>(
  options: SourceConnectionOptions<Context, Item>,
) {
  const { items, plan } = await readConnection(options);
  // The lookahead is only a count. No field, reference or owner list needs
  // to run on it, even if a nested cursor itself depends on a reference.
  const page = selectPage(items, options, 'positioned');
  return { ...page, nodes: await plan.resolveMany(page.nodes) };
}

export async function resolveSourceRows<Context, Item extends AnyRecord>(
  options: SourceConnectionOptions<Context, Item>,
) {
  const { items, plan } = await readConnection(options, true);
  return plan.resolveMany(items);
}

async function readConnection<Context, Item extends AnyRecord>(
  options: SourceConnectionOptions<Context, Item>,
  lookahead = false,
) {
  const { ctx, cursor, direction, extra, input, orderBy, registry, skip, source, take } = options;
  checkPageTake(take, input.maxPageSize);
  const plan = createSourcePlan(
    { ...input, ctx, orderBy, registry, source },
    lookahead ? options : undefined,
  );
  const executor = getSourceExecutor({ plan, registry });
  const planRecord = plan as SourcePlan<AnyRecord, Context>;

  if (!executor.connection) {
    throw new Error(`Source ${plan.source.view.typeName} does not support connection execution.`);
  }

  const items = await executor.connection({
    ctx,
    cursor,
    direction,
    extra,
    plan: planRecord,
    skip,
    take,
  });
  return { items, plan };
}

/** Reads a record again by ID to resolve a fresh selection. */
export const refetchSourceById = async <Context, Item extends AnyRecord>({
  ctx,
  extra,
  id,
  input,
  registry,
  source,
}: {
  ctx: Context;
  extra?: unknown;
  id: string;
  input: SourceInput;
  registry: SourceRegistry<Context>;
  source: SourceDefinition<Item, unknown>;
}) =>
  resolveSourceById({
    ctx,
    extra,
    id,
    input,
    registry,
    source,
  });

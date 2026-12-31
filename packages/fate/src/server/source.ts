import type { LiveRow } from '../live-row.ts';
import { isRecord } from '../record.ts';
import type { SelectionArgs, AnyRecord } from '../types.ts';
import { pageLimit, selectPage, type ConnectionWindow } from './connection.ts';
import {
  createViewPlan,
  getBaseDataView,
  getDataViewListOptions,
  isDataView,
  type DataView,
  type DataViewOrderBy,
  type FieldFailureHandler,
  type ViewPlan,
  type ViewPlanNode,
} from './dataView.ts';
import type { SourceRegistry } from './executor.ts';
import { isGraphTarget } from './graph.ts';
import { liveRow, resolveOwnerLists } from './owner-lists.ts';
import { getScopedArgs, nestedArgs } from './queryArgs.ts';
import { referenceScope, type ReferenceScope } from './reference-reads.ts';
import { resolveReferences, type CursorProjection } from './references.ts';
import { aliasBudget, type createAliasBudget } from './selection-limits.ts';

/** Forward the read resolver's input to preserve its selection, arguments and field errors. */
export type SourceInput<Args = Record<string, unknown> | undefined> = {
  [aliasBudget]?: ReturnType<typeof createAliasBudget>;
  args?: Args;
  fieldFailure?: FieldFailureHandler | undefined;
  [liveRow]?: LiveRow;
  maxPageSize?: number | undefined;
  [referenceScope]?: ReferenceScope;
  select: Iterable<string>;
  selectionArgs?: SelectionArgs;
};

/** The ascending or descending direction of a source ordering rule. */
export type OrderDirection = 'asc' | 'desc';

/** A field and its sort direction within a source query. */
export type SourceOrderField = {
  direction: OrderDirection;
  field: string;
};

/** An ordered sequence of sort fields for a source query. */
export type SourceOrder = Array<SourceOrderField>;

export type SourceReference<Item extends AnyRecord = AnyRecord, Adapter = unknown> =
  | SourceDefinition<Item, Adapter>
  | (() => SourceDefinition<Item, Adapter>);

type SourceRelationBase<Item extends AnyRecord = AnyRecord, Adapter = unknown> = {
  foreignKey: string;
  localKey: string;
  source: SourceReference<Item, Adapter>;
};

/** A relationship that a source can follow to load another set of records. */
export type SourceRelation<
  Item extends AnyRecord = AnyRecord,
  Adapter = unknown,
> = SourceRelationBase<Item, Adapter> &
  (
    | {
        kind: 'one';
        orderBy?: never;
        through?: never;
      }
    | {
        kind: 'many';
        orderBy?: SourceOrder;
        through?: never;
      }
    | {
        kind: 'manyToMany';
        orderBy?: SourceOrder;
        through?: {
          foreignKey: string;
          localKey: string;
        };
      }
  );

type SourceRelationKeyConfig = {
  foreignKey: string;
  localKey: string;
};

/** Configures relation keys and ordering when loading related records. */
export type SourceRelationConfig = Partial<SourceRelationKeyConfig> & {
  orderBy?: SourceOrder;
  through?: {
    foreignKey: string;
    localKey: string;
  };
};

/** A configured source that the server can use to resolve a data view. */
export type SourceDefinition<Item extends AnyRecord = AnyRecord, Adapter = unknown> = {
  adapter?: Adapter;
  id: string;
  maxPageSize?: number;
  /** Whether the adapter applies cursors before returning nested list rows. */
  nestedCursorApplied?: boolean;
  orderBy?: SourceOrder;
  relations?: Record<string, SourceRelation<AnyRecord, Adapter>>;
  view: DataView<Item>;
};

/** Configures how a source reads records, resolves relations and orders results. */
export type SourceConfig<Item extends AnyRecord = AnyRecord, Adapter = unknown> = {
  adapter?: Adapter;
  id?: string;
  orderBy?: SourceOrder;
  relations?: Record<string, SourceRelationConfig>;
  view: DataView<Item>;
};

/** One step in a source plan, including any nested selections. */
export type SourcePlanNode<Context = unknown, Adapter = unknown> = ViewPlanNode<Context> & {
  orderBy: SourceOrder;
  relations: Map<string, SourcePlanNode<Context, Adapter>>;
  source: SourceDefinition<AnyRecord, Adapter>;
};

/** Describes which fields and relations a source must load to satisfy a selection. */
export type SourcePlan<
  Item extends AnyRecord = AnyRecord,
  Context = unknown,
  Adapter = unknown,
> = Omit<ViewPlan<Item, Context>, 'root'> & {
  root: SourcePlanNode<Context, Adapter>;
  source: SourceDefinition<Item, Adapter>;
};

const ascending = (field: string): SourceOrderField => ({ direction: 'asc', field });

const toSourceOrder = (orderBy?: DataViewOrderBy): SourceOrder | undefined => {
  if (!orderBy) {
    return undefined;
  }

  const entries = Array.isArray(orderBy) ? orderBy : [orderBy];
  const sourceOrder = entries.flatMap((entry) =>
    Object.entries(entry).map(([field, direction]) => ({ direction, field })),
  );

  return sourceOrder.length ? sourceOrder : undefined;
};

export const getDataViewSourceConfig = (input: DataView<AnyRecord>): SourceConfig<AnyRecord> => {
  const view = getBaseDataView(input);
  const orderBy = toSourceOrder(getDataViewListOptions(input)?.orderBy);

  return {
    ...(orderBy ? { orderBy } : null),
    view,
  };
};

export type DataViewModule = Record<string, unknown>;

export const collectDataViewConfigs = (input: DataViewModule): Array<SourceConfig<AnyRecord>> => {
  const configsByFields = new Map<DataView<AnyRecord>['fields'], SourceConfig<AnyRecord>>();
  const listOrders = new Map<DataView<AnyRecord>['fields'], SourceOrder | null>();
  const seenValues = new Set<unknown>();

  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object' || seenValues.has(value)) {
      return;
    }

    seenValues.add(value);

    if (isDataView(value)) {
      if (isGraphTarget(value)) {
        return;
      }
      const { orderBy, view } = getDataViewSourceConfig(value);
      if (value.kind === 'list') {
        const order = orderBy ?? [];
        const previous = listOrders.get(view.fields);
        // Only share a default when all wrappers for this view agree.
        if (previous === undefined) {
          listOrders.set(view.fields, order);
        } else if (
          previous &&
          (previous.length !== order.length ||
            previous.some(
              ({ direction, field }, index) =>
                field !== order[index].field || direction !== order[index].direction,
            ))
        ) {
          listOrders.set(view.fields, null);
        }
      }

      // A recursive getter can return a new list around the same fields on each visit.
      if (configsByFields.has(view.fields)) {
        return;
      }
      configsByFields.set(view.fields, { view });
      for (const field of Object.values(view.fields)) {
        visit(field);
      }
      return;
    }

    if (Array.isArray(value)) {
      for (const entry of value) {
        visit(entry);
      }
      return;
    }

    for (const [key, entry] of Object.entries(value)) {
      if (key === 'Root') {
        if (isRecord(entry)) {
          for (const root of Object.values(entry)) {
            const view = isRecord(root) && 'view' in root ? root.view : root;
            if (isRecord(view) && view.kind === 'list' && isRecord(view.views)) {
              visit(view.views);
            }
          }
        }
        continue;
      }
      visit(entry);
    }
  };

  visit(input);

  return [...configsByFields.values()].map((config) => {
    const orderBy = listOrders.get(config.view.fields);
    return orderBy?.length ? { ...config, orderBy } : config;
  });
};

export function createSourceDefinition<Item extends AnyRecord, Adapter = unknown>(
  view: DataView<Item>,
  config: Omit<SourceDefinition<Item, Adapter>, 'view' | 'relations'> & {
    relations?: Record<string, SourceRelationConfig>;
  },
): SourceDefinition<Item, Adapter> {
  return {
    ...config,
    relations: undefined,
    view,
  };
}

export const getRelationView = (
  view: DataView<AnyRecord>,
  field: string,
): { kind: 'many' | 'one'; orderBy?: SourceOrder; view: DataView<AnyRecord> } | null => {
  const config = view.fields[field];

  if (!isDataView(config)) {
    return null;
  }

  const orderBy = toSourceOrder(getDataViewListOptions(config)?.orderBy);

  return {
    kind: config.kind === 'list' ? 'many' : 'one',
    ...(orderBy ? { orderBy } : null),
    view: config,
  };
};

type SourceRelationContext<Adapter = unknown> = {
  config: SourceConfig<AnyRecord, Adapter>;
  field: string;
  kind: 'many' | 'one';
  source: SourceDefinition<AnyRecord, Adapter>;
  target: SourceDefinition<AnyRecord, Adapter>;
};

export function createSourceDefinitions<Adapter = unknown>(
  configs: Array<SourceConfig<AnyRecord, Adapter>>,
  options?: {
    maxPageSize?: number;
    nestedCursorApplied?: boolean;
    resolveRelation?: (context: SourceRelationContext<Adapter>) => SourceRelationConfig | undefined;
  },
): Array<SourceDefinition<AnyRecord, Adapter>> {
  const sources = configs.map((config) =>
    createSourceDefinition(config.view, {
      adapter: config.adapter,
      id: config.id ?? 'id',
      maxPageSize: options?.maxPageSize,
      nestedCursorApplied: options?.nestedCursorApplied,
      orderBy: config.orderBy,
    }),
  );

  const sourcesByView = new Map<DataView<AnyRecord>, SourceDefinition<AnyRecord, Adapter>>();
  const sourcesByFields = new Map<
    DataView<AnyRecord>['fields'],
    SourceDefinition<AnyRecord, Adapter>
  >();

  for (const source of sources) {
    sourcesByView.set(source.view, source);
    sourcesByFields.set(source.view.fields, source);
  }

  for (const [index, config] of configs.entries()) {
    const source = sources[index] as SourceDefinition<AnyRecord, Adapter>;

    const relations: Record<string, SourceRelation<AnyRecord, Adapter>> = {};
    const relationFields = new Set([
      ...Object.keys(config.relations ?? {}),
      ...Object.keys(config.view.fields).filter((field) => getRelationView(config.view, field)),
    ]);

    for (const field of relationFields) {
      const relationView = getRelationView(config.view, field);
      if (!relationView) {
        throw new Error(
          `Source ${config.view.typeName}.${field} must reference a data view relation.`,
        );
      }

      const relationSource =
        sourcesByView.get(relationView.view) ?? sourcesByFields.get(relationView.view.fields);

      if (!relationSource) {
        throw new Error(
          `Source ${config.view.typeName}.${field} references an unregistered data view.`,
        );
      }

      const relationConfig = {
        ...options?.resolveRelation?.({
          config,
          field,
          kind: relationView.kind,
          source,
          target: relationSource,
        }),
        ...(relationView.orderBy ? { orderBy: relationView.orderBy } : null),
        ...(config.relations?.[field] ?? {}),
      };

      if (!relationConfig.foreignKey || !relationConfig.localKey) {
        throw new Error(
          `Source ${config.view.typeName}.${field} requires foreignKey and localKey relation metadata.`,
        );
      }

      relations[field] = {
        ...relationConfig,
        kind: relationConfig.through ? 'manyToMany' : relationView.kind,
        source: relationSource,
      } as SourceRelation<AnyRecord, Adapter>;
    }

    if (Object.keys(relations).length > 0) {
      source.relations = relations;
    }
  }

  return sources;
}

/** Checks whether a selection includes a field or any of its descendants. */
export const hasNestedSelection = (select: Iterable<string>, field: string) => {
  for (const path of select) {
    if (path === field || path.startsWith(`${field}.`)) {
      return true;
    }
  }

  return false;
};

/** Returns paths below a field with the parent prefix removed. */
export const getNestedSelection = (select: Iterable<string>, field: string): Array<string> => {
  const nested: Array<string> = [];

  for (const path of select) {
    if (path.startsWith(`${field}.`)) {
      nested.push(path.slice(field.length + 1));
    }
  }

  return nested;
};

/** Carries the relevant selection, arguments and read limits into a related source. */
export const getNestedSourceInput = (
  {
    [aliasBudget]: budget,
    fieldFailure,
    maxPageSize,
    [referenceScope]: scope,
    select,
    selectionArgs,
  }: SourceInput,
  field: string,
): SourceInput => ({
  [aliasBudget]: budget,
  args: getScopedArgs(selectionArgs, field),
  fieldFailure: fieldFailure && ((error, path) => fieldFailure(error, `${field}.${path}`)),
  maxPageSize,
  [referenceScope]: scope,
  select: getNestedSelection(select, field),
  selectionArgs: nestedArgs(selectionArgs, field),
});

const resolveSourceReference = <Adapter = unknown>(
  source: SourceReference<AnyRecord, Adapter>,
): SourceDefinition<AnyRecord, Adapter> => (typeof source === 'function' ? source() : source);

export const getSourceOrder = <Adapter = unknown>(
  source: SourceDefinition<AnyRecord, Adapter>,
  override?: SourceOrder,
): SourceOrder => {
  const base = [...(override ?? source.orderBy ?? [])];
  const hasId = base.some((entry) => entry.field === source.id);

  if (!hasId) {
    base.push(ascending(source.id));
  }

  return base.length ? base : [ascending(source.id)];
};

const attachSourceNode = <Context, Adapter = unknown>(
  node: ViewPlanNode<Context>,
  source: SourceDefinition<AnyRecord, Adapter>,
  overrideOrder?: SourceOrder,
): SourcePlanNode<Context, Adapter> => {
  const relations = new Map<string, SourcePlanNode<Context, Adapter>>();

  for (const [field, relationNode] of node.relations) {
    const relation = source.relations?.[field];
    if (!relation) {
      continue;
    }

    const relationSource = resolveSourceReference(relation.source);
    relations.set(field, attachSourceNode(relationNode, relationSource, relation.orderBy));
  }

  return {
    ...node,
    orderBy: getSourceOrder(source, overrideOrder),
    relations,
    source,
  };
};

type PlanOptions<Item extends AnyRecord, Context, Adapter> = SourceInput & {
  ctx?: Context;
  orderBy?: SourceOrder;
  registry?: SourceRegistry<Context>;
  source: SourceDefinition<Item, Adapter>;
};

/** Builds a read plan from a source definition and the requested fields. */
export function createSourcePlan<Item extends AnyRecord, Context = unknown, Adapter = unknown>(
  options: PlanOptions<Item, Context, Adapter>,
  window?: ConnectionWindow,
) {
  const plan = buildSourcePlan(options, undefined, window);
  if (window && plan.root.references) {
    // Custom connection procedures expect the full array. Resolve the actual
    // lookahead IDs through the view without loading their related records.
    const resolve = plan.resolveMany;
    plan.resolveMany = async (items) => {
      if (items.length < window.take) {
        return resolve(items);
      }
      const page = selectPage(items, window, 'positioned').nodes;
      const backward = window.direction === 'backward';
      const extra = backward
        ? items.slice(0, items.length - page.length)
        : items.slice(page.length);
      const ids = buildSourcePlan({ ...options, select: ['id'] });
      const [rows, lookahead] = await Promise.all([resolve(page), ids.resolveMany(extra)]);
      return backward ? lookahead.concat(rows) : rows.concat(lookahead);
    };
  }
  return plan;
}

export function buildSourcePlan<Item extends AnyRecord, Context, Adapter>(
  options: PlanOptions<Item, Context, Adapter>,
  projection?: CursorProjection<Context>,
  window?: ConnectionWindow,
) {
  const { args, ctx, fieldFailure, orderBy, select, source } = options;
  const maxPageSize = pageLimit(options.maxPageSize, source.maxPageSize);
  const plan = createViewPlan<Item, Context>({
    args,
    ctx,
    fieldFailure,
    maxPageSize,
    nestedCursorApplied: source.nestedCursorApplied,
    projection,
    select,
    selectionArgs: options.selectionArgs,
    view: source.view,
  });
  const result: SourcePlan<Item, Context, Adapter> = {
    ...plan,
    root: attachSourceNode(plan.root, source, orderBy),
    source,
  };
  const { ownerLists, references } = plan.root;
  if (ownerLists || references) {
    // Adapter helpers close over the original registry. Resolve references in
    // the host's bound registry only for the matching viewer and adapter.
    const scope = options[referenceScope];
    const registry =
      scope?.graphRequest &&
      scope.graphRequest.original === options.registry &&
      Object.is(scope.ctx, ctx)
        ? (scope.registry as SourceRegistry<Context>)
        : options.registry;
    if (!registry) {
      throw new Error('fate: queryByOwner and reference require a source registry.');
    }
    const input = maxPageSize === options.maxPageSize ? options : { ...options, maxPageSize };
    const resolveMany = async (items: Array<AnyRecord>, page?: typeof window) => {
      const values =
        references &&
        (await resolveReferences(ctx as Context, input, registry, plan.root, items, projection));
      const rows = await plan.resolveMany(items, values);
      if (ownerLists) {
        await resolveOwnerLists(
          ctx as Context,
          input,
          registry,
          ownerLists,
          page ? selectPage(rows, page, 'positioned').nodes : rows,
        );
      }
      return rows;
    };
    result.resolveMany =
      window && !references ? (items) => resolveMany(items, window) : resolveMany;
    result.resolve = async (item) => (await resolveMany([item]))[0];
  }
  return result;
}

/** Plans the fields a related source needs to load for a nested selection. */
export function createNestedSourcePlan<
  Item extends AnyRecord,
  Context = unknown,
  Adapter = unknown,
>({
  ctx,
  field,
  input,
  registry,
  source,
}: {
  ctx?: Context;
  field: string;
  input: SourceInput;
  registry?: SourceRegistry<Context>;
  source: SourceDefinition<Item, Adapter>;
}) {
  return createSourcePlan({
    ...getNestedSourceInput(input, field),
    ctx,
    registry,
    source,
  });
}

const cursorEncoding = 'base64url';

export const encodeCursor = (orderBy: SourceOrder, item: Record<string, unknown>): string =>
  Buffer.from(JSON.stringify(orderBy.map((entry) => item[entry.field])), 'utf8').toString(
    cursorEncoding,
  );

export const decodeCursor = (cursor?: string): Array<unknown> | undefined => {
  if (!cursor) {
    return undefined;
  }

  return JSON.parse(Buffer.from(cursor, cursorEncoding).toString('utf8')) as Array<unknown>;
};

export type KeysetStep = {
  compare: {
    field: string;
    op: 'gt' | 'lt';
    value: unknown;
  };
  equals: Array<{
    field: string;
    value: unknown;
  }>;
};

export const createKeysetSteps = (
  orderBy: SourceOrder,
  values: Array<unknown>,
  direction: 'backward' | 'forward',
): Array<KeysetStep> =>
  orderBy.map((entry, index) => ({
    compare: {
      field: entry.field,
      op:
        (entry.direction === 'asc' && direction === 'forward') ||
        (entry.direction === 'desc' && direction === 'backward')
          ? 'gt'
          : 'lt',
      value: values[index],
    },
    equals: orderBy.slice(0, index).map((previous, previousIndex) => ({
      field: previous.field,
      value: values[previousIndex],
    })),
  }));

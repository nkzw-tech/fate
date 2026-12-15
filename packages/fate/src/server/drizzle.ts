/**
 * fate's Drizzle integration.
 *
 * @example
 * import { createDrizzleFate } from '@nkzw/fate/server/drizzle';
 *
 * @module @nkzw/fate/server/drizzle
 */

import {
  and,
  asc,
  desc,
  eq,
  createTableRelationsHelpers,
  extractTablesRelationalConfig,
  getTableColumns,
  gt,
  inArray,
  is,
  isTable,
  isNull,
  isNotNull,
  lt,
  lte,
  Many,
  normalizeRelation,
  or,
  sql,
} from 'drizzle-orm';
import type { AnyColumn, SQLWrapper, Table, TableRelationalConfig } from 'drizzle-orm';
import { PgColumn } from 'drizzle-orm/pg-core';
import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';
import { withConnection } from './connection.ts';
import type { ConnectionResult } from './connection.ts';
import { attachComputedState, isDataView, type DataView } from './dataView.ts';
import {
  createSourceRegistry,
  resolveSourceById,
  resolveSourceByIds,
  resolveSourceConnection,
  type SourceRegistry,
} from './executor.ts';
import { selectedSibling } from './fieldBatches.ts';
import {
  createQueryLimiter,
  runQuery as queryImmediately,
  type RunQuery,
} from './query-limiter.ts';
import {
  collectDataViewConfigs,
  createSourcePlan,
  createSourceDefinitions,
  getDataViewSourceConfig,
  type DataViewModule,
  type SourceConfig,
  type SourceInput,
  type SourcePlan,
  type SourcePlanNode,
  type SourceDefinition,
  type SourceRelation,
} from './source.ts';
import { bindViewProcedures } from './sourceRouter.ts';

type Source = SourceDefinition<AnyRecord, unknown>;
type Relation = SourceRelation<AnyRecord, unknown>;
type SourceTarget<Item extends AnyRecord = AnyRecord> =
  | DataView<Item>
  | SourceDefinition<Item, unknown>;
type ViewTarget<Item extends AnyRecord = AnyRecord> = DataView<Item>;
type ColumnMap = Record<string, AnyColumn>;
type DrizzleTable = Table;

type DrizzleDatabase = {
  select: (fields?: Record<string, unknown>) => any;
};

type DrizzleDatabaseInput<Context> = DrizzleDatabase | ((ctx: Context) => DrizzleDatabase);

export type DrizzleQueryExtra = {
  extraFields?: Array<string>;
  where?: SQLWrapper;
};

type DrizzleManyToManyColumns =
  | {
      foreignColumn: AnyColumn;
      localColumn: AnyColumn;
    }
  | {
      foreignColumn?: never;
      localColumn?: never;
    };

export type DrizzleManyToManyConfig = DrizzleManyToManyColumns & {
  columns?: ColumnMap;
  table: DrizzleTable;
};

export type DrizzleManyToManyInput = DrizzleManyToManyConfig | DrizzleTable;

export type DrizzleViewConfig<
  Item extends AnyRecord = AnyRecord,
  TTable extends DrizzleTable = DrizzleTable,
> = SourceConfig<Item, unknown> & {
  columns?: ColumnMap;
  manyToMany?: Record<string, DrizzleManyToManyInput>;
  table: TTable;
};

type DrizzleViewsInput = Array<DataView<AnyRecord> | DrizzleViewConfig<AnyRecord>> | DataViewModule;

type DrizzleSourceAdapterOptions<Context> = {
  db: DrizzleDatabaseInput<Context>;
  /** Enable grouped pagination on databases that support window functions. */
  nestedPaginationBatching?: boolean;
  nestedPaginationConcurrency?: number;
  schema?: Record<string, unknown>;
  views: DrizzleViewsInput;
};

type DrizzleSchemaMetadata = {
  fullSchema: Record<string, unknown>;
  schema: Record<string, TableRelationalConfig>;
  tableNamesMap: Record<string, string>;
};

export type DrizzleSourceAdapter<Context> = {
  fetchById: <Item extends AnyRecord = AnyRecord>({
    ctx,
    extra,
    id,
    plan,
  }: {
    ctx?: Context;
    extra?: DrizzleQueryExtra;
    id: string;
    plan: SourcePlan<Item, Context>;
  }) => Promise<Item | null>;
  fetchByIds: <Item extends AnyRecord = AnyRecord>({
    ctx,
    extra,
    ids,
    plan,
  }: {
    ctx?: Context;
    extra?: DrizzleQueryExtra;
    ids: Array<string>;
    plan: SourcePlan<Item, Context>;
  }) => Promise<Array<Item>>;
  fetchConnection: <Item extends AnyRecord = AnyRecord>({
    ctx,
    cursor,
    direction,
    extra,
    plan,
    take,
  }: {
    ctx?: Context;
    cursor?: string;
    direction: 'backward' | 'forward';
    extra?: DrizzleQueryExtra;
    plan: SourcePlan<Item, Context>;
    take: number;
  }) => Promise<Array<Item>>;
  getSource: <Item extends AnyRecord = AnyRecord>(
    target: SourceTarget<Item>,
  ) => SourceDefinition<Item, unknown>;
  registry: SourceRegistry<Context>;
  resolveById: <Item extends AnyRecord = AnyRecord>(options: {
    ctx: Context;
    extra?: DrizzleQueryExtra;
    id: string;
    input: SourceInput;
    view: ViewTarget<Item>;
  }) => Promise<AnyRecord | null>;
  resolveByIds: <Item extends AnyRecord = AnyRecord>(options: {
    ctx: Context;
    extra?: DrizzleQueryExtra;
    ids: Array<string>;
    input: SourceInput;
    view: ViewTarget<Item>;
  }) => Promise<Array<AnyRecord>>;
  resolveConnection: <Item extends AnyRecord = AnyRecord>(options: {
    ctx: Context;
    cursor?: string;
    direction: 'backward' | 'forward';
    extra?: DrizzleQueryExtra;
    input: SourceInput;
    skip?: number;
    take: number;
    view: ViewTarget<Item>;
  }) => Promise<Array<AnyRecord>>;
};

type ProcedureLike = {
  input: (schema: any) => {
    query: (resolver: (options: any) => unknown) => any;
  };
};

type RegisteredSourceConfig = DrizzleViewConfig<AnyRecord> & {
  columns: ColumnMap;
};

type RegisteredManyToManyConfig = {
  foreignColumn: AnyColumn;
  localColumn: AnyColumn;
  table: DrizzleTable;
};

type PaginationArgs = {
  after?: string;
  before?: string;
  first?: number;
  last?: number;
};

const resolveSource = (source: Source | (() => Source)): Source =>
  typeof source === 'function' ? source() : source;

const isSourceDefinition = <Item extends AnyRecord>(
  target: SourceTarget<Item>,
): target is SourceDefinition<Item, unknown> => 'view' in target && 'id' in target;

const getColumn = (columns: ColumnMap, field: string) => {
  const column = columns[field];
  if (!column) {
    throw new Error(`No Drizzle column registered for field ${field}.`);
  }
  return column;
};

const paginationArgs = (args?: Record<string, unknown>): PaginationArgs => ({
  after: typeof args?.after === 'string' ? args.after : undefined,
  before: typeof args?.before === 'string' ? args.before : undefined,
  first: typeof args?.first === 'number' ? args.first : undefined,
  last: typeof args?.last === 'number' ? args.last : undefined,
});

const hasPagination = (args?: Record<string, unknown>) => {
  const value = paginationArgs(args);
  return (
    value.after !== undefined ||
    value.before !== undefined ||
    value.first !== undefined ||
    value.last !== undefined
  );
};

const getConnectionDirection = (args?: Record<string, unknown>) =>
  args?.before !== undefined || typeof args?.last === 'number' ? 'backward' : 'forward';

const getConnectionSize = (fallback: number, args?: Record<string, unknown>) =>
  (typeof args?.first === 'number' ? args.first : undefined) ??
  (typeof args?.last === 'number' ? args.last : undefined) ??
  fallback;

const defaultNestedPaginationConcurrency = 10;

const getNestedPaginationConcurrency = (value: number | undefined) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.max(1, Math.floor(value))
    : defaultNestedPaginationConcurrency;

const mapWithConcurrency = async <Input, Output>(
  items: Array<Input>,
  concurrency: number,
  fn: (item: Input, index: number) => Promise<Output>,
): Promise<Array<Output>> => {
  if (items.length === 0) {
    return [];
  }

  const results = new Array<Output>(items.length);
  let nextIndex = 0;

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await fn(items[index]!, index);
    }
  });

  await Promise.all(workers);
  return results;
};

const buildConnection = <TNode extends { id: string | number }>({
  cursor,
  direction,
  items,
  pageSize,
}: {
  cursor?: string;
  direction: 'backward' | 'forward';
  items: Array<TNode>;
  pageSize: number;
}): ConnectionResult<TNode> => {
  const hasMore = items.length > pageSize;
  const limitedItems = direction === 'forward' ? items.slice(0, pageSize) : items.slice(-pageSize);
  const connectionItems = limitedItems.map((node) => ({
    cursor: String(node.id),
    node,
  }));
  const firstItem = connectionItems[0];
  const lastItem = connectionItems.at(-1);

  return {
    items: connectionItems,
    pagination: {
      hasNext: direction === 'backward' ? Boolean(cursor) : hasMore,
      hasPrevious: direction === 'backward' ? hasMore : Boolean(cursor),
      nextCursor: lastItem?.cursor,
      previousCursor: (direction === 'backward' ? hasMore : Boolean(cursor))
        ? firstItem?.cursor
        : undefined,
    },
  };
};

const mapByField = <T extends AnyRecord>(items: Array<T>, field: string) =>
  new Map(items.map((item) => [item[field], item]));

const compactKeys = (values: Array<unknown>) => [
  ...new Set(values.filter((value) => value !== null && value !== undefined)),
];

const reorderByIds = <T extends { id: string | number }>(ids: Array<string>, items: Array<T>) => {
  const itemsById = new Map(items.map((item) => [String(item.id), item]));
  return ids.flatMap((id) => {
    const item = itemsById.get(id);
    return item ? [item] : [];
  });
};

const addColumnField = (fields: Set<string>, field: string) => {
  if (!field || field === 'cursor') {
    return;
  }
  fields.add(field);
};

const getRequiredFields = (
  node: SourcePlanNode<any, any>,
  columns: ColumnMap,
  extraFields: Array<string>,
) => {
  const fields = new Set<string>(extraFields);
  addColumnField(fields, node.source.id);

  for (const field of node.selectedFields) {
    addColumnField(fields, field);
  }

  for (const order of node.orderBy) {
    addColumnField(fields, order.field);
  }

  for (const [field, computed] of node.computeds) {
    for (const selection of Object.values(computed.select ?? {})) {
      if (selection.kind === 'field') {
        const dependency = selection.path.split('.', 1)[0];
        if (
          !node.referenceFields?.has(dependency) &&
          (Object.hasOwn(columns, dependency) || !selectedSibling(node, field, dependency))
        ) {
          addColumnField(fields, dependency);
        }
      }
    }
  }

  for (const [field] of node.relations) {
    const sourceRelation = node.source.relations?.[field];
    if (sourceRelation) {
      addColumnField(fields, sourceRelation.localKey);
    }
  }

  return fields;
};

const compareColumn = (
  direction: 'backward' | 'forward',
  naturalDirection: 'asc' | 'desc',
  column: AnyColumn,
  value: unknown,
) => {
  const ascending =
    direction === 'forward' ? naturalDirection === 'asc' : naturalDirection === 'desc';
  // PostgreSQL sorts nulls last in ascending order; SQLite and MySQL sort them first.
  const nullsFirst = ascending !== is(column, PgColumn);
  if (value === null) {
    return nullsFirst ? isNotNull(column) : sql`false`;
  }
  const compare = ascending ? gt(column, value) : lt(column, value);
  return column.notNull || nullsFirst ? compare : or(compare, isNull(column));
};

const buildCursorWhere = ({
  columns,
  cursorValues,
  direction,
  node,
}: {
  columns: ColumnMap;
  cursorValues: Record<string, unknown>;
  direction: 'backward' | 'forward';
  node: SourcePlanNode<any, any>;
}) => {
  const branches = node.orderBy.map((entry, index) => {
    const column = getColumn(columns, entry.field);
    const compare = compareColumn(direction, entry.direction, column, cursorValues[entry.field]);
    const equalities = node.orderBy.slice(0, index).map(({ field }) => {
      const previous = getColumn(columns, field);
      const value = cursorValues[field];
      return value === null ? isNull(previous) : eq(previous, value);
    });

    return equalities.length ? and(...equalities, compare) : compare;
  });

  return branches.length === 1 ? branches[0] : or(...branches);
};

const getQueryOrder = (
  direction: 'backward' | 'forward',
  node: SourcePlanNode<any, any>,
  columns: ColumnMap,
) =>
  node.orderBy.map((entry) => {
    const column = getColumn(columns, entry.field);
    return direction === 'forward'
      ? entry.direction === 'asc'
        ? asc(column)
        : desc(column)
      : entry.direction === 'asc'
        ? desc(column)
        : asc(column);
  });

const isSQLWrapper = (value: unknown): value is SQLWrapper =>
  isRecord(value) && typeof value.getSQL === 'function';

const whereFromCountSelection = (columns: ColumnMap, where?: unknown) => {
  if (!where) {
    return undefined;
  }

  if (typeof where === 'function') {
    return (where as (columns: ColumnMap) => SQLWrapper | undefined)(columns);
  }

  if (isSQLWrapper(where)) {
    return where;
  }

  if (Object.keys(where).length === 0) {
    return undefined;
  }

  const conditions = Object.entries(where as AnyRecord).map(([field, value]) =>
    eq(getColumn(columns, field), value),
  );
  return conditions.length === 1 ? conditions[0] : and(...conditions);
};

const toRegisteredConfig = (config: DrizzleViewConfig<AnyRecord>): RegisteredSourceConfig => ({
  ...config,
  columns: config.columns ?? getTableColumns(config.table),
});

const lowerFirst = (value: string) => `${value.slice(0, 1).toLowerCase()}${value.slice(1)}`;

const getColumnKey = (columns: ColumnMap, column: AnyColumn): string => {
  const entry = Object.entries(columns).find(([, candidate]) => candidate === column);

  if (!entry) {
    throw new Error(`Unable to resolve Drizzle column ${column.name}.`);
  }

  return entry[0];
};

const includesColumn = (columns: ColumnMap, column: AnyColumn) =>
  Object.values(columns).includes(column);

const getDrizzleSchemaMetadata = <Context>({
  db,
  schema,
}: {
  db: DrizzleDatabaseInput<Context>;
  schema?: Record<string, unknown>;
}): DrizzleSchemaMetadata | undefined => {
  if (schema) {
    const extracted = extractTablesRelationalConfig(schema, createTableRelationsHelpers);
    return {
      fullSchema: schema,
      schema: extracted.tables,
      tableNamesMap: extracted.tableNamesMap,
    };
  }

  if (typeof db === 'function') {
    return undefined;
  }

  const metadata = (db as DrizzleDatabase & { _?: Partial<DrizzleSchemaMetadata> })._;
  return metadata?.schema && metadata.fullSchema && metadata.tableNamesMap
    ? {
        fullSchema: metadata.fullSchema,
        schema: metadata.schema,
        tableNamesMap: metadata.tableNamesMap,
      }
    : undefined;
};

const getTableConfig = ({
  config,
  metadata,
}: {
  config: DrizzleViewConfig<AnyRecord>;
  metadata: DrizzleSchemaMetadata;
}): TableRelationalConfig => {
  const entry = Object.entries(metadata.fullSchema).find(([, table]) => table === config.table);

  if (!entry) {
    throw new Error(`No Drizzle schema metadata found for ${config.view.typeName}.`);
  }

  const tableConfig = metadata.schema[entry[0]];
  if (!tableConfig) {
    throw new Error(`No Drizzle relational config found for ${config.view.typeName}.`);
  }

  return tableConfig;
};

const getTableForView = (
  view: DataView<AnyRecord>,
  metadata: DrizzleSchemaMetadata,
): DrizzleTable => {
  const directTable = metadata.fullSchema[lowerFirst(view.typeName)];
  if (isTable(directTable)) {
    return directTable;
  }

  const tableConfig = Object.values(metadata.schema).find(
    (config) =>
      config.tsName === lowerFirst(view.typeName) ||
      config.dbName === view.typeName ||
      lowerFirst(config.dbName) === lowerFirst(view.typeName),
  );

  if (tableConfig) {
    const table = metadata.fullSchema[tableConfig.tsName];
    if (isTable(table)) {
      return table;
    }
  }

  throw new Error(`No Drizzle table found for view ${view.typeName}.`);
};

const isDrizzleViewConfig = (value: unknown): value is DrizzleViewConfig<AnyRecord> =>
  isRecord(value) && isDataView(value.view) && isTable(value.table);

const createDrizzleViewConfigs = ({
  metadata,
  views,
}: {
  metadata?: DrizzleSchemaMetadata;
  views: DrizzleViewsInput;
}): Array<DrizzleViewConfig<AnyRecord>> => {
  if (Array.isArray(views)) {
    return views.map((view) => {
      if (isDrizzleViewConfig(view)) {
        return view;
      }

      if (!isDataView(view)) {
        throw new Error(`Expected a data view or Drizzle view config.`);
      }

      if (!metadata) {
        throw new Error(
          `Drizzle table for ${view.typeName} could not be inferred. Pass 'schema' to createDrizzleFate or use an explicit view config.`,
        );
      }

      const config = getDataViewSourceConfig(view);

      return {
        ...config,
        table: getTableForView(config.view, metadata),
      };
    });
  }

  if (!metadata) {
    throw new Error(
      `Drizzle tables could not be inferred. Pass 'schema' to createDrizzleFate or use explicit view configs.`,
    );
  }

  return collectDataViewConfigs(views).map((config) => ({
    ...config,
    table: getTableForView(config.view, metadata),
  }));
};

const inferDirectRelation = ({
  field,
  metadata,
  sourceConfig,
  targetConfig,
}: {
  field: string;
  metadata: DrizzleSchemaMetadata;
  sourceConfig: DrizzleViewConfig<AnyRecord>;
  targetConfig: DrizzleViewConfig<AnyRecord>;
}) => {
  const sourceTableConfig = getTableConfig({ config: sourceConfig, metadata });
  const targetTableConfig = getTableConfig({ config: targetConfig, metadata });
  const relation = sourceTableConfig.relations[field];

  if (!relation) {
    return null;
  }

  const normalized = normalizeRelation(metadata.schema, metadata.tableNamesMap, relation);

  return {
    foreignKey: getColumnKey(targetTableConfig.columns, normalized.references[0] as AnyColumn),
    localKey: getColumnKey(sourceTableConfig.columns, normalized.fields[0] as AnyColumn),
  };
};

const getComputedCountRelations = (view: DataView<AnyRecord>): Set<string> => {
  const relations = new Set<string>();

  for (const field of Object.values(view.fields)) {
    if (!isRecord(field) || field.kind !== 'computed' || !isRecord(field.select)) {
      continue;
    }

    for (const selection of Object.values(field.select)) {
      if (
        isRecord(selection) &&
        selection.kind === 'count' &&
        typeof selection.relation === 'string'
      ) {
        relations.add(selection.relation);
      }
    }
  }

  return relations;
};

const getTableConfigIfAvailable = ({
  config,
  metadata,
}: {
  config: DrizzleViewConfig<AnyRecord>;
  metadata: DrizzleSchemaMetadata;
}): TableRelationalConfig | null => {
  try {
    return getTableConfig({ config, metadata });
  } catch {
    return null;
  }
};

const inferHiddenCountRelation = ({
  field,
  metadata,
  sourceConfig,
  viewConfigs,
}: {
  field: string;
  metadata: DrizzleSchemaMetadata;
  sourceConfig: DrizzleViewConfig<AnyRecord>;
  viewConfigs: Array<DrizzleViewConfig<AnyRecord>>;
}) => {
  const sourceTableConfig = getTableConfigIfAvailable({ config: sourceConfig, metadata });
  const relation = sourceTableConfig?.relations[field];

  if (!sourceTableConfig || !relation || !is(relation, Many)) {
    return null;
  }

  const normalized = normalizeRelation(metadata.schema, metadata.tableNamesMap, relation);
  const localColumn = normalized.fields[0] as AnyColumn | undefined;
  const foreignColumn = normalized.references[0] as AnyColumn | undefined;

  if (!localColumn || !foreignColumn) {
    return null;
  }

  for (const [index, targetConfig] of viewConfigs.entries()) {
    const targetTableConfig = getTableConfigIfAvailable({ config: targetConfig, metadata });

    if (!targetTableConfig || !includesColumn(targetTableConfig.columns, foreignColumn)) {
      continue;
    }

    return {
      index,
      relation: {
        foreignKey: getColumnKey(targetTableConfig.columns, foreignColumn),
        localKey: getColumnKey(sourceTableConfig.columns, localColumn),
      },
    };
  }

  return null;
};

const inferManyToManyRelation = ({
  field,
  metadata,
  sourceConfig,
  targetConfig,
}: {
  field: string;
  metadata: DrizzleSchemaMetadata;
  sourceConfig: DrizzleViewConfig<AnyRecord>;
  targetConfig: DrizzleViewConfig<AnyRecord>;
}) => {
  const sourceTableConfig = getTableConfig({ config: sourceConfig, metadata });
  const targetTableConfig = getTableConfig({ config: targetConfig, metadata });

  for (const joinTableConfig of Object.values(metadata.schema)) {
    if (joinTableConfig === sourceTableConfig || joinTableConfig === targetTableConfig) {
      continue;
    }

    let sourceJoin: { field: AnyColumn; reference: AnyColumn } | null = null;
    let targetJoin: { field: AnyColumn; reference: AnyColumn } | null = null;

    for (const relation of Object.values(joinTableConfig.relations)) {
      let normalized;
      try {
        normalized = normalizeRelation(metadata.schema, metadata.tableNamesMap, relation);
      } catch {
        continue;
      }
      const fieldColumn = normalized.fields[0] as AnyColumn | undefined;
      const referenceColumn = normalized.references[0] as AnyColumn | undefined;

      if (!fieldColumn || !referenceColumn) {
        continue;
      }

      if (includesColumn(sourceTableConfig.columns, referenceColumn)) {
        sourceJoin = { field: fieldColumn, reference: referenceColumn };
      } else if (includesColumn(targetTableConfig.columns, referenceColumn)) {
        targetJoin = { field: fieldColumn, reference: referenceColumn };
      }
    }

    if (!sourceJoin || !targetJoin) {
      continue;
    }

    const joinTable = metadata.fullSchema[joinTableConfig.tsName];
    if (!isTable(joinTable)) {
      continue;
    }

    sourceConfig.manyToMany = {
      ...sourceConfig.manyToMany,
      [field]: sourceConfig.manyToMany?.[field] ?? joinTable,
    };

    return {
      foreignKey: getColumnKey(targetTableConfig.columns, targetJoin.reference),
      localKey: getColumnKey(sourceTableConfig.columns, sourceJoin.reference),
      through: {
        foreignKey: getColumnKey(joinTableConfig.columns, targetJoin.field),
        localKey: getColumnKey(joinTableConfig.columns, sourceJoin.field),
      },
    };
  }

  return null;
};

const resolveManyToManyConfig = ({
  field,
  source,
  sourceRelation,
  through: throughInput,
}: {
  field: string;
  source: Source;
  sourceRelation: Relation;
  through: DrizzleManyToManyInput;
}): RegisteredManyToManyConfig => {
  const through = isTable(throughInput) ? { table: throughInput } : throughInput;

  if (through.localColumn && through.foreignColumn) {
    return {
      foreignColumn: through.foreignColumn,
      localColumn: through.localColumn,
      table: through.table,
    };
  }

  if (!sourceRelation.through) {
    throw new Error(
      `Drizzle many-to-many relation ${source.view.typeName}.${field} requires source relation 'through' keys or explicit join columns.`,
    );
  }

  const throughColumns = through.columns ?? getTableColumns(through.table);

  return {
    foreignColumn: getColumn(throughColumns, sourceRelation.through.foreignKey),
    localColumn: getColumn(throughColumns, sourceRelation.through.localKey),
    table: through.table,
  };
};

export function createDrizzleSourceAdapter<Context>({
  db,
  nestedPaginationBatching = false,
  nestedPaginationConcurrency,
  schema,
  views,
}: DrizzleSourceAdapterOptions<Context>): DrizzleSourceAdapter<Context> {
  const nestedPaginationLimit = getNestedPaginationConcurrency(nestedPaginationConcurrency);
  const metadata = getDrizzleSchemaMetadata({ db, schema });
  const viewConfigs = createDrizzleViewConfigs({ metadata, views }).map((config) => ({
    ...config,
    manyToMany: config.manyToMany ? { ...config.manyToMany } : undefined,
    relations: config.relations ? { ...config.relations } : undefined,
  }));
  const configsByView = new Map<DataView<AnyRecord>, DrizzleViewConfig<AnyRecord>>(
    viewConfigs.map((config) => [config.view, config]),
  );
  const configsByFields = new Map<DataView<AnyRecord>['fields'], DrizzleViewConfig<AnyRecord>>(
    viewConfigs.map((config) => [config.view.fields, config]),
  );
  const sourceDefinitions = createSourceDefinitions(viewConfigs, {
    resolveRelation: ({ config, field, kind, target }) => {
      if (!metadata) {
        return undefined;
      }

      const targetConfig =
        configsByView.get(target.view) ?? configsByFields.get(target.view.fields);
      if (!targetConfig) {
        return undefined;
      }

      return (
        inferDirectRelation({
          field,
          metadata,
          sourceConfig: config as DrizzleViewConfig<AnyRecord>,
          targetConfig,
        }) ??
        (kind === 'many'
          ? inferManyToManyRelation({
              field,
              metadata,
              sourceConfig: config as DrizzleViewConfig<AnyRecord>,
              targetConfig,
            })
          : undefined) ??
        undefined
      );
    },
  });

  if (metadata) {
    for (const [index, config] of viewConfigs.entries()) {
      const source = sourceDefinitions[index] as Source;

      for (const field of getComputedCountRelations(config.view)) {
        if (source.relations?.[field]) {
          continue;
        }

        const hidden = inferHiddenCountRelation({
          field,
          metadata,
          sourceConfig: config,
          viewConfigs,
        });
        const targetSource = hidden && (sourceDefinitions[hidden.index] as Source | undefined);

        if (!hidden || !targetSource) {
          continue;
        }

        source.relations = {
          ...source.relations,
          [field]: {
            ...hidden.relation,
            kind: 'many',
            source: targetSource,
          },
        };
      }
    }
  }

  const sourcesByView = new Map<DataView<AnyRecord>, Source>(
    sourceDefinitions.map((source) => [source.view, source]),
  );
  const sourcesByFields = new Map<DataView<AnyRecord>['fields'], Source>(
    sourceDefinitions.map((source) => [source.view.fields, source]),
  );
  const sourceConfigs = new Map<Source, RegisteredSourceConfig>(
    viewConfigs.map((config, index) => [
      sourceDefinitions[index] as Source,
      {
        ...toRegisteredConfig(config),
        source: sourceDefinitions[index] as Source,
      },
    ]),
  );

  const getSource = <Item extends AnyRecord = AnyRecord>(
    target: SourceTarget<Item>,
  ): SourceDefinition<Item, unknown> => {
    if (isSourceDefinition(target)) {
      return target;
    }

    const source = sourcesByView.get(target) ?? sourcesByFields.get(target.fields);
    if (!source) {
      throw new Error(`No source registered for view ${target.typeName}.`);
    }
    return source as SourceDefinition<Item, unknown>;
  };

  const getSourceConfig = (source: Source): RegisteredSourceConfig => {
    const config = sourceConfigs.get(source);
    if (!config) {
      throw new Error(`No Drizzle table registered for source ${source.view.typeName}.`);
    }
    return config;
  };

  const getDb = (ctx?: Context) => {
    if (typeof db === 'function') {
      return db(ctx as Context);
    }

    return db;
  };

  const buildSelection = (node: SourcePlanNode<any, any>, extraFields: Array<string> = []) => {
    const config = getSourceConfig(node.source);
    const selection: Record<string, any> = {};

    for (const field of getRequiredFields(node, config.columns, extraFields)) {
      selection[field] = getColumn(config.columns, field);
    }

    return selection;
  };

  const queryRows = async ({
    ctx,
    extraFields,
    node,
    runQuery = queryImmediately,
    where,
  }: {
    ctx?: Context;
    extraFields?: Array<string>;
    node: SourcePlanNode<any, any>;
    runQuery?: RunQuery;
    where?: any;
  }) => {
    const config = getSourceConfig(node.source);
    return (await runQuery(() =>
      getDb(ctx)
        .select(buildSelection(node, extraFields))
        .from(config.table)
        .where(where)
        .orderBy(...getQueryOrder('forward', node, config.columns)),
    )) as Array<AnyRecord>;
  };

  const queryNodePage = async ({
    baseWhere,
    ctx,
    cursor,
    direction,
    node,
    runQuery = queryImmediately,
    take,
  }: {
    baseWhere?: any;
    ctx?: Context;
    cursor?: string;
    direction: 'backward' | 'forward';
    node: SourcePlanNode<any, any>;
    runQuery?: RunQuery;
    take: number;
  }) => {
    const config = getSourceConfig(node.source);
    const currentDb = getDb(ctx);
    let whereClause = baseWhere;

    if (cursor) {
      const cursorSelection = Object.fromEntries(
        node.orderBy.map((entry) => [entry.field, getColumn(config.columns, entry.field)]),
      );
      const [cursorRow] = await runQuery(() =>
        currentDb
          .select(cursorSelection)
          .from(config.table)
          .where(
            baseWhere
              ? and(baseWhere, eq(getColumn(config.columns, node.source.id), cursor))
              : eq(getColumn(config.columns, node.source.id), cursor),
          )
          .limit(1),
      );

      if (cursorRow) {
        const cursorWhere = buildCursorWhere({
          columns: config.columns,
          cursorValues: cursorRow,
          direction,
          node,
        });
        whereClause = whereClause ? and(whereClause, cursorWhere) : cursorWhere;
      }
    }

    const rows = (await runQuery(() =>
      currentDb
        .select(buildSelection(node))
        .from(config.table)
        .where(whereClause)
        .orderBy(...getQueryOrder(direction, node, config.columns))
        .limit(take),
    )) as Array<AnyRecord>;
    return direction === 'backward' ? rows.reverse() : rows;
  };

  const attachComputedCounts = async (
    items: Array<AnyRecord>,
    node: SourcePlanNode<any, any>,
    ctx: Context | undefined,
    runQuery: RunQuery,
  ) => {
    if (items.length === 0) {
      return;
    }

    for (const [field, computed] of node.computeds) {
      if (!computed.select) {
        continue;
      }

      for (const [selectionName, selection] of Object.entries(computed.select)) {
        if (selection.kind !== 'count') {
          continue;
        }

        const sourceRelation = node.source.relations?.[selection.relation];
        if (
          !sourceRelation ||
          (sourceRelation.kind !== 'many' && sourceRelation.kind !== 'manyToMany')
        ) {
          throw new Error(
            `Computed count ${node.source.view.typeName}.${field} requires a collection relation named ${selection.relation}.`,
          );
        }

        const parentKeys = compactKeys(items.map((item) => item[sourceRelation.localKey]));
        if (parentKeys.length === 0) {
          continue;
        }
        const childSource = resolveSource(sourceRelation.source);
        const childConfig = getSourceConfig(childSource);
        let rows: Array<AnyRecord>;

        if (sourceRelation.kind === 'manyToMany') {
          const parentConfig = getSourceConfig(node.source);
          const throughConfig = parentConfig.manyToMany?.[selection.relation];

          if (!throughConfig) {
            throw new Error(
              `No Drizzle many-to-many table registered for ${node.source.view.typeName}.${selection.relation}.`,
            );
          }

          const through = resolveManyToManyConfig({
            field: selection.relation,
            source: node.source,
            sourceRelation,
            through: throughConfig,
          });

          rows = (await runQuery(() =>
            getDb(ctx)
              .select({
                count: sql<number>`count(*)`.mapWith(Number),
                parentKey: through.localColumn,
              })
              .from(through.table)
              .innerJoin(
                childConfig.table,
                eq(
                  through.foreignColumn,
                  getColumn(childConfig.columns, sourceRelation.foreignKey),
                ),
              )
              .where(
                and(
                  inArray(through.localColumn, parentKeys),
                  whereFromCountSelection(childConfig.columns, selection.where),
                ),
              )
              .groupBy(through.localColumn),
          )) as Array<AnyRecord>;
        } else {
          const parentKeyColumn = getColumn(childConfig.columns, sourceRelation.foreignKey);
          rows = (await runQuery(() =>
            getDb(ctx)
              .select({
                count: sql<number>`count(*)`.mapWith(Number),
                parentKey: parentKeyColumn,
              })
              .from(childConfig.table)
              .where(
                and(
                  inArray(parentKeyColumn, parentKeys),
                  whereFromCountSelection(childConfig.columns, selection.where),
                ),
              )
              .groupBy(parentKeyColumn),
          )) as Array<AnyRecord>;
        }

        const counts = new Map(rows.map((row: AnyRecord) => [row.parentKey, row.count]));

        for (const item of items) {
          attachComputedState(item, field, {
            [selectionName]: counts.get(item[sourceRelation.localKey]) ?? 0,
          });
        }
      }
    }
  };

  const fetchManyRelation = async ({
    ctx,
    items,
    relationNode,
    runQuery,
    sourceRelation,
  }: {
    ctx?: Context;
    items: Array<AnyRecord>;
    relationNode: SourcePlanNode<any, any>;
    runQuery: RunQuery;
    sourceRelation: Relation;
  }) => {
    const childSource = resolveSource(sourceRelation.source);
    const childConfig = getSourceConfig(childSource);
    const parentKeys = compactKeys(items.map((item) => item[sourceRelation.localKey]));

    if (parentKeys.length === 0) {
      return new Map<unknown, Array<AnyRecord>>();
    }

    const rows = await queryRows({
      ctx,
      extraFields: [sourceRelation.foreignKey],
      node: relationNode,
      runQuery,
      where: inArray(getColumn(childConfig.columns, sourceRelation.foreignKey), parentKeys),
    });
    const hydrated = await hydrateRows(rows, relationNode, ctx, runQuery);
    const byParentKey = new Map<unknown, Array<AnyRecord>>();

    for (const item of hydrated) {
      const key = item[sourceRelation.foreignKey];
      const entries = byParentKey.get(key) ?? [];
      entries.push(item);
      byParentKey.set(key, entries);
    }

    return byParentKey;
  };

  const fetchManyConnection = async (
    parentKey: unknown,
    relationNode: SourcePlanNode<any, any>,
    sourceRelation: Relation,
    ctx: Context | undefined,
    runQuery: RunQuery,
  ): Promise<ConnectionResult<AnyRecord>> => {
    const childConfig = getSourceConfig(resolveSource(sourceRelation.source));
    const args = paginationArgs(relationNode.args);
    const direction = getConnectionDirection(args);
    const pageSize = getConnectionSize(20, args);
    const cursor = direction === 'forward' ? args.after : args.before;

    if (parentKey === null || parentKey === undefined) {
      return buildConnection({
        cursor,
        direction,
        items: [],
        pageSize,
      });
    }

    const rows = await queryNodePage({
      baseWhere: eq(getColumn(childConfig.columns, sourceRelation.foreignKey), parentKey),
      ctx,
      cursor,
      direction,
      node: relationNode,
      runQuery,
      take: pageSize + 1,
    });
    const hydrated = await hydrateRows(rows, relationNode, ctx, runQuery);
    return buildConnection({
      cursor,
      direction,
      items: hydrated as Array<AnyRecord & { id: string | number }>,
      pageSize,
    });
  };

  const queryManyToManyPage = async ({
    ctx,
    cursor,
    direction,
    node,
    parentKey,
    runQuery = queryImmediately,
    sourceRelation,
    take,
    through,
  }: {
    ctx?: Context;
    cursor?: string;
    direction: 'backward' | 'forward';
    node: SourcePlanNode<any, any>;
    parentKey: unknown;
    runQuery?: RunQuery;
    sourceRelation: Relation;
    take: number;
    through: RegisteredManyToManyConfig;
  }) => {
    const childConfig = getSourceConfig(resolveSource(sourceRelation.source));
    const currentDb = getDb(ctx);
    let whereClause: any = eq(through.localColumn, parentKey);

    if (cursor) {
      const cursorSelection = Object.fromEntries(
        node.orderBy.map((entry) => [entry.field, getColumn(childConfig.columns, entry.field)]),
      );
      const [cursorRow] = await runQuery(() =>
        currentDb
          .select(cursorSelection)
          .from(through.table)
          .innerJoin(
            childConfig.table,
            eq(through.foreignColumn, getColumn(childConfig.columns, sourceRelation.foreignKey)),
          )
          .where(
            and(
              eq(through.localColumn, parentKey),
              eq(getColumn(childConfig.columns, node.source.id), cursor),
            ),
          )
          .limit(1),
      );

      if (cursorRow) {
        whereClause = and(
          whereClause,
          buildCursorWhere({
            columns: childConfig.columns,
            cursorValues: cursorRow,
            direction,
            node,
          }),
        );
      }
    }

    const rows = (await runQuery(() =>
      currentDb
        .select({
          ...buildSelection(node),
          parentKey: through.localColumn,
        })
        .from(through.table)
        .innerJoin(
          childConfig.table,
          eq(through.foreignColumn, getColumn(childConfig.columns, sourceRelation.foreignKey)),
        )
        .where(whereClause)
        .orderBy(...getQueryOrder(direction, node, childConfig.columns))
        .limit(take),
    )) as Array<AnyRecord & { parentKey: unknown }>;

    return direction === 'backward' ? rows.reverse() : rows;
  };

  const fetchManyToManyConnection = async (
    parentKey: unknown,
    relationNode: SourcePlanNode<any, any>,
    sourceRelation: Relation,
    through: RegisteredManyToManyConfig,
    ctx: Context | undefined,
    runQuery: RunQuery,
  ): Promise<ConnectionResult<AnyRecord>> => {
    const args = paginationArgs(relationNode.args);
    const direction = getConnectionDirection(args);
    const pageSize = getConnectionSize(20, args);
    const cursor = direction === 'forward' ? args.after : args.before;

    if (parentKey === null || parentKey === undefined) {
      return buildConnection({
        cursor,
        direction,
        items: [],
        pageSize,
      });
    }

    const rows = await queryManyToManyPage({
      ctx,
      cursor,
      direction,
      node: relationNode,
      parentKey,
      runQuery,
      sourceRelation,
      take: pageSize + 1,
      through,
    });
    const hydrated = await hydrateRows(rows, relationNode, ctx, runQuery);
    return buildConnection({
      cursor,
      direction,
      items: hydrated as Array<AnyRecord & { id: string | number }>,
      pageSize,
    });
  };

  const fetchManyToManyRelation = async ({
    ctx,
    items,
    node,
    relationField,
    relationNode,
    runQuery,
    sourceRelation,
  }: {
    ctx?: Context;
    items: Array<AnyRecord>;
    node: SourcePlanNode<any, any>;
    relationField: string;
    relationNode: SourcePlanNode<any, any>;
    runQuery: RunQuery;
    sourceRelation: Relation;
  }) => {
    const parentConfig = getSourceConfig(node.source);
    const childConfig = getSourceConfig(resolveSource(sourceRelation.source));
    const throughConfig = parentConfig.manyToMany?.[relationField];

    if (!throughConfig) {
      throw new Error(
        `No Drizzle many-to-many table registered for ${node.source.view.typeName}.${relationField}.`,
      );
    }
    const through = resolveManyToManyConfig({
      field: relationField,
      source: node.source,
      sourceRelation,
      through: throughConfig,
    });

    const parentKeys = compactKeys(items.map((item) => item[sourceRelation.localKey]));
    if (parentKeys.length === 0) {
      return new Map<unknown, Array<AnyRecord>>();
    }

    const rows = (await runQuery(() =>
      getDb(ctx)
        .select({
          ...buildSelection(relationNode),
          parentKey: through.localColumn,
        })
        .from(through.table)
        .innerJoin(
          childConfig.table,
          eq(through.foreignColumn, getColumn(childConfig.columns, sourceRelation.foreignKey)),
        )
        .where(inArray(through.localColumn, parentKeys))
        .orderBy(...getQueryOrder('forward', relationNode, childConfig.columns)),
    )) as Array<AnyRecord & { parentKey: unknown }>;
    const hydrated = await hydrateRows(rows, relationNode, ctx, runQuery);
    const byParentKey = new Map<unknown, Array<AnyRecord>>();

    for (const item of hydrated) {
      const entries = byParentKey.get(item.parentKey) ?? [];
      entries.push(item);
      byParentKey.set(item.parentKey, entries);
    }

    return byParentKey;
  };

  const fetchBatchedConnections = async (
    items: Array<AnyRecord>,
    node: SourcePlanNode<any, any>,
    relation: Relation,
    ctx: Context | undefined,
    runQuery: RunQuery,
    through?: RegisteredManyToManyConfig,
  ): Promise<Map<unknown, ConnectionResult<AnyRecord>> | undefined> => {
    if (!nestedPaginationBatching) {
      return undefined;
    }
    const keys = compactKeys(items.map((item) => item[relation.localKey]));
    // Drivers can decode equal SQL keys into distinct objects, such as Dates.
    // Let the database match those keys in the per-parent queries.
    if (keys.length < 2 || keys.some((key) => typeof key === 'object')) {
      return undefined;
    }
    const config = getSourceConfig(resolveSource(relation.source));
    const currentDb = getDb(ctx);
    const parentColumn = through?.localColumn ?? getColumn(config.columns, relation.foreignKey);
    const selection = buildSelection(node);
    // Keep result mapping keys distinct from the metadata keys.
    let parentField = '__fate_parent';
    while (Object.hasOwn(config.columns, parentField)) {
      parentField += '_';
    }
    let rankField = '__fate_rank';
    while (Object.hasOwn(config.columns, rankField)) {
      rankField += '_';
    }
    // Give every projected SQL column a distinct name. Drizzle's result keys
    // can differ from physical column names and do not disambiguate a subquery.
    const rankedFields = Object.fromEntries(
      Object.entries(selection).map(([field, column], index) => [
        field,
        sql`${column}`.mapWith(column).as(`__fate_column_${index}`),
      ]),
    );
    const parent = sql`${parentColumn}`.mapWith(parentColumn).as('__fate_parent');
    const args = paginationArgs(node.args);
    const direction = getConnectionDirection(args);
    const pageSize = getConnectionSize(20, args);
    const cursor = direction === 'forward' ? args.after : args.before;
    const from = (fields: Record<string, unknown>) => {
      const query = currentDb.select(fields).from(through?.table ?? config.table);
      return through
        ? query.innerJoin(
            config.table,
            eq(through.foreignColumn, getColumn(config.columns, relation.foreignKey)),
          )
        : query;
    };
    const rank =
      sql<number>`row_number() over (partition by ${parentColumn} order by ${sql.join(getQueryOrder(direction, node, config.columns), sql`, `)})`.as(
        '__fate_rank',
      );
    // Custom query builders that implement the original adapter surface can opt out.
    const projection = { ...rankedFields, [parentField]: parent, [rankField]: rank };
    if (typeof from(projection).as !== 'function') {
      return undefined;
    }
    const result = new Map<unknown, ConnectionResult<AnyRecord>>();
    // Bound both IN lists and lexicographic cursor predicates for SQLite bind limits.
    const orderSize = node.orderBy.length;
    const batchSize = Math.max(
      1,
      Math.min(
        128,
        Math.floor(500 / (cursor ? (orderSize * (orderSize + 1)) / 2 + orderSize + 1 : 1)),
      ),
    );
    for (let offset = 0; offset < keys.length; offset += batchSize) {
      const parents = keys.slice(offset, offset + batchSize);
      const parentKeys = new Set<unknown>(parents);
      let where = inArray(parentColumn, parents);
      if (cursor) {
        const cursorSelection = Object.fromEntries(
          node.orderBy.map((entry) => [entry.field, getColumn(config.columns, entry.field)]),
        );
        const cursorRows = (await runQuery(() =>
          from({ ...cursorSelection, [parentField]: parent }).where(
            and(where, eq(getColumn(config.columns, node.source.id), cursor)),
          ),
        )) as Array<AnyRecord>;
        if (cursorRows.some((row) => !parentKeys.has(row[parentField]))) {
          return undefined;
        }
        const byParent = new Map(cursorRows.map((row) => [row[parentField], row]));
        where = or(
          ...parents.map((key) => {
            const row = byParent.get(key);
            // A cursor absent from this parent's relation has the same first-page semantics as the single-parent path.
            return and(
              eq(parentColumn, key),
              row
                ? buildCursorWhere({ columns: config.columns, cursorValues: row, direction, node })
                : undefined,
            );
          }),
        )!;
      }
      const ranked = from(projection).where(where).as('__fate_page');
      const rows = (await runQuery(() =>
        currentDb
          .select()
          .from(ranked)
          .where(lte(ranked[rankField], pageSize + 1))
          .orderBy(asc(ranked[rankField])),
      )) as Array<AnyRecord>;
      const owners = rows.map((row) => row[parentField]);
      // A database can match keys that JavaScript compares differently, for
      // example when the relation uses a case-insensitive collation.
      if (owners.some((owner) => !parentKeys.has(owner))) {
        return undefined;
      }
      const children = rows.map((row) => {
        const child = { ...row };
        if (through) {
          child.parentKey = row[parentField];
        }
        delete child[parentField];
        delete child[rankField];
        return child;
      });
      const hydrated = await hydrateRows(children, node, ctx, runQuery);
      const groups = new Map<unknown, Array<AnyRecord>>();
      hydrated.forEach((child, index) => {
        const key = owners[index];
        let group = groups.get(key);
        if (!group) {
          group = [];
          groups.set(key, group);
        }
        group.push(child);
      });
      for (const key of parents) {
        const group = groups.get(key) ?? [];
        result.set(
          key,
          buildConnection({
            cursor,
            direction,
            items: (direction === 'backward' ? group.reverse() : group) as Array<
              AnyRecord & { id: string | number }
            >,
            pageSize,
          }),
        );
      }
    }
    for (const item of items) {
      const key = item[relation.localKey];
      if (!result.has(key)) {
        result.set(key, buildConnection({ cursor, direction, items: [], pageSize }));
      }
    }
    return result;
  };

  const hydrateRows = async (
    rows: Array<AnyRecord>,
    node: SourcePlanNode<any, any>,
    ctx?: Context,
    runQuery: RunQuery = createQueryLimiter(nestedPaginationLimit),
  ): Promise<Array<AnyRecord>> => {
    const items = rows.map((row) => ({ ...row }));

    await attachComputedCounts(items, node, ctx, runQuery);

    await mapWithConcurrency(
      [...node.relations],
      nestedPaginationLimit,
      async ([field, relationNode]) => {
        const sourceRelation = node.source.relations?.[field];
        if (!sourceRelation) {
          return;
        }

        if (sourceRelation.kind === 'one') {
          const childConfig = getSourceConfig(resolveSource(sourceRelation.source));
          const childKeys = compactKeys(items.map((item) => item[sourceRelation.localKey]));
          const childRows = childKeys.length
            ? await queryRows({
                ctx,
                extraFields: [sourceRelation.foreignKey],
                node: relationNode,
                runQuery,
                where: inArray(
                  getColumn(childConfig.columns, sourceRelation.foreignKey),
                  childKeys,
                ),
              })
            : [];
          const children = await hydrateRows(childRows, relationNode, ctx, runQuery);
          const childByKey = mapByField(children, sourceRelation.foreignKey);

          for (const item of items) {
            const localKey = item[sourceRelation.localKey];
            item[field] =
              localKey !== null && localKey !== undefined
                ? ((childByKey.get(localKey) as AnyRecord | undefined) ?? null)
                : null;
          }
          return;
        }

        if (sourceRelation.kind === 'manyToMany') {
          const parentConfig = getSourceConfig(node.source);
          const throughConfig = parentConfig.manyToMany?.[field];

          if (!throughConfig) {
            throw new Error(
              `No Drizzle many-to-many table registered for ${node.source.view.typeName}.${field}.`,
            );
          }

          const through = resolveManyToManyConfig({
            field,
            source: node.source,
            sourceRelation,
            through: throughConfig,
          });

          if (hasPagination(relationNode.args)) {
            const grouped = await fetchBatchedConnections(
              items,
              relationNode,
              sourceRelation,
              ctx,
              runQuery,
              through,
            );
            if (grouped) {
              for (const item of items) {
                item[field] = grouped.get(item[sourceRelation.localKey]);
              }
              return;
            }
            const connections = await mapWithConcurrency(
              items,
              nestedPaginationLimit,
              async (item) =>
                [
                  item[sourceRelation.localKey],
                  await fetchManyToManyConnection(
                    item[sourceRelation.localKey],
                    relationNode,
                    sourceRelation,
                    through,
                    ctx,
                    runQuery,
                  ),
                ] as const,
            );
            const connectionByParentKey = new Map(connections);

            for (const item of items) {
              item[field] = connectionByParentKey.get(item[sourceRelation.localKey]);
            }
            return;
          }

          const byParentKey = await fetchManyToManyRelation({
            ctx,
            items,
            node,
            relationField: field,
            relationNode,
            runQuery,
            sourceRelation,
          });

          for (const item of items) {
            item[field] = byParentKey.get(item[sourceRelation.localKey]) ?? [];
          }
          return;
        }

        if (hasPagination(relationNode.args)) {
          const grouped = await fetchBatchedConnections(
            items,
            relationNode,
            sourceRelation,
            ctx,
            runQuery,
          );
          if (grouped) {
            for (const item of items) {
              item[field] = grouped.get(item[sourceRelation.localKey]);
            }
            return;
          }
          const connections = await mapWithConcurrency(
            items,
            nestedPaginationLimit,
            async (item) =>
              [
                item[sourceRelation.localKey],
                await fetchManyConnection(
                  item[sourceRelation.localKey],
                  relationNode,
                  sourceRelation,
                  ctx,
                  runQuery,
                ),
              ] as const,
          );
          const connectionByParentKey = new Map(connections);

          for (const item of items) {
            item[field] = connectionByParentKey.get(item[sourceRelation.localKey]);
          }
          return;
        }

        const byParentKey = await fetchManyRelation({
          ctx,
          items,
          relationNode,
          runQuery,
          sourceRelation,
        });

        for (const item of items) {
          item[field] = byParentKey.get(item[sourceRelation.localKey]) ?? [];
        }
      },
    );

    return items;
  };

  const fetchByIds = async <Item extends AnyRecord>({
    ctx,
    extra,
    ids,
    plan,
  }: {
    ctx?: Context;
    extra?: DrizzleQueryExtra;
    ids: Array<string>;
    plan: SourcePlan<Item, Context>;
  }) => {
    if (!ids.length) {
      return [];
    }

    const config = getSourceConfig(plan.source as Source);
    const rows = await queryRows({
      ctx,
      extraFields: extra?.extraFields,
      node: plan.root,
      where: and(
        inArray(getColumn(config.columns, plan.source.id), [...new Set(ids)]),
        extra?.where,
      ),
    });
    return reorderByIds(
      ids,
      (await hydrateRows(rows, plan.root, ctx)) as Array<AnyRecord & { id: string }>,
    ) as Array<Item>;
  };

  const fetchById = async <Item extends AnyRecord>({
    ctx,
    extra,
    id,
    plan,
  }: {
    ctx?: Context;
    extra?: DrizzleQueryExtra;
    id: string;
    plan: SourcePlan<Item, Context>;
  }) => (await fetchByIds({ ctx, extra, ids: [id], plan }))[0] ?? null;

  const fetchConnection = async <Item extends AnyRecord>({
    ctx,
    cursor,
    direction,
    extra,
    plan,
    take,
  }: {
    ctx?: Context;
    cursor?: string;
    direction: 'backward' | 'forward';
    extra?: DrizzleQueryExtra;
    plan: SourcePlan<Item, Context>;
    take: number;
  }) =>
    hydrateRows(
      await queryNodePage({
        baseWhere: extra?.where,
        ctx,
        cursor,
        direction,
        node: plan.root,
        take,
      }),
      plan.root,
      ctx,
    ) as Promise<Array<Item>>;

  const registry = createSourceRegistry<Context>(
    sourceDefinitions.map((source) => [
      source as Source,
      {
        byId: ({ ctx, extra, id, plan }) =>
          fetchById({ ctx, extra: extra as DrizzleQueryExtra | undefined, id, plan }),
        byIds: ({ ctx, extra, ids, plan }) =>
          fetchByIds({ ctx, extra: extra as DrizzleQueryExtra | undefined, ids, plan }),
        connection: ({ ctx, cursor, direction, extra, plan, take }) =>
          fetchConnection({
            ctx,
            cursor,
            direction,
            extra: extra as DrizzleQueryExtra | undefined,
            plan,
            take,
          }),
      },
    ]),
  );

  return {
    fetchById,
    fetchByIds,
    fetchConnection,
    getSource,
    registry,
    resolveById: <Item extends AnyRecord = AnyRecord>({
      ctx,
      extra,
      id,
      input,
      view,
    }: {
      ctx: Context;
      extra?: DrizzleQueryExtra;
      id: string;
      input: SourceInput;
      view: ViewTarget<Item>;
    }) =>
      resolveSourceById({
        ctx,
        extra,
        id,
        input,
        registry,
        source: getSource(view),
      }),
    resolveByIds: <Item extends AnyRecord = AnyRecord>({
      ctx,
      extra,
      ids,
      input,
      view,
    }: {
      ctx: Context;
      extra?: DrizzleQueryExtra;
      ids: Array<string>;
      input: SourceInput;
      view: ViewTarget<Item>;
    }) =>
      resolveSourceByIds({
        ctx,
        extra,
        ids,
        input,
        registry,
        source: getSource(view),
      }),
    resolveConnection: <Item extends AnyRecord = AnyRecord>({
      ctx,
      cursor,
      direction,
      extra,
      input,
      skip,
      take,
      view,
    }: {
      ctx: Context;
      cursor?: string;
      direction: 'backward' | 'forward';
      extra?: DrizzleQueryExtra;
      input: SourceInput;
      skip?: number;
      take: number;
      view: ViewTarget<Item>;
    }) =>
      resolveSourceConnection({
        ctx,
        cursor,
        direction,
        extra,
        input,
        orderBy: getDataViewSourceConfig(view).orderBy,
        registry,
        skip,
        source: getSource(view),
        take,
      }),
  };
}

export const createDrizzleSourceRegistry = <Context>(
  options: Parameters<typeof createDrizzleSourceAdapter<Context>>[0],
) => createDrizzleSourceAdapter<Context>(options).registry;

export function createDrizzleFate<Context, Procedure extends ProcedureLike>({
  procedure,
  ...options
}: Parameters<typeof createDrizzleSourceAdapter<Context>>[0] & {
  procedure: Procedure;
}) {
  const adapter = createDrizzleSourceAdapter<Context>(options);
  const connection = withConnection(procedure);
  const procedures = bindViewProcedures<Context, Procedure, typeof connection>({
    createConnectionProcedure: connection,
    getSource: adapter.getSource,
    procedure,
    registry: adapter.registry,
  });

  return {
    ...adapter,
    connection,
    createPlan: <Item extends AnyRecord = AnyRecord>({
      ctx,
      view,
      ...input
    }: SourceInput & {
      ctx?: Context;
      view: ViewTarget<Item>;
    }) =>
      createSourcePlan({
        ...input,
        ctx,
        registry: adapter.registry,
        source: adapter.getSource(view),
      }),
    procedures,
    resolveById: <Item extends AnyRecord = AnyRecord>({
      ctx,
      extra,
      id,
      input,
      view,
    }: {
      ctx: Context;
      extra?: DrizzleQueryExtra;
      id: string;
      input: SourceInput;
      view: ViewTarget<Item>;
    }) =>
      resolveSourceById({
        ctx,
        extra,
        id,
        input,
        registry: adapter.registry,
        source: adapter.getSource(view),
      }),
    resolveByIds: <Item extends AnyRecord = AnyRecord>({
      ctx,
      extra,
      ids,
      input,
      view,
    }: {
      ctx: Context;
      extra?: DrizzleQueryExtra;
      ids: Array<string>;
      input: SourceInput;
      view: ViewTarget<Item>;
    }) =>
      resolveSourceByIds({
        ctx,
        extra,
        ids,
        input,
        registry: adapter.registry,
        source: adapter.getSource(view),
      }),
  };
}

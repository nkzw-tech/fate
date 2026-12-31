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
  getTableName,
  gt,
  inArray,
  is,
  isTable,
  isNull,
  isNotNull,
  lt,
  lte,
  Many,
  One,
  normalizeRelation,
  or,
  sql,
} from 'drizzle-orm';
import type { AnyColumn, SQLWrapper, Table, TableRelationalConfig } from 'drizzle-orm';
import { PgColumn, PgTimestamp } from 'drizzle-orm/pg-core';
import { BaseSQLiteDatabase, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { policyKeys } from '../field-authorization.ts';
import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';
import {
  checkPageTake,
  fromWindow,
  pageLimit,
  withConnection,
  type ConnectionWindow,
} from './connection.ts';
import type { ConnectionResult } from './connection.ts';
import {
  attachComputedState,
  isDataView,
  isResolverField,
  type DataField,
  type DataView,
} from './dataView.ts';
import {
  createSourceRegistry,
  resolveSourceById,
  resolveSourceByIds,
  resolveSourceConnection,
  type SourceRegistry,
} from './executor.ts';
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

/** Extra columns and filters to apply when querying a Drizzle table. */
export type DrizzleQueryExtra = {
  extraFields?: Array<string> | undefined;
  where?: SQLWrapper | undefined;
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

/** Describes how a join table connects two Drizzle sources. */
export type DrizzleManyToManyConfig = DrizzleManyToManyColumns & {
  columns?: ColumnMap;
  table: DrizzleTable;
};

/** A Drizzle join table or an explicit mapping of its relation columns. */
export type DrizzleManyToManyInput = DrizzleManyToManyConfig | DrizzleTable;

/** Maps a data view to its Drizzle table and query options. */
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
  maxPageSize?: number | undefined;
  /** Enable grouped pagination on databases that support window functions. */
  nestedPaginationBatching?: boolean | undefined;
  nestedPaginationConcurrency?: number | undefined;
  schema?: Record<string, unknown> | undefined;
  views: DrizzleViewsInput;
};

type DrizzleSchemaMetadata = {
  fullSchema: Record<string, unknown>;
  schema: Record<string, TableRelationalConfig>;
  tableNamesMap: Record<string, string>;
};

/** Loads selected records and connections through Drizzle. */
export type DrizzleSourceAdapter<Context> = {
  fetchById: <Item extends AnyRecord = AnyRecord>({
    ctx,
    extra,
    id,
    plan,
  }: {
    ctx?: Context;
    extra?: DrizzleQueryExtra | undefined;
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
    extra?: DrizzleQueryExtra | undefined;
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
    cursor?: string | undefined;
    direction: 'backward' | 'forward';
    extra?: DrizzleQueryExtra | undefined;
    plan: SourcePlan<Item, Context>;
    take: number;
  }) => Promise<Array<Item>>;
  getSource: <Item extends AnyRecord = AnyRecord>(
    target: SourceTarget<Item>,
  ) => SourceDefinition<Item, unknown>;
  maxPageSize?: number;
  registry: SourceRegistry<Context>;
  resolveById: <Item extends AnyRecord = AnyRecord>(options: {
    ctx: Context;
    extra?: DrizzleQueryExtra | undefined;
    id: string;
    input: SourceInput;
    view: ViewTarget<Item>;
  }) => Promise<AnyRecord | null>;
  resolveByIds: <Item extends AnyRecord = AnyRecord>(options: {
    ctx: Context;
    extra?: DrizzleQueryExtra | undefined;
    ids: Array<string>;
    input: SourceInput;
    view: ViewTarget<Item>;
  }) => Promise<Array<AnyRecord>>;
  resolveConnection: <Item extends AnyRecord = AnyRecord>(options: {
    ctx: Context;
    cursor?: string | undefined;
    direction: 'backward' | 'forward';
    extra?: DrizzleQueryExtra | undefined;
    input: SourceInput;
    skip?: number | undefined;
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

const buildConnection = (items: Array<AnyRecord>, window: ConnectionWindow) =>
  fromWindow(items, window, 'positioned');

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

const getRequiredFields = (node: SourcePlanNode<any, any>, extraFields: Array<string>) => {
  const fields = new Set<string>(extraFields);
  addColumnField(fields, node.source.id);

  for (const field of node.selectedFields) {
    addColumnField(fields, field.includes('.') ? field.split('.', 1)[0] : field);
  }

  for (const order of node.orderBy) {
    addColumnField(fields, order.field);
  }

  const addLocalKey = (field: string) => {
    const sourceRelation = node.source.relations?.[field];
    if (sourceRelation) {
      addColumnField(fields, sourceRelation.localKey);
    }
  };
  for (const field of node.relations.keys()) {
    addLocalKey(field);
  }
  if (node.counts) {
    for (const field of getComputedCountRelations(node.computeds.values())) {
      addLocalKey(field);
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

// A JavaScript Date truncates PostgreSQL microseconds. Keep the exact cursor
// value as a bound parameter for both the range and tie-break comparisons.
const selectCursor = (node: SourcePlanNode<any, any>, columns: ColumnMap) =>
  Object.fromEntries(
    node.orderBy.map(({ field }) => {
      const column = getColumn(columns, field);
      return [
        field,
        is(column, PgTimestamp)
          ? sql`${column}::text`.mapWith((value: string) => sql.param(value))
          : column,
      ];
    }),
  );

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

// D1 accepts 100 bindings per statement, including filters alongside the IN list.
const sqliteBindings = 100;

// db.with(...) can bind parameters before the query's own WHERE clause.
// Compile just the fixed part, without executing it or expanding the keys.
const fixedBindings = (db: DrizzleDatabase, table: Table, where?: SQLWrapper): number => {
  if (!where && is(db, BaseSQLiteDatabase)) {
    return 0;
  }
  return (
    db
      .select({ value: sql`1` })
      .from(table)
      .where(where)
      .toSQL?.().params.length ?? 0
  );
};

const readKeyBatches = async <Key>(
  keys: Array<Key>,
  db: DrizzleDatabase,
  table: Table,
  where: SQLWrapper | undefined,
  read: (batch: Array<Key>) => Promise<Array<AnyRecord>>,
  parentKey?: string,
) => {
  if (!is(table, SQLiteTable)) {
    return read(keys);
  }
  const limit = Math.max(1, sqliteBindings - fixedBindings(db, table, where));
  if (keys.length <= limit) {
    return read(keys);
  }
  const items: Array<AnyRecord> = [];
  for (let i = 0; i < keys.length; i += limit) {
    const batch = keys.slice(i, i + limit);
    // SQLite collations can match the same child in two batches. Keep it
    // only for the exact key used to attach it to a parent.
    const parents = parentKey && new Set<unknown>(batch);
    for (const item of await read(batch)) {
      if (!parents || parents.has(item[parentKey!])) {
        items.push(item);
      }
    }
  }
  return items;
};

const checkResolverColumns = (
  columns: ColumnMap,
  type: string,
  name: string,
  select: AnyRecord,
) => {
  for (const key in select) {
    const value = select[key];
    if (value && (value !== true || key === 'cursor' || !Object.hasOwn(columns, key))) {
      throw new Error(
        `fate: Drizzle resolver '${type}.${name}' must select a stored column for '${key}'. Use a memo for related fields or counts.`,
      );
    }
  }
};

const toRegisteredConfig = (config: DrizzleViewConfig<AnyRecord>): RegisteredSourceConfig => {
  const columns = config.columns ?? getTableColumns(config.table);
  for (const [name, field] of Object.entries(config.view.fields)) {
    if (field !== true && policyKeys in field && field[policyKeys]) {
      for (const key of field[policyKeys]) {
        if (!Object.hasOwn(columns, key)) {
          throw new Error(
            `fate: Drizzle authorization for '${config.view.typeName}.${name}' requires a stored column for '${key}'.`,
          );
        }
      }
    }
    if (isResolverField(field) && isRecord(field.select)) {
      checkResolverColumns(columns, config.view.typeName, name, field.select);
    }
  }
  return { ...config, columns };
};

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

const getJoinColumns = (
  metadata: DrizzleSchemaMetadata,
  relation: TableRelationalConfig['relations'][string],
) => {
  const { fields, references } = normalizeRelation(
    metadata.schema,
    metadata.tableNamesMap,
    relation,
  );
  if (fields.length !== 1 || references.length !== 1) {
    throw new Error(
      `Drizzle relation ${getTableName(relation.sourceTable)}.${relation.fieldName} requires a single-column key. Use a custom source for composite keys.`,
    );
  }
  return { field: fields[0], reference: references[0] };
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

  const join = getJoinColumns(metadata, relation);
  return {
    foreignKey: getColumnKey(targetTableConfig.columns, join.reference),
    localKey: getColumnKey(sourceTableConfig.columns, join.field),
  };
};

function* getComputedCountRelations(fields: Iterable<DataField<AnyRecord>>) {
  for (const field of fields) {
    if (!isRecord(field) || field.kind !== 'computed' || !isRecord(field.select)) {
      continue;
    }

    for (const selection of Object.values(field.select)) {
      if (
        isRecord(selection) &&
        selection.kind === 'count' &&
        typeof selection.relation === 'string'
      ) {
        yield selection.relation;
      }
    }
  }
}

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

  const { field: localColumn, reference: foreignColumn } = getJoinColumns(metadata, relation);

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

  const configured = sourceConfig.manyToMany?.[field];
  const through = isTable(configured) ? { table: configured } : configured;
  const keys = sourceConfig.relations?.[field]?.through;
  const candidates = [];

  for (const join of Object.values(metadata.schema)) {
    const table = metadata.fullSchema[join.tsName];
    if (
      join === sourceTableConfig ||
      join === targetTableConfig ||
      !isTable(table) ||
      (through && through.table !== table)
    ) {
      continue;
    }

    const relations = Object.values(join.relations);
    const roles = (target: DrizzleTable, column?: AnyColumn) =>
      relations.filter(
        (relation) =>
          is(relation, One) &&
          !!relation.config &&
          relation.referencedTable === target &&
          (!column ||
            normalizeRelation(metadata.schema, metadata.tableNamesMap, relation).fields.includes(
              column,
            )),
      );
    const columns = through?.columns ?? join.columns;
    if (keys && (!columns[keys.localKey] || !columns[keys.foreignKey])) {
      continue;
    }
    const sources = roles(
      sourceConfig.table,
      through?.localColumn ?? (keys && columns[keys.localKey]),
    );
    const targets = roles(
      targetConfig.table,
      through?.foreignColumn ?? (keys && columns[keys.foreignKey]),
    );
    if (sources.length && targets.length) {
      candidates.push({ join, sources, table, targets });
    }
  }

  if (!candidates.length) {
    if (through || keys) {
      throw new Error(
        `No matching Drizzle join found for ${sourceConfig.view.typeName}.${field}. Check the configured table and columns.`,
      );
    }
    return undefined;
  }
  const { join, sources, table, targets } = candidates[0];
  if (
    candidates.length > 1 ||
    sources.length > 1 ||
    targets.length > 1 ||
    sources[0] === targets[0]
  ) {
    const names = candidates.map(
      ({ join, sources, targets }) =>
        `${join.tsName} (${[...sources, ...targets].map((relation) => relation.fieldName).join(', ')})`,
    );
    throw new Error(
      `Ambiguous Drizzle relation ${sourceConfig.view.typeName}.${field}: ${names.join(', ')}. Specify the join table and columns in manyToMany.`,
    );
  }
  const sourceJoin = getJoinColumns(metadata, sources[0]);
  const targetJoin = getJoinColumns(metadata, targets[0]);
  (sourceConfig.manyToMany ??= {})[field] ??= table;
  return {
    foreignKey: getColumnKey(targetTableConfig.columns, targetJoin.reference),
    localKey: getColumnKey(sourceTableConfig.columns, sourceJoin.reference),
    through: {
      foreignKey: getColumnKey(join.columns, targetJoin.field),
      localKey: getColumnKey(join.columns, sourceJoin.field),
    },
  };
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

/** Creates an adapter that translates source reads into Drizzle queries. */
export function createDrizzleSourceAdapter<Context>({
  db,
  maxPageSize,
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
    maxPageSize: pageLimit(maxPageSize),
    resolveRelation: ({ config, field, kind, target }) => {
      if (!metadata) {
        return undefined;
      }

      const targetConfig =
        configsByView.get(target.view) ?? configsByFields.get(target.view.fields);
      if (!targetConfig) {
        return undefined;
      }

      const sourceConfig = config as DrizzleViewConfig<AnyRecord>;
      const keys = config.relations?.[field];
      const table = sourceConfig.manyToMany?.[field];
      const options = { field, metadata, sourceConfig, targetConfig };
      if (table || keys?.through) {
        return table && keys?.through && keys.localKey && keys.foreignKey
          ? undefined
          : inferManyToManyRelation(options);
      }
      if (keys?.localKey && keys.foreignKey) {
        return undefined;
      }
      return (
        inferDirectRelation(options) ??
        (kind === 'many' ? inferManyToManyRelation(options) : undefined)
      );
    },
  });

  if (metadata) {
    for (const [index, config] of viewConfigs.entries()) {
      const source = sourceDefinitions[index] as Source;

      for (const field of getComputedCountRelations(Object.values(config.view.fields))) {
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

    // Only dynamic selections differ from their registered field definition.
    for (const [name, resolver] of node.resolvers) {
      if (resolver !== node.view.fields[name] && isRecord(resolver.select)) {
        checkResolverColumns(config.columns, node.view.typeName, name, resolver.select);
      }
    }
    for (const field of getRequiredFields(node, extraFields)) {
      selection[field] = getColumn(config.columns, field);
    }

    return selection;
  };

  const queryRows = async ({
    ctx,
    extraFields,
    key,
    keys,
    node,
    runQuery = queryImmediately,
    where,
  }: {
    ctx?: Context;
    extraFields?: Array<string>;
    key: string;
    keys: Array<unknown>;
    node: SourcePlanNode<any, any>;
    runQuery?: RunQuery;
    where?: SQLWrapper;
  }) => {
    const config = getSourceConfig(node.source);
    const currentDb = getDb(ctx);
    const selection = buildSelection(node, extraFields);
    const column = getColumn(config.columns, key);
    const order = getQueryOrder('forward', node, config.columns);
    return readKeyBatches(
      keys,
      currentDb,
      config.table,
      where,
      (batch) =>
        runQuery(() =>
          currentDb
            .select(selection)
            .from(config.table)
            .where(and(inArray(column, batch), where))
            .orderBy(...order),
        ),
      node.path ? key : undefined,
    );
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
      const cursorSelection = selectCursor(node, config.columns);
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
        let through: RegisteredManyToManyConfig | undefined;

        if (sourceRelation.kind === 'manyToMany') {
          const parentConfig = getSourceConfig(node.source);
          const throughConfig = parentConfig.manyToMany?.[selection.relation];

          if (!throughConfig) {
            throw new Error(
              `No Drizzle many-to-many table registered for ${node.source.view.typeName}.${selection.relation}.`,
            );
          }

          through = resolveManyToManyConfig({
            field: selection.relation,
            source: node.source,
            sourceRelation,
            through: throughConfig,
          });
        }
        const column = getColumn(childConfig.columns, sourceRelation.foreignKey);
        const parentKey = through?.localColumn ?? column;
        const table = through?.table ?? childConfig.table;
        const where = whereFromCountSelection(childConfig.columns, selection.where);
        const currentDb = getDb(ctx);
        const rows = await readKeyBatches(parentKeys, currentDb, table, where, (keys) =>
          runQuery(() => {
            const query = currentDb
              .select({ count: sql<number>`count(*)`.mapWith(Number), parentKey })
              .from(table);
            const joined = through
              ? query.innerJoin(childConfig.table, eq(through.foreignColumn, column))
              : query;
            return joined.where(and(inArray(parentKey, keys), where)).groupBy(parentKey);
          }),
        );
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
    const parentKeys = compactKeys(items.map((item) => item[sourceRelation.localKey]));

    if (parentKeys.length === 0) {
      return new Map<unknown, Array<AnyRecord>>();
    }

    const rows = await queryRows({
      ctx,
      extraFields: [sourceRelation.foreignKey],
      key: sourceRelation.foreignKey,
      keys: parentKeys,
      node: relationNode,
      runQuery,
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
    const window = relationNode.window!;
    const { cursor, direction, take } = window;

    if (parentKey === null || parentKey === undefined) {
      return buildConnection([], window);
    }

    const rows = await queryNodePage({
      baseWhere: eq(getColumn(childConfig.columns, sourceRelation.foreignKey), parentKey),
      ctx,
      cursor,
      direction,
      node: relationNode,
      runQuery,
      take,
    });
    const hydrated = await hydrateRows(rows, relationNode, ctx, runQuery);
    return buildConnection(hydrated, window);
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
      const cursorSelection = selectCursor(node, childConfig.columns);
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
    const window = relationNode.window!;
    const { cursor, direction, take } = window;

    if (parentKey === null || parentKey === undefined) {
      return buildConnection([], window);
    }

    const rows = await queryManyToManyPage({
      ctx,
      cursor,
      direction,
      node: relationNode,
      parentKey,
      runQuery,
      sourceRelation,
      take,
      through,
    });
    const hydrated = await hydrateRows(rows, relationNode, ctx, runQuery);
    return buildConnection(hydrated, window);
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

    const currentDb = getDb(ctx);
    const selection = { ...buildSelection(relationNode), parentKey: through.localColumn };
    const order = getQueryOrder('forward', relationNode, childConfig.columns);
    const rows = await readKeyBatches(
      parentKeys,
      currentDb,
      through.table,
      undefined,
      (keys) =>
        runQuery(() =>
          currentDb
            .select(selection)
            .from(through.table)
            .innerJoin(
              childConfig.table,
              eq(through.foreignColumn, getColumn(childConfig.columns, sourceRelation.foreignKey)),
            )
            .where(inArray(through.localColumn, keys))
            .orderBy(...order),
        ),
      'parentKey',
    );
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
    const window = node.window!;
    const { cursor, direction, take } = window;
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
    // The ranked subquery and its outer select both carry the scoped CTEs.
    // One additional binding is needed for the rank limit or cursor lookup.
    const budget = is(config.table, SQLiteTable)
      ? sqliteBindings - 1 - 2 * fixedBindings(currentDb, config.table)
      : 500;
    const orderSize = node.orderBy.length;
    const perParent = cursor ? (orderSize * (orderSize + 1)) / 2 + orderSize + 1 : 1;
    const batchSize = Math.min(128, Math.floor(budget / perParent));
    if (batchSize < 1) {
      return undefined;
    }
    for (let offset = 0; offset < keys.length; offset += batchSize) {
      const parents = keys.slice(offset, offset + batchSize);
      const parentKeys = new Set<unknown>(parents);
      let where = inArray(parentColumn, parents);
      if (cursor) {
        const cursorSelection = selectCursor(node, config.columns);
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
          .where(lte(ranked[rankField], take))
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
          buildConnection(direction === 'backward' ? group.reverse() : group, window),
        );
      }
    }
    for (const item of items) {
      const key = item[relation.localKey];
      if (!result.has(key)) {
        result.set(key, buildConnection([], window));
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
          const childKeys = compactKeys(items.map((item) => item[sourceRelation.localKey]));
          const childRows = childKeys.length
            ? await queryRows({
                ctx,
                extraFields: [sourceRelation.foreignKey],
                key: sourceRelation.foreignKey,
                keys: childKeys,
                node: relationNode,
                runQuery,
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

          if (relationNode.window) {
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

        if (relationNode.window) {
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

    const rows = await queryRows({
      ctx,
      extraFields: extra?.extraFields,
      key: plan.source.id,
      keys: [...new Set(ids)],
      node: plan.root,
      where: extra?.where,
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
  }) => {
    checkPageTake(take, maxPageSize);
    return hydrateRows(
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
  };

  const registry = createSourceRegistry<Context>(
    sourceDefinitions.map((source) => [
      source as Source,
      {
        batchByIds: true,
        byId: ({ ctx, extra, id, plan }) =>
          fetchById({ ctx, extra: extra as DrizzleQueryExtra | undefined, id, plan }),
        byIds: ({ ctx, extra, ids, plan }) => fetchByIds({ ctx, extra, ids, plan }),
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
    maxPageSize,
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

/** Binds the configured data views to a Drizzle adapter for source resolution. */
export const createDrizzleSourceRegistry = <Context>(
  options: Parameters<typeof createDrizzleSourceAdapter<Context>>[0],
) => createDrizzleSourceAdapter<Context>(options).registry;

/** Builds fate procedures for data views backed by Drizzle. */
export function createDrizzleFate<Context, Procedure extends ProcedureLike>({
  maxIds,
  procedure,
  ...options
}: Parameters<typeof createDrizzleSourceAdapter<Context>>[0] & {
  maxIds?: number | undefined;
  procedure: Procedure;
}) {
  const adapter = createDrizzleSourceAdapter<Context>(options);
  const connection = withConnection(procedure, options);
  const procedures = bindViewProcedures<Context, Procedure, typeof connection>({
    createConnectionProcedure: connection,
    getSource: adapter.getSource,
    maxIds,
    maxPageSize: options.maxPageSize,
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

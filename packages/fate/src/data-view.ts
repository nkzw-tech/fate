import { isAliasedSelection, type AliasedSelection } from './alias.ts';
import type { FieldSchema, FieldArgs, ReadSchema, FieldSelectionArgs } from './argument-schema.ts';
import { fieldAuthorization, policyKeys, type Authorization } from './field-authorization.ts';
import { isRecord, setRecordValue } from './record.ts';
import type { AnyRecord } from './types.ts';

const dataViewFieldsKey = Symbol('__fate__DataViewFields');
const dataViewBaseKey = Symbol('__fate__DataViewBase');
const dataViewListOptionsKey = Symbol('__fate__DataViewListOptions');

type ResolverSelect<Context> =
  | AnyRecord
  | ((options: { args?: AnyRecord; context?: Context }) => AnyRecord | void);

type Bivariant<Fn extends (...args: Array<any>) => unknown> = {
  bivariance(...args: Parameters<Fn>): ReturnType<Fn>;
}['bivariance'];

type ResolverResolve<Item extends AnyRecord, Result, Context> = Bivariant<
  (item: Item, context?: Context, args?: AnyRecord) => Promise<Result> | Result
>;

type ResolverAuthorize<Item extends AnyRecord, Context> = Bivariant<
  (item: Item, context?: Context, args?: AnyRecord) => Promise<boolean> | boolean
>;

type MemoFieldOptions = {
  args?: AnyRecord | ((args: AnyRecord) => AnyRecord) | undefined;
};

/** A path and options identifying a field used by a memo. */
export type FieldSelection<Path extends string = string> = MemoFieldOptions & {
  /** @hidden */
  children?: Record<string, FieldSelection>;
  kind: 'field';
  path: Path;
};

type SQLWrapperLike = {
  getSQL: () => unknown;
};

/** A filter that limits which related rows contribute to a count. */
export type CountWhere =
  | AnyRecord
  | SQLWrapperLike
  | ((columns: Record<string, any>) => SQLWrapperLike | undefined);

/** A request to count related rows, optionally restricted by a filter. */
export type CountSelection = {
  kind: 'count';
  relation: string;
  where?: CountWhere;
};

/** A field or relation count selected as a memo dependency. */
export type MemoSelection = CountSelection | FieldSelection;

type MemoLeaf = MemoFieldOptions & { kind?: never };
type MemoFields = { [name: string]: MemoValue };
type MemoValue =
  | true
  | MemoLeaf
  | MemoFields
  | AliasedSelection<string, true | MemoLeaf | MemoFields>;
/** The fields and computed selections a memo needs to produce its value. */
export type MemoSelectInput = Record<string, MemoSelection | MemoValue>;
type NormalizeMemoSelection<Selection, Name extends string> = Selection extends FieldSelection
  ? Selection
  : Selection extends AliasedSelection<infer Source, infer Value>
    ? NormalizeMemoSelection<Value, Source>
    : Selection extends { args: AnyRecord | ((args: AnyRecord) => AnyRecord) }
      ? FieldSelection<Name>
      : keyof Selection extends never
        ? FieldSelection<Name>
        : Selection extends MemoFields
          ? Omit<FieldSelection<Name>, 'children'> & {
              children: {
                [K in keyof Selection]: NormalizeMemoSelection<Selection[K], K & string>;
              };
            }
          : FieldSelection<Name>;
/** Converts shorthand memo dependencies to their selection types. */
export type NormalizeMemoSelect<Select> = {
  [Key in keyof Select]: Select[Key] extends CountSelection
    ? Select[Key]
    : NormalizeMemoSelection<Select[Key], Key & string>;
};

type MemoPathValue<Item, Path extends string> = string extends Path
  ? unknown
  : Item extends null | undefined
    ? Item | undefined
    : Item extends ReadonlyArray<infer Entry>
      ? Array<MemoPathValue<Entry, Path>>
      : Path extends `${infer Name}.${infer Rest}`
        ? Name extends keyof Item
          ? MemoPathValue<Item[Name], Rest> | undefined
          : unknown
        : Path extends keyof Item
          ? Item[Path]
          : unknown;

type MemoObject<Value, Fields> =
  Value extends ReadonlyArray<infer Row>
    ? Array<MemoObject<Row, Fields>>
    : Value extends null | undefined
      ? Value
      : { [Key in keyof Fields]: MemoDependency<Value, Fields[Key]> };

type MemoDependency<Item, Selection> = Selection extends CountSelection
  ? number
  : Selection extends FieldSelection<infer Path>
    ? Selection extends { children: infer Children }
      ? MemoObject<MemoPathValue<Item, Path>, Children>
      : MemoPathValue<Item, Path>
    : unknown;

/** The values a memo receives from its declared dependencies. */
export type MemoDeps<Item, Select extends Record<string, MemoSelection> | undefined> =
  Select extends Record<string, MemoSelection>
    ? { [Key in keyof Select]: MemoDependency<Item, Select[Key]> }
    : Record<string, unknown>;

type MemoResolve<Item extends AnyRecord, Result, Context, Deps> = Bivariant<
  (item: Item, deps: Deps, context?: Context, args?: AnyRecord) => Promise<Result> | Result
>;

/**
 * Field configuration for selecting and resolving a value on the backend.
 */
export type ResolverField<Item extends AnyRecord, Result, Context> = {
  args?: ReadSchema | undefined;
  authorize?: ResolverAuthorize<Item, Context> | undefined;
  kind: 'resolver';
  /** @hidden */
  [policyKeys]?: ReadonlyArray<string>;
  resolve: ResolverResolve<Item, Result, Context>;
  select?: ResolverSelect<Context> | undefined;
};

/** A computed field with a typed dependency selection and resolver. */
export type MemoField<
  Item extends AnyRecord,
  Result,
  Context,
  Select extends Record<string, MemoSelection> | undefined = Record<string, MemoSelection>,
  Deps = MemoDeps<Item, Select>,
> = {
  args?: ReadSchema | undefined;
  authorize?: ResolverAuthorize<Item, Context> | undefined;
  /** @hidden */
  kind: 'computed';
  /** @hidden */
  [memoPaths]?: ReadonlyArray<MemoSelection>;
  /** @hidden */
  [policyKeys]?: ReadonlyArray<string>;
  resolve: MemoResolve<Item, Result, Context, Deps>;
  select?: Select | undefined;
};

type AnyMemoField<Item extends AnyRecord> = MemoField<Item, any, any, any, any>;

export type DataField<Item extends AnyRecord> =
  | true
  | AnyMemoField<Item>
  | DataView<AnyRecord>
  | OwnerList
  | ReferenceField<DataView<AnyRecord>, Item extends unknown ? keyof Item & string : never>
  | ResolverField<Item, any, any>;

/**
 * Recursively serializes resolver results for transport across the network.
 */
export type Serializable<T> = T extends Date
  ? string
  : T extends Array<infer U>
    ? Array<Serializable<U>>
    : T extends object
      ? { [K in keyof T]: Serializable<T[K]> }
      : T;

/**
 * Server-side mirror of a view definition describing how to select and resolve
 * fields when fulfilling a client request.
 */
export type DataView<Item extends AnyRecord> = {
  fields: Record<string, DataField<Item>>;
  kind?: 'resolver' | 'list';
  typeName: string;
};

/** A data view with the field definitions inferred from its selection. */
export type DefinedDataView<Item extends AnyRecord, Fields> = DataView<Item> & {
  readonly [dataViewFieldsKey]: Fields;
};

// Use the original field definitions to check the context at every nesting level.
export type ContextView<Context> = DataView<AnyRecord> & {
  readonly [dataViewFieldsKey]?: Record<
    string,
    | true
    | ContextView<Context>
    | ReferenceField<ContextView<Context>>
    | OwnerList<Record<string, ContextView<Context>>, Context>
    | { kind: 'resolver'; resolve: (item: never, ctx: Context) => unknown }
    | { kind: 'computed'; resolve: (item: never, deps: never, ctx: Context) => unknown }
  >;
};

type DataViewInternals<Item extends AnyRecord> = {
  readonly [dataViewBaseKey]?: DataView<Item>;
  readonly [dataViewListOptionsKey]?: DataViewListOptions;
};

/**
 * Convenience type for declaring the fields of a server data view.
 */
export type DataViewConfig<Item extends AnyRecord> = Record<string, DataField<Item>>;

/** The ascending or descending order of a field in a data view list. */
export type DataViewOrderDirection = 'asc' | 'desc';

/** One or more ordering rules applied to a data view list in priority order. */
export type DataViewOrderBy =
  | Record<string, DataViewOrderDirection>
  | Array<Record<string, DataViewOrderDirection>>;

/** Configures the ordering of a list declared on a data view. */
export type DataViewListOptions = {
  orderBy?: DataViewOrderBy | undefined;
};

export const isDataView = (value: unknown): value is DataView<AnyRecord> =>
  isRecord(value) && isRecord(value.fields) && typeof value.typeName === 'string';

export const getBaseDataView = <Item extends AnyRecord>(view: DataView<Item>): DataView<Item> =>
  (view as DataView<Item> & DataViewInternals<Item>)[dataViewBaseKey] ?? view;

export const getDataViewListOptions = <Item extends AnyRecord>(
  view: DataView<Item>,
): DataViewListOptions | undefined =>
  (view as DataView<Item> & DataViewInternals<Item>)[dataViewListOptionsKey];

type RelationFields<Field> =
  Field extends ReferenceField<infer View>
    ? ViewFieldConfig<View>
    : Field extends DataView<any>
      ? ViewFieldConfig<Field>
      : unknown;

// Only follow paths present in the memo. Walking the schema itself would
// recurse indefinitely on self-referential views.
type WholeRelation<Fields, Path extends string> = string extends Path
  ? false
  : Path extends `${infer Key}.${infer Tail}`
    ? Key extends keyof Fields
      ? WholeRelation<RelationFields<Fields[Key]>, Tail>
      : false
    : Path extends keyof Fields
      ? Fields[Path] extends DataView<any> | ReferenceField | OwnerList
        ? true
        : false
      : false;

type RelationDependency<Fields, Input> =
  Input extends FieldSelection<infer Path>
    ? Input extends { children: infer Children }
      ? Path extends keyof Fields
        ? RelationDependency<RelationFields<Fields[Path]>, Children[keyof Children]>
        : never
      : WholeRelation<Fields, Path> extends true
        ? Path
        : never
    : never;

// A memo reads its own column and undeclared columns directly, including
// those on embedded views. Other declared fields use their resolved values.
type MemoSource<
  Item extends AnyRecord,
  Fields extends DataViewConfig<Item>,
  Resolved extends keyof Fields = keyof Fields,
> = Omit<Item, Resolved> & {
  [K in Resolved]: Fields[K] extends DataView<infer Row>
    ? K extends keyof Item
      ? RelationResult<Item[K], MemoSource<Row, ViewFieldConfig<Fields[K]>>>
      : never
    : RawFieldResult<Item, K, Fields[K]>;
};

type CheckMemoFields<Item extends AnyRecord, Fields extends DataViewConfig<Item>> = {
  [Key in keyof Fields]: Fields[Key] extends {
    kind: 'computed';
    resolve: (item: never, deps: infer Deps) => unknown;
    select?: (infer S extends Record<string, MemoSelection>) | undefined;
  }
    ? [RelationDependency<Fields, S[keyof S]>] extends [never]
      ? MemoDeps<MemoSource<Item, Fields, Exclude<keyof Fields, Key>>, S> extends Deps
        ? unknown
        : 'Memo dependencies must accept the resolved field values'
      : `Select a field on '${RelationDependency<Fields, S[keyof S]>}' instead of the whole relation`
    : unknown;
};

/**
 * Declares a server data view that exposes an object's available fields to the client.
 *
 * @example
 * const Post = dataView<PostItem>('Post')({
 *   id: true,
 *   title: true,
 * });
 */
export function dataView<Item extends AnyRecord>(typeName: string) {
  return <Fields extends DataViewConfig<Item>>(
    fields: Fields & CheckMemoFields<Item, NoInfer<Fields>>,
  ): DefinedDataView<Item, Fields> => {
    if (typeof process !== 'undefined' && process.env.NODE_ENV === 'development') {
      for (const name of Object.keys(fields)) {
        // Recursive views use getters to refer to fields declared later.
        const field = Object.getOwnPropertyDescriptor(fields, name)?.value;
        if (field?.authorize && !field[policyKeys]) {
          // oxlint-disable-next-line no-console -- Warn once when the field is declared, never per row.
          console.warn(
            `fate: '${typeName}.${name}' uses a deprecated authorize callback. Use authorize: { select, check } instead.`,
          );
        }
      }
    }
    return {
      [dataViewFieldsKey]: fields,
      fields,
      typeName,
    };
  };
}

/** A field that links a record to another data view. */
export type ReferenceField<
  V extends DataView<AnyRecord> = DataView<AnyRecord>,
  Key extends string = string,
> = {
  from?: Key | undefined;
  kind: 'reference';
  view: V;
};

/** Load a single related record by its nested id or a local foreign key. */
export function reference<V extends DataView<AnyRecord>, const Key extends string = never>(
  view: V,
  options?: { from: Key },
): ReferenceField<V, Key> {
  if (view.kind === 'list' || view.fields.id !== true) {
    throw new Error('fate: A reference requires a single data view with id selected.');
  }
  return { from: options?.from, kind: 'reference', view };
}

export const isReference = (field: unknown): field is ReferenceField =>
  isRecord(field) && field.kind === 'reference';

export type ListViews = Record<string, DataView<AnyRecord>>;

export type ListEntry<Name extends string> = {
  __typename: Name;
  cursor: string;
  id: string;
};

type ListQueryOptions<Context> = {
  args?: AnyRecord;
  ctx: Context;
  cursor?: string;
  direction: 'backward' | 'forward';
  take: number;
};

type PolymorphicListOptions<Views extends ListViews, Context> = {
  query: (
    options: ListQueryOptions<Context>,
  ) => Promise<Array<ListEntry<Extract<keyof Views, string>>>>;
  typeName: string;
};

/** A list whose items can belong to different data views. */
export type PolymorphicList<
  Views extends ListViews = ListViews,
  Context = any,
> = PolymorphicListOptions<Views, Context> & { kind: 'list'; views: Views };

interface OwnerQueryOptions<Context> extends ListQueryOptions<Context> {
  ownerIds: ReadonlyArray<string>;
}

type OwnerListOptions<Views extends ListViews, Context> = {
  /** Return the current cursor only for a visible member whose position is stable. */
  lookup?(options: {
    args?: AnyRecord | undefined;
    changed?: ReadonlyArray<string> | undefined;
    ctx: Context;
    id: string;
    nodeType: Extract<keyof Views, string>;
    ownerId: string;
  }): Promise<string | null | undefined>;
  /** Return up to take ordered identities per owner. Omitted owners get an empty page. */
  queryByOwner: (
    options: OwnerQueryOptions<Context>,
  ) => Promise<ReadonlyMap<string, ReadonlyArray<ListEntry<Extract<keyof Views, string>>>>>;
  typeName: string;
};

/** A list that loads rows for a particular parent, such as the comments on one post. */
export type OwnerList<Views extends ListViews = ListViews, Context = any> = OwnerListOptions<
  Views,
  Context
> & { kind: 'list'; views: Views };

export const isOwnerList = (value: unknown): value is OwnerList =>
  isRecord(value) && value.kind === 'list' && typeof value.queryByOwner === 'function';

/** A data view marked as a list so it can produce a paginated connection. */
export type DefinedDataViewList<V extends DataView<any>> = V &
  DataViewInternals<any> & { kind: 'list' };

/** Marks a data view as a list so the server can respond with connection information. */
export function list<V extends DataView<any>>(
  view: V,
  options?: DataViewListOptions,
): DefinedDataViewList<V>;
/** Declares a root list whose page query can return entries from several data views. */
export function list<const Views extends ListViews, Context>(
  views: Views,
  options: PolymorphicListOptions<Views, Context>,
): PolymorphicList<Views, Context>;
// A nested page query runs once across the selected owners of this field.
export function list<const Views extends ListViews, Context>(
  views: Views,
  options: OwnerListOptions<Views, Context>,
): OwnerList<Views, NoInfer<Context>>;
export function list(
  view: DataView<any> | ListViews,
  options?: DataViewListOptions | PolymorphicListOptions<any, any> | OwnerListOptions<any, any>,
):
  | (DataView<any> & DataViewInternals<any> & { kind: 'list' })
  | PolymorphicList<any>
  | OwnerList<any> {
  // oxlint-disable-next-line quality/no-known-value-widening -- Validate the runtime view tag before handling a polymorphic list.
  if (isDataView(view)) {
    return {
      ...view,
      [dataViewBaseKey]: getBaseDataView(view),
      ...(options && !('typeName' in options) ? { [dataViewListOptionsKey]: options } : null),
      kind: 'list' as const,
    };
  }

  const entries = Object.entries(view);
  if (
    !options ||
    !('typeName' in options) ||
    typeof ('queryByOwner' in options ? options.queryByOwner : options.query) !== 'function' ||
    !options.typeName ||
    !entries.length ||
    Object.hasOwn(view, options.typeName)
  ) {
    throw new Error(
      'fate: A list of multiple types needs a type name, a page query, and data views.',
    );
  }
  for (const [type, member] of entries) {
    if (member.typeName !== type || member.fields.id !== true) {
      throw new Error(`fate: List type '${type}' needs a matching data view with id selected.`);
    }
  }

  const base = { kind: 'list' as const, typeName: options.typeName, views: view };
  return 'queryByOwner' in options
    ? {
        ...base,
        ...(options.lookup && { lookup: options.lookup }),
        queryByOwner: options.queryByOwner,
      }
    : { ...base, query: options.query };
}

type ResolverConfig<
  Item extends AnyRecord,
  Result = unknown,
  Context = unknown,
  Key extends keyof NoInfer<Item> & string = never,
  Schema extends ReadSchema | undefined = ReadSchema | undefined,
> = Authorization<Item, Context | undefined, Key, Schema> &
  FieldSchema<Schema> & {
    resolve(
      item: Item,
      ctx: Context | undefined,
      args: FieldArgs<Schema>,
    ): Result | Promise<Result>;
    select?:
      | AnyRecord
      | ((options: FieldSelectionArgs<Schema> & { context?: Context }) => AnyRecord | void)
      | undefined;
  };

/**
 * Declares a resolver field inside a data view, optionally providing a
 * selection for any data dependencies. Use `authorize: { select, check }` to
 * check stored columns before resolving. A denied field returns `null`.
 */
export function resolver<
  Item extends AnyRecord,
  Result = unknown,
  Context = unknown,
  Key extends keyof NoInfer<Item> & string = never,
  Schema extends ReadSchema | undefined = ReadSchema | undefined,
>(
  config: ResolverConfig<Item, Result, Context, Key, Schema> & { authorize: object },
): ResolverField<Item, Result | null, Context>;
export function resolver<
  Item extends AnyRecord,
  Result = unknown,
  Context = unknown,
  Key extends keyof NoInfer<Item> & string = never,
  Schema extends ReadSchema | undefined = ReadSchema | undefined,
>(config: ResolverConfig<Item, Result, Context, Key, Schema>): ResolverField<Item, Result, Context>;
export function resolver<
  Item extends AnyRecord,
  Result = unknown,
  Context = unknown,
  Key extends keyof NoInfer<Item> & string = never,
>(config: ResolverConfig<Item, Result, Context, Key>): ResolverField<Item, Result, Context> {
  return {
    args: config.args,
    kind: 'resolver' as const,
    ...fieldAuthorization<Item, Context | undefined, Key>(config.authorize),
    resolve: config.resolve,
    select: config.select,
  };
}

/**
 * Selects a dependency by path for a computed field.
 * @deprecated Use nested selections or alias() in memo.select. Scheduled for removal in fate 4.0.
 */
export const field = <Path extends string>(
  path: Path,
  options?: MemoFieldOptions,
): FieldSelection<Path> => ({
  ...options,
  kind: 'field',
  path,
});

/**
 * Selects the number of related records as a dependency of a computed field.
 *
 * @example
 * const commentCount = count('comments');
 */
export const count = (relation: string, options?: { where?: CountWhere }): CountSelection => ({
  kind: 'count',
  relation,
  where: options?.where,
});

export type MemoProjection = AnyRecord | Array<MemoProjection> | null | undefined;

const memoPaths = Symbol('fate.memoPaths');
export function memoInputs(field: AnyMemoField<any>): ReadonlyArray<MemoSelection> {
  return field[memoPaths] ?? Object.values(field.select ?? {});
}

// Keep the result shape for projection and compile the leaves once for both
// the server planner and client dependency tracking.
function memoSelect(select: MemoSelectInput) {
  let inputs: Array<MemoSelection> | undefined;
  const fields: Record<string, MemoSelection> = {};
  const compile = (
    name: string,
    value: MemoValue | MemoSelection,
    prefix: string,
  ): MemoSelection => {
    if (isAliasedSelection(value)) {
      return compile(value.field, value.selection, prefix);
    }
    if (value !== true && 'kind' in value && (value.kind === 'field' || value.kind === 'count')) {
      if (prefix) {
        throw new Error('fate: Use nested selections or alias() inside a memo relation.');
      }
      inputs?.push(value);
      return value;
    }
    const path = prefix + name;
    const entries = value === true ? undefined : Object.entries(value);
    if (!entries?.length || (value !== true && 'args' in value && value.args !== true)) {
      if (entries && entries.length > 1) {
        throw new Error('fate: Only leaf fields can take arguments in memo selections.');
      }
      const leaf: FieldSelection = {
        kind: 'field',
        path: name,
        ...(value !== true && (value as MemoFieldOptions)),
      };
      inputs?.push(prefix ? { ...leaf, path } : leaf);
      return leaf;
    }
    inputs ??= Object.values(fields);
    const children: Record<string, FieldSelection> = Object.create(null);
    for (const [key, child] of entries) {
      setRecordValue(children, key, compile(key, child, path + '.'));
    }
    return { children, kind: 'field', path: name };
  };
  for (const [name, value] of Object.entries(select)) {
    setRecordValue(fields, name, compile(name, value, ''));
  }
  return { ...(inputs && { [memoPaths]: inputs }), select: fields };
}

type MemoConfig<
  Item extends AnyRecord,
  Result = unknown,
  Context = unknown,
  Select extends MemoSelectInput | undefined = MemoSelectInput,
  Key extends keyof NoInfer<Item> & string = never,
  Schema extends ReadSchema | undefined = ReadSchema | undefined,
  Deps = MemoDeps<Item, NormalizeMemoSelect<Select>>,
> = Authorization<Item, Context | undefined, Key, Schema> &
  FieldSchema<Schema> & {
    resolve(
      item: Item,
      deps: Deps,
      ctx: Context | undefined,
      args: FieldArgs<Schema>,
    ): Result | Promise<Result>;
    select?: Select | undefined;
  };

/**
 * Defines a field from selected dependencies. Client views share its result until
 * a dependency changes. Server data views resolve it from the selected source data.
 * Use `authorize: { select, check }` on the server to check stored columns
 * before resolving. A denied field returns `null`.
 */
export function memo<
  Item extends AnyRecord,
  Result = unknown,
  Context = unknown,
  const Select extends MemoSelectInput | undefined = MemoSelectInput,
  Key extends keyof NoInfer<Item> & string = never,
  Schema extends ReadSchema | undefined = ReadSchema | undefined,
  Deps = MemoDeps<Item, NormalizeMemoSelect<Select>>,
>(
  config: MemoConfig<Item, Result, Context, Select, Key, Schema, Deps> & {
    authorize: object;
  },
): MemoField<Item, Result | null, Context, NormalizeMemoSelect<Select>, NoInfer<Deps>>;
export function memo<
  Item extends AnyRecord,
  Result = unknown,
  Context = unknown,
  const Select extends MemoSelectInput | undefined = MemoSelectInput,
  Key extends keyof NoInfer<Item> & string = never,
  Schema extends ReadSchema | undefined = ReadSchema | undefined,
  Deps = MemoDeps<Item, NormalizeMemoSelect<Select>>,
>(
  config: MemoConfig<Item, Result, Context, Select, Key, Schema, Deps>,
): MemoField<Item, Result, Context, NormalizeMemoSelect<Select>, NoInfer<Deps>>;
export function memo<
  Item extends AnyRecord,
  Result = unknown,
  Context = unknown,
  const Select extends MemoSelectInput | undefined = MemoSelectInput,
  Key extends keyof NoInfer<Item> & string = never,
>(
  config: MemoConfig<Item, Result, Context, Select, Key>,
): MemoField<Item, Result, Context, NormalizeMemoSelect<Select>> {
  const { select } = config;
  return {
    args: config.args,
    kind: 'computed' as const,
    ...fieldAuthorization<Item, Context | undefined, Key>(config.authorize),
    resolve: config.resolve,
    ...(select && memoSelect(select)),
  } as MemoField<Item, Result, Context, NormalizeMemoSelect<Select>>;
}

type NonNullish<T> = Exclude<T, null | undefined>;

type WithNullish<Original, Value> = null extends Original
  ? undefined extends Original
    ? Value | null | undefined
    : Value | null
  : undefined extends Original
    ? Value | undefined
    : Value;

type ResolverResult<Field> =
  Field extends ResolverField<AnyRecord, any, any>
    ? Field['authorize'] extends ResolverAuthorize<any, any>
      ? Awaited<ReturnType<Field['resolve']>> | null
      : Awaited<ReturnType<Field['resolve']>>
    : never;

type MemoResult<Field> =
  Field extends AnyMemoField<AnyRecord>
    ? Field['authorize'] extends ResolverAuthorize<any, any>
      ? Awaited<ReturnType<Field['resolve']>> | null
      : Awaited<ReturnType<Field['resolve']>>
    : never;

type RelationResult<ItemField, Row> =
  NonNullish<ItemField> extends ReadonlyArray<unknown>
    ? WithNullish<ItemField, Array<Row>>
    : WithNullish<ItemField, Row>;

export type ViewFieldConfig<V extends DataView<AnyRecord>> = V extends {
  readonly [dataViewFieldsKey]: infer Fields;
}
  ? Fields
  : V['fields'];

type RawFieldResult<
  Item extends AnyRecord,
  Key extends PropertyKey,
  Field extends DataField<Item>,
> = Field extends true
  ? Key extends keyof Item
    ? Item[Key]
    : never
  : Field extends ReferenceField<infer V>
    ? RawDataViewResult<V> | null
    : Field extends OwnerList<infer Views>
      ? Array<
          {
            [Name in keyof Views]: RawDataViewResult<Views[Name]> & { __typename: Name };
          }[keyof Views]
        >
      : Field extends DataView<any>
        ? Key extends keyof Item
          ? RelationResult<Item[Key], RawDataViewResult<Field>>
          : never
        : Field extends AnyMemoField<Item>
          ? MemoResult<Field>
          : Field extends ResolverField<Item, any, any>
            ? ResolverResult<Field>
            : never;

/** @internal Resolved values before transport serialization. */
export type RawDataViewResult<V extends DataView<AnyRecord>> =
  V extends DataView<infer Item>
    ? {
        [K in keyof ViewFieldConfig<V>]: RawFieldResult<Item, K, ViewFieldConfig<V>[K]>;
      }
    : never;

/** The serializable result inferred from a server data view. */
export type DataViewResult<V extends DataView<AnyRecord>> = Serializable<RawDataViewResult<V>>;

type WithTypename<T, Name extends string> = T & { __typename: Name };

/**
 * Resolved entity type from a data view for client use.
 */
export type Entity<
  TView extends DataView<AnyRecord>,
  Name extends string,
  Replacements extends Record<string, unknown> = Record<never, never>,
> = WithTypename<Omit<DataViewResult<TView>, keyof Replacements> & Replacements, Name>;

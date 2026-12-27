import {
  isReference,
  isOwnerList,
  type DataView,
  type PolymorphicList,
  type ListViews,
} from '../data-view.ts';

type AnyRecord = Record<string, unknown>;
type AnyDataView = DataView<any>;

type RelationDescriptor =
  | { listOf: string; possibleTypes?: ReadonlyArray<string> }
  | { type: string };

type FateTypeConfig = {
  fields?: Record<string, RelationDescriptor>;
  possibleTypes?: ReadonlyArray<string>;
  type: string;
};

export const isDataView = (value: unknown): value is AnyDataView =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as { typeName?: unknown }).typeName === 'string' &&
  Boolean((value as { fields?: unknown }).fields) &&
  typeof (value as { fields?: unknown }).fields === 'object';

type RootConfig =
  | DataView<AnyRecord>
  | PolymorphicList
  | {
      procedure?: string;
      router?: string;
      view: DataView<AnyRecord> | PolymorphicList;
    };

export const lowerTypeName = (type: string) => type[0]?.toLowerCase() + type.slice(1);

const conflictingType = (name: string) =>
  new Error(`fate: Conflicting definitions for mixed list type '${name}'.`);

/**
 * Builds the schema object used by the Vite plugin from your data views and
 * root resolver configs.
 */
export const createSchema = (
  dataViews: ReadonlyArray<DataView<AnyRecord>>,
  roots: Record<string, RootConfig>,
) => {
  const rootSchema: Record<
    string,
    {
      kind: 'list' | 'query';
      procedure: string;
      router: string;
      type: string;
    }
  > = {};
  const fateTypes = new Map<string, FateTypeConfig>();
  const ownerLists = new Map<string, string | undefined>();
  const concrete = new Map<
    string,
    { fields: Record<string, RelationDescriptor>; visited: Set<DataView<AnyRecord>['fields']> }
  >();

  const ensureMixedType = (type: string, views: ListViews): ReadonlyArray<string> => {
    if (concrete.has(type)) {
      throw conflictingType(type);
    }
    const possibleTypes = Object.values(views).map(ensureType).sort();
    const existing = fateTypes.get(type);
    if (existing) {
      if (
        existing.possibleTypes?.length !== possibleTypes.length ||
        !existing.possibleTypes.every((member, index) => member === possibleTypes[index])
      ) {
        throw conflictingType(type);
      }
    } else {
      fateTypes.set(type, { possibleTypes, type });
    }
    return possibleTypes;
  };

  const ensureType = (view: DataView<AnyRecord>): string => {
    const typeName = view.typeName;

    const existing = fateTypes.get(typeName);
    if (existing?.possibleTypes) {
      throw conflictingType(typeName);
    }

    let definition = concrete.get(typeName);
    if (!definition) {
      definition = { fields: {}, visited: new Set() };
      concrete.set(typeName, definition);
    }
    // A getter can wrap the same fields in a fresh list on each visit.
    const { fields, visited } = definition;
    if (visited.has(view.fields)) {
      return typeName;
    }
    visited.add(view.fields);

    for (const [field, child] of Object.entries(view.fields)) {
      const key = `${typeName}.${field}`;
      const ownerList = isOwnerList(child) ? child : undefined;
      if (ownerLists.has(key) && ownerLists.get(key) !== ownerList?.typeName) {
        throw conflictingType(key);
      }
      ownerLists.set(key, ownerList?.typeName);
      if (ownerList) {
        fields[field] = {
          listOf: ownerList.typeName,
          possibleTypes: ensureMixedType(ownerList.typeName, ownerList.views),
        };
      } else if (isReference(child)) {
        fields[field] = { type: ensureType(child.view) };
      } else if (isDataView(child)) {
        const relationType = ensureType(child);
        fields[field] = child.kind === 'list' ? { listOf: relationType } : { type: relationType };
      }
    }

    const descriptor: FateTypeConfig = { type: typeName };
    if (Object.keys(fields).length) {
      descriptor.fields = fields;
    }

    fateTypes.set(typeName, descriptor);

    return typeName;
  };

  for (const view of dataViews) {
    const typeName = view.typeName;

    if (!typeName) {
      throw new Error('Data view is missing a type name.');
    }
    ensureType(view);
  }

  for (const [name, root] of Object.entries(roots)) {
    const config = 'view' in root ? root : { view: root };
    const view = config.view;

    if (!view.typeName) {
      throw new Error(`Root "${name}" is missing a data view.`);
    }

    const type = view.typeName;
    if ('views' in view) {
      ensureMixedType(type, view.views);
    } else {
      ensureType(view);
    }
    const isList = view.kind === 'list';

    const router = config.router ?? lowerTypeName(type);

    if (!router) {
      throw new Error(`Root "${name}" is missing a router name.`);
    }

    rootSchema[name] = {
      kind: isList ? 'list' : 'query',
      procedure: config.procedure ?? (isList ? 'list' : name),
      router,
      type,
    };
  }

  return {
    roots: rootSchema,
    types: Array.from(fateTypes.values()),
  } as const;
};

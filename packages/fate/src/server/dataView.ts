import { isReference, isOwnerList, type OwnerList } from '../data-view.ts';
import type { MemoField, MemoSelection, DataField, DataView, ResolverField } from '../data-view.ts';
import { optimisticSnapshotKey } from '../optimistic-snapshot.ts';
import { FateRequestError } from '../protocol.ts';
import { isRecord } from '../record.ts';
import { SelectionArgs, AnyRecord } from '../types.ts';
import {
  isConnectionResult,
  nestedWindow,
  pageLimit,
  toConnectionResult,
  type ConnectionResult,
  type ConnectionWindow,
} from './connection.ts';
import { fieldBatches, type FieldBatch } from './fieldBatches.ts';
import { toPrismaSelect } from './prismaSelect.ts';
import { getScopedArgs } from './queryArgs.ts';
import type { ReferenceSelection, ReferenceValues } from './references.ts';
export * from '../data-view.ts';

const computedStateKey = Symbol('__fate__ComputedState');

type SelectedViewNode<Context> = {
  args?: AnyRecord;
  batches?: Array<FieldBatch<Context>>;
  computeds: Map<string, MemoField<AnyRecord, any, Context>>;
  fieldArgs?: Record<string, AnyRecord>;
  ownerLists?: Map<string, { list: OwnerList; select: Set<string> }>;
  path: string | null;
  referenceFields?: Map<string, string>;
  references?: Map<string, ReferenceSelection>;
  relations: Map<string, SelectedViewNode<Context>>;
  resolvers: Map<string, ResolverField<AnyRecord, any, Context>>;
  selectedFields: Set<string>;
  view: DataView<AnyRecord>;
  window?: ConnectionWindow;
};

export type ViewPlanNode<Context = unknown> = SelectedViewNode<Context>;

export type ViewPlan<Item extends AnyRecord = AnyRecord, Context = unknown> = {
  args?: AnyRecord;
  ctx?: Context;
  resolve: (item: Item) => Promise<AnyRecord>;
  resolveMany: (items: Array<AnyRecord>) => Promise<Array<AnyRecord>>;
  root: ViewPlanNode<Context>;
  selectedPaths: ReadonlySet<string>;
  view: DataView<Item>;
};

const isResolverField = <Item extends AnyRecord, Context>(
  field: DataField<Item>,
): field is ResolverField<Item, unknown, Context> =>
  Boolean(field) && typeof field === 'object' && 'kind' in field && field.kind === 'resolver';

const isComputedField = <Item extends AnyRecord, Context>(
  field: DataField<Item>,
): field is MemoField<Item, unknown, Context> =>
  Boolean(field) && typeof field === 'object' && 'kind' in field && field.kind === 'computed';

const isDataViewField = (field: DataField<AnyRecord>): field is DataView<AnyRecord> =>
  Boolean(field) && typeof field === 'object' && 'fields' in field;

const readPath = (value: unknown, segments: ReadonlyArray<string>, reference = false): unknown => {
  if (reference && typeof value === 'symbol') {
    throw new Error('fate: A memo dependency failed.');
  }
  const [name, ...tail] = segments;
  if (name === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => readPath(entry, segments));
  }
  return isRecord(value) ? readPath(value[name], tail, reference) : undefined;
};

type ComputedState = Record<string, Record<string, unknown>>;

const getComputedState = (item: AnyRecord): ComputedState | undefined =>
  (item as typeof item & { [computedStateKey]?: ComputedState })[computedStateKey];

export const attachComputedState = <Item extends AnyRecord>(
  item: Item,
  field: string,
  deps: Record<string, unknown>,
): Item => {
  const state = getComputedState(item) ?? {};
  state[field] = {
    ...(state[field] ?? {}),
    ...deps,
  };

  Object.defineProperty(item, computedStateKey, {
    configurable: true,
    enumerable: false,
    value: state,
    writable: true,
  });

  return item;
};

const getComputedDeps = <Context>(
  item: AnyRecord,
  field: string,
  select: Record<string, MemoSelection> | undefined,
  failures: ReadonlyMap<string, unknown> | undefined,
  { item: raw, node, options: { references } }: ResolveOptions<AnyRecord, Context>,
) => {
  const attached = getComputedState(item)?.[field] ?? {};
  const deps = { ...attached };

  if (!select) {
    return deps;
  }

  for (const [name, selection] of Object.entries(select)) {
    if (deps[name] !== undefined) {
      continue;
    }

    if (selection.kind === 'count') {
      deps[name] = readPath(item, `_count.${selection.relation}`.split('.')) ?? 0;
      continue;
    }

    const path = selection.path.split('.');
    if (failures?.has(path[0])) {
      throw new Error('fate: A memo dependency failed.');
    }
    const link = node.referenceFields?.get(path[0]);
    const reference = link && references?.get(link);
    deps[name] = reference
      ? readPath(reference.get(raw)?.record ?? null, path.slice(1), true)
      : readPath(item, path);
  }

  return deps;
};

export const filterToViewFields = (
  item: unknown,
  view: DataView<AnyRecord>,
  selectedPaths: ReadonlySet<string>,
  prefix: string | null = null,
  maskReferences = false,
): AnyRecord => {
  if (!isRecord(item)) {
    return item as AnyRecord;
  }

  const filtered: AnyRecord = {};
  if (Object.hasOwn(item, optimisticSnapshotKey)) {
    filtered[optimisticSnapshotKey] = item[optimisticSnapshotKey];
  }

  for (const [field, config] of Object.entries(view.fields)) {
    const path = prefix ? `${prefix}.${field}` : field;

    // The ID also belongs to nested records when masking memo-only dependencies.
    let hasSelection =
      (maskReferences && field === 'id' && config === true) || selectedPaths.has(path);

    if (!hasSelection) {
      for (const selected of selectedPaths) {
        if (selected.startsWith(`${path}.`)) {
          hasSelection = true;
          break;
        }
      }
    }

    if (!hasSelection) {
      continue;
    }

    if (!(field in item)) {
      continue;
    }

    const value = item[field];

    if (maskReferences) {
      // Only references can carry hidden dependencies here. Embedded relations
      // have already been projected by the target's own plan.
      filtered[field] =
        isReference(config) && isRecord(value)
          ? filterToViewFields(value, config.view, selectedPaths, path, true)
          : value;
      continue;
    }

    if (isDataViewField(config)) {
      if (isConnectionResult(value)) {
        filtered[field] = {
          ...value,
          items: value.items.map((entry) => ({
            ...entry,
            node: isRecord(entry.node)
              ? (filterToViewFields(entry.node, config, selectedPaths, path) as AnyRecord)
              : (entry.node as AnyRecord),
          })),
        } satisfies ConnectionResult<AnyRecord>;
        continue;
      }

      if (Array.isArray(value)) {
        filtered[field] = value.map((entry) =>
          isRecord(entry) ? filterToViewFields(entry, config, selectedPaths, path) : entry,
        );
        continue;
      }

      if (isRecord(value)) {
        filtered[field] = filterToViewFields(value, config, selectedPaths, path);
        continue;
      }
    }

    filtered[field] = value;
  }

  return filtered;
};

export type FieldFailureHandler = (error: unknown, path: string) => unknown;

type ResolveOptions<Item extends AnyRecord, Context> = {
  item: Item;
  node: SelectedViewNode<Context>;
  options: {
    context?: Context;
    fieldFailure?: FieldFailureHandler;
    references?: ReferenceValues;
  };
};

const createSelectedNode = <Context>(
  view: DataView<AnyRecord>,
  path: string | null,
  args?: AnyRecord,
): SelectedViewNode<Context> => ({
  args,
  computeds: new Map(),
  path,
  relations: new Map(),
  resolvers: new Map(),
  selectedFields: new Set(),
  view,
});

// A reference dependency reads one declared leaf through a chain of references.
// Never fall back to the parent's unverified stub or hand a memo sibling fields.
function referenceDependency(
  view: DataView<AnyRecord>,
  parts: Array<string>,
  ancestors?: Array<[DataView<AnyRecord>, string]>,
) {
  let references = 0;
  for (let index = 0; index < parts.length; index++) {
    const field = view.fields[parts[index]];
    if (isReference(field)) {
      references++;
      view = field.view;
    } else if (isDataViewField(field)) {
      view = field;
    } else {
      if (!references || references !== index || index !== parts.length - 1) {
        break;
      }
      if (field === true || isResolverField(field)) {
        return true;
      }
      if (isComputedField(field)) {
        const chain = ancestors ?? [];
        const name = parts[index];
        if (chain.some(([owner, key]) => owner.fields === view.fields && key === name)) {
          throw new Error(`fate: Circular memo dependency on '${name}'.`);
        }
        chain.push([view, name]);
        for (const dep of Object.values(field.select ?? {})) {
          if (dep.kind === 'field') {
            referenceDependency(view, dep.path.split('.'), chain);
          }
        }
        chain.pop();
        return true;
      }
      break;
    }
  }
  if (!references) {
    return false;
  }
  throw new Error(
    `fate: Unsupported reference memo dependency '${parts.join('.')}'. Select a single field through references.`,
  );
}

const assignPath = <Context>(
  node: SelectedViewNode<Context>,
  segments: Array<string>,
  path: string | null,
  selectionArgs: SelectionArgs | undefined,
  selectedPaths: Set<string>,
  view: DataView<AnyRecord>,
  maxPageSize?: number,
  root = node,
  dependency = false,
) => {
  if (segments.length === 0) {
    return;
  }

  const [segment, ...rest] = segments;
  const field = view.fields[segment];

  if (!field) {
    return;
  }

  const nextPath = path ? `${path}.${segment}` : segment;

  if (field === true) {
    if (rest.length === 0) {
      node.selectedFields.add(segment);
      selectedPaths.add(nextPath);
    }
    return;
  }

  if (selectionArgs && !rest.length) {
    const args = getScopedArgs(selectionArgs, nextPath);
    if (args) {
      (node.fieldArgs ??= Object.create(null))[segment] = args;
    }
  }
  if (isResolverField(field)) {
    if (rest.length === 0) {
      node.resolvers.set(segment, field);
      selectedPaths.add(nextPath);
    }
    return;
  }

  if (isComputedField(field)) {
    if (rest.length === 0) {
      for (const dep of Object.values(field.select ?? {})) {
        if (dep.kind !== 'field') {
          continue;
        }
        if (dep.args) {
          throw new Error(
            'fate: Parameterized memo dependencies are only supported in client schemas.',
          );
        }
        const parts = dep.path.split('.');
        if (referenceDependency(view, parts)) {
          assignPath(
            node,
            parts,
            path,
            selectionArgs,
            selectedPaths,
            view,
            maxPageSize,
            root,
            true,
          );
        }
      }
      node.computeds.set(segment, field);
      selectedPaths.add(nextPath);
    }
    return;
  }

  if (isReference(field)) {
    const references = (root.references ??= new Map());
    let selection = references.get(nextPath);
    if (!selection) {
      selection = { field, name: segment, select: new Set(['id']) };
      references.set(nextPath, selection);
      (node.referenceFields ??= new Map()).set(segment, nextPath);
      node.selectedFields.add(field.from ?? segment);
    }
    if (dependency) {
      (selection.dependencies ??= new Set()).add(rest.join('.'));
    } else {
      selectedPaths.add(nextPath);
      if (rest.length) {
        selection.select.add(rest.join('.'));
      }
    }
    return;
  }

  if (isOwnerList(field)) {
    // These fields come from the page query, never a column or ORM relation.
    const lists = (root.ownerLists ??= new Map());
    let selection = lists.get(nextPath);
    if (!selection) {
      selection = { list: field, select: new Set() };
      lists.set(nextPath, selection);
    }
    if (rest.length) {
      selection.select.add(rest.join('.'));
    }
    return;
  }

  if (isDataViewField(field)) {
    let relationNode = node.relations.get(segment);
    if (!relationNode) {
      relationNode = createSelectedNode(field, nextPath, getScopedArgs(selectionArgs, nextPath));
      if (field.kind === 'list') {
        relationNode.window = nestedWindow(relationNode.args, maxPageSize);
      }
      node.relations.set(segment, relationNode);
    }

    if (field.fields.id === true) {
      relationNode.selectedFields.add('id');
      selectedPaths.add(`${nextPath}.id`);
    }

    if (rest.length === 0) {
      selectedPaths.add(nextPath);
      return;
    }

    assignPath(
      relationNode,
      rest,
      nextPath,
      selectionArgs,
      selectedPaths,
      field,
      maxPageSize,
      root,
    );
  }
};

const resolveNode = async <Item extends AnyRecord, Context>(
  options: ResolveOptions<Item, Context>,
): Promise<AnyRecord> => {
  const { item, node, options: resolverOptions } = options;
  if (!isRecord(item)) {
    return item;
  }

  // Records outside the page only supply cursors. Their references were never read.
  if (node.referenceFields && resolverOptions.references) {
    for (const path of node.referenceFields.values()) {
      if (!resolverOptions.references.get(path)?.has(item)) {
        return { id: item.id };
      }
    }
  }
  let result: AnyRecord | null = null;
  // Keep failure markers out of application resolvers and authorization checks.
  let failures: Map<string, unknown> | undefined;

  const assign = (key: string, value: unknown) => {
    if (!result) {
      result = { ...item };
      const state = getComputedState(item);
      if (state) {
        Object.defineProperty(result, computedStateKey, {
          configurable: true,
          enumerable: false,
          value: state,
          writable: true,
        });
      }
    }
    result[key] = value;
  };

  const getItem = () => result ?? item;

  if (node.resolvers.size || node.computeds.size) {
    const { context, fieldFailure } = resolverOptions;
    const resolveField = async ([field, definition]: FieldBatch<Context>[number]) => {
      const source = getItem();
      const args = node.fieldArgs?.[field];
      if (definition.authorize && !(await definition.authorize(source, context, args))) {
        return { field, value: null };
      }
      try {
        const value =
          definition.kind === 'resolver'
            ? await definition.resolve(source, context, args)
            : await definition.resolve(
                source,
                getComputedDeps(source, field, definition.select, failures, options) as never,
                context,
                args,
              );
        return { field, value };
      } catch (error) {
        if (!fieldFailure || field === 'id' || error instanceof FateRequestError) {
          throw error;
        }
        return { error, field, fieldFailure };
      }
    };
    for (const batch of (node.batches ??= fieldBatches(node))) {
      // Siblings see the same input. Apply values and failures in selection order.
      const results =
        batch.length === 1
          ? [await resolveField(batch[0])]
          : await Promise.all(batch.map(resolveField));
      for (const result of results) {
        if (result.fieldFailure) {
          const { field } = result;
          const path = node.path ? node.path + '.' + field : field;
          (failures ??= new Map()).set(field, result.fieldFailure(result.error, path));
        } else {
          // Even undefined must replace a stored value with the same name.
          assign(result.field, result.value);
        }
      }
    }
  }

  for (const [field, relationNode] of node.relations) {
    const current = getItem()[field];

    if (isConnectionResult(current)) {
      const resolvedItems = await Promise.all(
        current.items.map(async (entry) => ({
          ...entry,
          node: await resolveNode({
            item: entry.node as AnyRecord,
            node: relationNode,
            options: resolverOptions,
          }),
        })),
      );

      const changed = resolvedItems.some(
        (value, index) => value.node !== current.items[index]?.node,
      );
      if (changed) {
        assign(field, { ...current, items: resolvedItems });
      }
      continue;
    }

    if (Array.isArray(current)) {
      const resolved = await Promise.all(
        current.map((entry) =>
          resolveNode({
            item: entry as AnyRecord,
            node: relationNode,
            options: resolverOptions,
          }),
        ),
      );

      const changed = resolved.some((value, index) => value !== current[index]);
      if (changed) {
        assign(field, resolved);
      }
      continue;
    }

    if (current && typeof current === 'object') {
      const resolved = await resolveNode({
        item: current as AnyRecord,
        node: relationNode,
        options: resolverOptions,
      });

      if (resolved !== current) {
        assign(field, resolved);
      }
    }
  }

  if (node.referenceFields) {
    for (const [name, path] of node.referenceFields) {
      assign(name, resolverOptions.references?.get(path)?.get(item)?.value ?? null);
    }
  }
  if (failures) {
    for (const [field, failure] of failures) {
      assign(field, failure);
    }
  }
  return result ?? item;
};

/**
 * Builds a generic execution plan for a client's selection against a server
 * data view.
 */
export function createViewPlan<Item extends AnyRecord, Context = unknown>({
  args,
  ctx,
  fieldFailure,
  maxPageSize,
  nestedCursorApplied,
  select: initialSelect,
  selectionArgs,
  view,
}: {
  args?: AnyRecord;
  ctx?: Context;
  fieldFailure?: FieldFailureHandler;
  maxPageSize?: number;
  nestedCursorApplied?: boolean | 'auto';
  select: Iterable<string>;
  selectionArgs?: SelectionArgs;
  view: DataView<Item>;
}) {
  const selectedPaths = new Set<string>();
  selectedPaths.add('id');
  const root = createSelectedNode(view, null, args);
  root.selectedFields.add('id');

  for (const path of initialSelect) {
    if (!path) {
      continue;
    }

    assignPath(root, path.split('.'), null, selectionArgs, selectedPaths, view, maxPageSize);
  }

  const resolve = async (item: Item, references?: ReferenceValues): Promise<AnyRecord> =>
    toConnectionResult(
      filterToViewFields(
        await resolveNode({
          item,
          node: root,
          options: { context: ctx, fieldFailure, references },
        }),
        root.view,
        selectedPaths,
      ),
      root,
      nestedCursorApplied,
    );

  return {
    args,
    ctx,
    resolve: (item: Item) => resolve(item),
    resolveMany: (
      items: Array<AnyRecord>,
      references?: ReferenceValues,
    ): Promise<Array<AnyRecord>> =>
      Promise.all(items.map((item) => resolve(item as Item, references))),
    root,
    selectedPaths,
    view,
  } satisfies ViewPlan<Item, Context>;
}

/**
 * Builds a resolver that applies a client's selection to a server data view,
 * filtering fields, running nested resolvers, and shaping Prisma selects.
 */
export function createResolver<Item extends AnyRecord, Context = unknown>({
  args,
  ctx,
  maxPageSize,
  select,
  selectionArgs,
  view,
}: {
  args?: AnyRecord;
  ctx?: Context;
  maxPageSize?: number;
  select: Iterable<string>;
  selectionArgs?: SelectionArgs;
  view: DataView<Item>;
}) {
  // Standalone resolvers accept either the selected Prisma page or an in-memory array.
  const plan = createViewPlan({
    args,
    ctx,
    maxPageSize: pageLimit(maxPageSize),
    nestedCursorApplied: 'auto',
    select,
    selectionArgs,
    view,
  });
  if (plan.root.references) {
    throw new Error('fate: Use createSourcePlan with a registry for reference.');
  }
  if (plan.root.ownerLists) {
    throw new Error('fate: Use createSourcePlan with a registry for queryByOwner.');
  }

  return {
    resolve: plan.resolve,
    resolveMany: (items: Array<AnyRecord>) => plan.resolveMany(items),
    select: toPrismaSelect(plan),
  };
}

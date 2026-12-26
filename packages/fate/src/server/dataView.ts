import { getArgsAtPath } from '../args.ts';
import {
  memoInputs,
  type MemoProjection,
  isReference,
  isOwnerList,
  type OwnerList,
} from '../data-view.ts';
import type {
  FieldSelection,
  MemoField,
  DataField,
  DataView,
  ResolverField,
} from '../data-view.ts';
import { policyKeys } from '../field-authorization.ts';
import { keyPart } from '../key.ts';
import { optimisticSnapshotKey } from '../optimistic-snapshot.ts';
import { FateRequestError } from '../protocol.ts';
import { isDate, isRecord, setRecordValue } from '../record.ts';
import { SelectionArgs, AnyRecord } from '../types.ts';
import {
  completeConnection,
  connectionPage,
  cursorMode,
  fromWindow,
  isConnectionResult,
  nestedWindow,
  pageLimit,
  selectPage,
  type ConnectionResult,
  type ConnectionWindow,
  type CursorMode,
  type Page,
} from './connection.ts';
import { fieldBatches, type FieldBatch, type MemoInput } from './fieldBatches.ts';
import { isGraphTarget } from './graph.ts';
import { assertCompleteRow, copySource, rowFailures } from './partial-row.ts';
import { toPrismaSelect, type CountGroups } from './prismaSelect.ts';
import { getScopedArgs, fieldArgs } from './queryArgs.ts';
import type { CursorProjection, ReferenceSelection, ReferenceValues } from './references.ts';
import { isPromise } from './validation.ts';
export * from '../data-view.ts';

export const cursorPlan = Symbol('fate.cursorPlan');
const computedStateKey = Symbol('__fate__ComputedState');

export const dynamicColumns = Symbol('fate.dynamicColumns');

type SelectedViewNode<Context> = {
  args?: AnyRecord;
  batches?: Array<FieldBatch<Context>>;
  computeds: Map<string, MemoField<AnyRecord, any, Context>>;
  counts?: { groups?: CountGroups };
  [cursorPlan]?: CursorInputs<Context>;
  [dynamicColumns]?: string | null;
  fieldArgs?: Record<string, AnyRecord>;
  ownerLists?: Map<string, { list: OwnerList; select: Set<string> }>;
  path: string | null;
  policyOnly?: Set<string>;
  referenceFields?: Map<string, string>;
  references?: Map<string, ReferenceSelection>;
  relations: Map<string, SelectedViewNode<Context>>;
  resolvers: Map<string, ResolverField<AnyRecord, any, Context>>;
  selectedFields: Set<string>;
  storedColumns?: Array<string>;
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

export const isResolverField = <Item extends AnyRecord, Context>(
  field: DataField<Item>,
): field is ResolverField<Item, unknown, Context> =>
  Boolean(field) && typeof field === 'object' && 'kind' in field && field.kind === 'resolver';

export const isComputedField = <Item extends AnyRecord, Context>(
  field: DataField<Item>,
): field is MemoField<Item, unknown, Context> =>
  Boolean(field) && typeof field === 'object' && 'kind' in field && field.kind === 'computed';

const isDataViewField = (field: DataField<AnyRecord>): field is DataView<AnyRecord> =>
  Boolean(field) && typeof field === 'object' && 'fields' in field;

const readPath = (
  value: unknown,
  segments: ReadonlyArray<string>,
  resolved = false,
  index = 0,
): unknown => {
  if ((resolved && typeof value === 'symbol') || value instanceof Error) {
    throw new Error('fate: A memo dependency failed.');
  }
  const name = segments[index];
  if (name === undefined) {
    return value;
  }
  if (resolved && isConnectionResult(value)) {
    return value.items.map(({ node }) => readPath(node, segments, true, index));
  }
  if (Array.isArray(value)) {
    return value.map((entry) => readPath(entry, segments, resolved, index));
  }
  return isRecord(value) ? readPath(value[name], segments, resolved, index + 1) : undefined;
};

function projectMemo(value: unknown, fields: Record<string, FieldSelection>): MemoProjection {
  if (value == null) {
    return value;
  }
  if (isConnectionResult(value)) {
    return value.items.map(({ node }) => projectMemo(node, fields));
  }
  if (Array.isArray(value)) {
    return value.map((row) => projectMemo(row, fields));
  }
  if (!isRecord(value)) {
    throw new Error('fate: A memo dependency failed.');
  }
  const result: AnyRecord = {};
  for (const name in fields) {
    const { children, path } = fields[name];
    const child = value[path];
    if (typeof child === 'symbol' || child instanceof Error) {
      throw new Error('fate: A memo dependency failed.');
    }
    setRecordValue(result, name, children ? projectMemo(child, children) : child);
  }
  return result;
}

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
  result: AnyRecord,
  field: string,
  inputs: ReadonlyArray<MemoInput>,
  failures: ReadonlyMap<string, unknown> | undefined,
  { item, node, options: { references } }: ResolveOptions<AnyRecord, Context>,
) => {
  const deps: AnyRecord = {};
  for (const { children, kind, name, path } of inputs) {
    if (kind === 'count') {
      const attached = getComputedState(item)?.[field]?.[name];
      // A single _count value cannot satisfy separate filters on one relation.
      if (attached == null && (node.counts?.groups?.get(path[1])?.size ?? 0) > 1) {
        throw new Error(
          `fate: Missing filtered count for '${node.view.typeName}.${path[1]}' in '${field}'.`,
        );
      }
      deps[name] = attached ?? readPath(item, path) ?? 0;
    } else if (kind === 'stored') {
      deps[name] = readPath(item, path);
    } else {
      const key = path[0];
      if (failures?.has(key)) {
        throw new Error('fate: A memo dependency failed.');
      }
      const link = node.referenceFields?.get(key);
      if (link) {
        deps[name] = readPath(references?.get(link)?.get(item)?.record ?? null, path, true, 1);
      } else {
        if (!Object.hasOwn(result, key) && (node.computeds.has(key) || node.resolvers.has(key))) {
          throw new Error(`fate: Unresolved memo dependency '${key}'.`);
        }
        deps[name] = readPath(result, path, true);
      }
    }
    if (children) {
      deps[name] = projectMemo(deps[name], children);
    }
  }
  return deps;
};

type Project = (item: unknown) => AnyRecord;

// Resolve the public shape once per plan. Only selected relations need their
// getters evaluated, including for recursive views.
export function createProjection(
  view: DataView<AnyRecord>,
  selectedPaths: ReadonlySet<string>,
  maskReferences = false,
  prefix = '',
  fieldFailure?: FieldFailureHandler,
): Project {
  const fields: Array<{ field: string; project?: Project }> = [];
  for (const field of Object.keys(view.fields)) {
    const path = prefix + field;
    if (
      !selectedPaths.has(path) &&
      !(maskReferences && field === 'id' && view.fields.id === true)
    ) {
      const start = path + '.';
      let found = false;
      for (const selected of selectedPaths) {
        if (selected.startsWith(start)) {
          found = true;
          break;
        }
      }
      if (!found) {
        continue;
      }
    }
    const config = view.fields[field];
    // Embedded relations on a reference have already been projected by
    // the target's plan. Only references can carry hidden dependencies here.
    const child = maskReferences
      ? isReference(config)
        ? config.view
        : undefined
      : isDataViewField(config)
        ? config
        : undefined;
    fields.push({
      field,
      project:
        child && createProjection(child, selectedPaths, maskReferences, path + '.', fieldFailure),
    });
  }

  return (item) => {
    if (!isRecord(item)) {
      return item as AnyRecord;
    }
    const filtered: AnyRecord = {};
    if (Object.hasOwn(item, optimisticSnapshotKey)) {
      filtered[optimisticSnapshotKey] = item[optimisticSnapshotKey];
    }
    const errors = rowFailures(item);
    for (const { field, project } of fields) {
      const value = errors?.[field] ?? item[field];
      if (value === undefined && !(field in item)) {
        continue;
      }
      if (value instanceof Error) {
        if (!fieldFailure || field === 'id' || value instanceof FateRequestError) {
          throw value;
        }
        filtered[field] = fieldFailure(value, prefix + field);
      } else if (!project) {
        filtered[field] = value;
      } else if (maskReferences) {
        filtered[field] = project(value);
      } else if (isConnectionResult(value)) {
        filtered[field] = {
          ...value,
          items: value.items.map((entry) => ({
            ...entry,
            node: project(entry.node),
          })),
        } satisfies ConnectionResult<AnyRecord>;
      } else {
        filtered[field] = Array.isArray(value) ? value.map(project) : project(value);
      }
    }
    return filtered;
  };
}

export type FieldFailureHandler = (error: unknown, path: string) => unknown;

type ResolveOptions<Item extends AnyRecord, Context> = {
  item: Item;
  node: SelectedViewNode<Context>;
  options: {
    context?: Context;
    fieldFailure?: FieldFailureHandler;
    mode: CursorMode;
    references?: ReferenceValues;
  };
  prepared?: AnyRecord;
  prior?: ViewPlanNode<Context>;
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

export type Ancestors = Array<[DataView<AnyRecord>, string]>;

function enterMemo(chain: Ancestors, view: DataView<AnyRecord>, name: string) {
  if (chain.some(([owner, key]) => owner.fields === view.fields && key === name)) {
    throw new Error(`fate: Circular memo dependency on '${name}'.`);
  }
  chain.push([view, name]);
}

// Both request preflight and execution follow the same dependencies.
// Counts and the memo's own stored input are handled by the source plan.
export function visitMemoInputs<Context>(
  chain: Ancestors,
  view: DataView<AnyRecord>,
  name: string,
  field: MemoField<AnyRecord, unknown, Context>,
  visit: (path: string) => void,
  node?: ViewPlanNode<Context>,
) {
  enterMemo(chain, view, name);
  for (const dep of memoInputs(field)) {
    if (dep.kind === 'count') {
      if (node) {
        node.counts ??= {};
      }
    } else if (dep.args) {
      throw new Error(
        'fate: Parameterized memo dependencies are only supported in client schemas.',
      );
    } else if (dep.path === name || dep.path.startsWith(name + '.')) {
      node?.selectedFields.add(dep.path);
    } else {
      visit(dep.path);
    }
  }
  chain.pop();
}

// References start a separate plan at execution time. Follow the target's
// dependencies here as well so cycles cannot cross that plan boundary.
function validateDependency(
  view: DataView<AnyRecord>,
  parts: Array<string>,
  chain: Ancestors,
  checked?: Map<DataView<AnyRecord>['fields'], Set<string>>,
) {
  let references = 0;
  for (const [index, name] of parts.entries()) {
    const field = view.fields[name];
    if (isReference(field)) {
      references++;
      view = field.view;
    } else if (isDataViewField(field)) {
      // The owner resolves singular edges inside a graph reference, including
      // references published as ordinary object fields.
      if (references && field.kind !== 'list' && isGraphTarget(view)) {
        references++;
      }
      if (checked && field.kind === 'list' && isComputedField(field.fields.id)) {
        validateDependency(field, ['id'], chain, checked);
      }
      view = field;
    } else {
      if (
        references &&
        (references !== index ||
          index !== parts.length - 1 ||
          !(field === true || isResolverField(field) || isComputedField(field)))
      ) {
        break;
      }
      if ((references || checked) && isComputedField(field)) {
        checked ??= new Map();
        let fields = checked.get(view.fields);
        if (fields?.has(name)) {
          return;
        }
        if (!fields) {
          fields = new Set();
          checked.set(view.fields, fields);
        }
        enterMemo(chain, view, name);
        for (const dep of memoInputs(field)) {
          if (dep.kind === 'field') {
            const path = dep.path.split('.');
            if (path[0] !== name) {
              validateDependency(view, path, chain, checked);
            }
          }
        }
        chain.pop();
        fields.add(name);
      }
      return;
    }
  }
  if (references) {
    throw new Error(
      `fate: Unsupported reference memo dependency '${parts.join('.')}'. Select a single field through references.`,
    );
  }
}

type CursorInputs<Context> = {
  batches: Array<FieldBatch<Context>>;
  references: Map<string, Set<string>>;
  relations: Map<string, CursorInputs<Context>>;
  storedColumns: Array<string>;
};

// Capture only the ID's dependencies before other selections extend the same
// relations. Resolution still uses the final plan for policy and input checks.
function cursorInputs<Context>(
  node: ViewPlanNode<Context>,
  root: ViewPlanNode<Context>,
  references = new Map<string, Set<string>>(),
): CursorInputs<Context> {
  const relations = new Map<string, CursorInputs<Context>>();
  if (node.referenceFields) {
    for (const path of node.referenceFields.values()) {
      const selection = root.references!.get(path)!;
      references.set(path, new Set(['id', ...selection.dependencies!]));
    }
  }
  for (const [name, child] of node.relations) {
    relations.set(name, cursorInputs(child, root, references));
  }
  return { batches: fieldBatches(node), references, relations, storedColumns: storedColumns(node) };
}

type PlanningOptions<Context> = {
  ctx?: Context;
  maxPageSize?: number;
  mode: CursorMode;
  policies?: boolean;
  prepared?: ViewPlanNode<Context>;
  root: SelectedViewNode<Context>;
  selectedPaths: Set<string>;
  selectionArgs?: SelectionArgs;
};

const assignPath = <Context>(
  options: PlanningOptions<Context>,
  node: SelectedViewNode<Context>,
  [segment, ...rest]: Array<string>,
  ancestors?: Ancestors,
) => {
  const { ctx, maxPageSize, root, selectedPaths, selectionArgs } = options;
  const { path, view } = node;
  const field = view.fields[segment];
  const nextPath = path ? `${path}.${segment}` : segment;
  const prepared = node === root ? options.prepared : undefined;
  if (!field || field === true) {
    if (
      field &&
      !rest.length &&
      prepared?.selectedFields.has(segment) &&
      !prepared.policyOnly?.has(segment)
    ) {
      if (!ancestors) {
        selectedPaths.add(nextPath);
      }
      return;
    }
    if (ancestors) {
      node.selectedFields.add(rest.length ? [segment, ...rest].join('.') : segment);
    } else if (field && !rest.length) {
      node.selectedFields.add(segment);
      selectedPaths.add(nextPath);
    }
    return;
  }

  if (isResolverField(field) || isComputedField(field)) {
    if (!ancestors) {
      if (rest.length) {
        return;
      }
      selectedPaths.add(nextPath);
    }
    if (
      node.computeds.has(segment) ||
      node.resolvers.has(segment) ||
      prepared?.computeds.has(segment) ||
      prepared?.resolvers.has(segment)
    ) {
      return;
    }
    if (field[policyKeys]) {
      for (const key of field[policyKeys]) {
        const column = view.fields[key];
        if (isDataViewField(column) || isReference(column) || isOwnerList(column)) {
          throw new Error(
            `fate: Authorization for '${view.typeName}.${segment}' requires a stored column for '${key}'.`,
          );
        }
        if (!node.selectedFields.has(key)) {
          options.policies = true;
          (node.policyOnly ??= new Set()).add(key);
        }
      }
    }
    const args =
      field.args === undefined
        ? getScopedArgs(selectionArgs, nextPath)
        : fieldArgs(view.fields, field.args, getArgsAtPath(selectionArgs, nextPath));
    if (args) {
      (node.fieldArgs ??= Object.create(null))[segment] = args;
    }
    if (isResolverField(field)) {
      const select =
        typeof field.select === 'function' ? field.select({ args, context: ctx }) : field.select;
      if (select !== undefined) {
        if (!isRecord(select)) {
          throw new Error(`fate: Expected an input selection for '${view.typeName}.${segment}'.`);
        }
        for (const key of Object.keys(select)) {
          if (select[key] === true) {
            node.selectedFields.add(key);
          }
          // Dynamic column selections may differ for identical wire arguments.
          // Opaque ORM relation filters cannot safely share a source query.
          if (typeof field.select === 'function' && root[dynamicColumns] !== null) {
            root[dynamicColumns] =
              select[key] === true
                ? (root[dynamicColumns] ?? '') + keyPart(nextPath) + keyPart(key)
                : null;
          }
        }
      }
      node.resolvers.set(
        segment,
        typeof field.select === 'function' ? { ...field, select: select || undefined } : field,
      );
      return;
    }
    const chain = ancestors ?? [];
    visitMemoInputs(
      chain,
      view,
      segment,
      field,
      (path) => {
        const parts = path.split('.');
        if (parts.length > 1 || isReference(view.fields[parts[0]])) {
          validateDependency(view, parts, chain);
        }
        assignPath(options, node, parts, chain);
      },
      node,
    );
    node.computeds.set(segment, field);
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
    if (ancestors) {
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
    if (ancestors) {
      throw new Error(`fate: Unsupported owner list memo dependency '${nextPath}'.`);
    }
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
      // Generating list cursors requires the logical ID even if it is hidden.
      if (
        field.kind === 'list' &&
        (isComputedField(field.fields.id) || isResolverField(field.fields.id))
      ) {
        relationNode.selectedFields.add('id');
        assignPath(options, relationNode, ['id'], ancestors ?? []);
        if (options.mode !== 'positioned' && relationNode.window?.cursor !== undefined) {
          relationNode[cursorPlan] = cursorInputs(relationNode, root);
        }
      }
    }

    if (field.fields.id === true) {
      relationNode.selectedFields.add('id');
      if (!ancestors) {
        selectedPaths.add(`${nextPath}.id`);
      }
    }

    if (rest.length === 0) {
      if (ancestors) {
        const [owner, name] = ancestors.at(-1)!;
        throw new Error(
          `fate: Memo '${owner.typeName}.${name}' must select a field on '${nextPath}' instead of the whole relation.`,
        );
      }
      selectedPaths.add(nextPath);
      return;
    }

    assignPath(options, relationNode, rest, ancestors);
  }
};

const needsResolution = <Context>(node: SelectedViewNode<Context>) =>
  !!(node.computeds.size || node.resolvers.size || node.relations.size || node.referenceFields);

// Nested resolver projections are normally merged by the adapter. Retain their
// explicit inputs when a child policy requests the same column.
function includeResolverInputs<Context>(node: SelectedViewNode<Context>, select: AnyRecord) {
  for (const key in select) {
    const value = select[key];
    if (value === true && node.policyOnly?.has(key)) {
      node.selectedFields.add(key);
    } else if (isRecord(value)) {
      const child = node.relations.get(key);
      const nested = value.select ?? value.include;
      if (child && isRecord(nested)) {
        includeResolverInputs(child, nested);
      }
    }
  }
}

// Add policy columns last so explicit selections always win, in either order.
// An empty set marks a parent whose nested records contain private inputs.
function planPolicies<Context>(node: SelectedViewNode<Context>) {
  if (node.relations.size) {
    for (const resolver of node.resolvers.values()) {
      if (isRecord(resolver.select)) {
        includeResolverInputs(node, resolver.select);
      }
    }
  }
  if (node.policyOnly) {
    for (const key of node.policyOnly) {
      if (node.selectedFields.has(key)) {
        node.policyOnly.delete(key);
      } else {
        node.selectedFields.add(key);
      }
    }
    if (!node.policyOnly.size) {
      delete node.policyOnly;
    }
  }
  for (const child of node.relations.values()) {
    planPolicies(child);
    if (child.policyOnly) {
      node.policyOnly ??= new Set();
    }
  }
}

function callbackSource<Context>(item: AnyRecord, node: SelectedViewNode<Context>): AnyRecord {
  const source = copySource(item);
  for (const key of node.policyOnly!) {
    delete source[key];
  }
  for (const [name, child] of node.relations) {
    if (!child.policyOnly || rowFailures(item)?.[name]) {
      continue;
    }
    const value = item[name];
    if (value == null) {
      continue;
    }
    const mask = (record: unknown) => (isRecord(record) ? callbackSource(record, child) : record);
    source[name] = isConnectionResult(value)
      ? { ...value, items: value.items.map((entry) => ({ ...entry, node: mask(entry.node) })) }
      : Array.isArray(value)
        ? value.map(mask)
        : mask(value);
  }
  return source;
}

const policyInput = (item: AnyRecord, keys: ReadonlyArray<string>, type: string, field: string) => {
  const input: AnyRecord = {};
  for (const key of keys) {
    const value = Object.hasOwn(item, key) ? item[key] : undefined;
    if (
      value === undefined ||
      (key === 'id' && value === null) ||
      (value !== null && typeof value === 'object' && !isDate(value))
    ) {
      throw new Error(`fate: Authorization for '${type}.${field}' requires source field '${key}'.`);
    }
    setRecordValue(input, key, value);
  }
  return input;
};

// A nullable relation can be absent, but a source must supply every requested
// key before the resolver or its access check sees the record.
const checkResolverInputs = (
  item: unknown,
  select: AnyRecord,
  type: string,
  field: string,
): boolean => {
  let valid = true;
  if (Array.isArray(item)) {
    for (const row of item) {
      if (!checkResolverInputs(row, select, type, field)) {
        valid = false;
      }
    }
    return valid;
  }
  for (const key in select) {
    const requirement = select[key];
    if (!requirement) {
      continue;
    }
    const value =
      isRecord(item) && Object.hasOwn(item, key)
        ? (rowFailures(item)?.[key] ?? item[key])
        : undefined;
    if (value instanceof Error) {
      valid = false;
      continue;
    }
    if (value === undefined) {
      throw new Error(`fate: Resolver '${type}.${field}' requires source field '${key}'.`);
    }
    if (value !== null && isRecord(requirement)) {
      const nested = requirement.select ?? requirement.include;
      if (isRecord(nested) && !checkResolverInputs(value, nested, type, field)) {
        valid = false;
      }
    }
  }
  return valid;
};

// Cursor inputs are captured before planPolicies adds policy-only columns.
function storedColumns<Context>(node: SelectedViewNode<Context>, policyOnly?: Set<string>) {
  const columns: Array<string> = [];
  for (const path of node.selectedFields) {
    const dot = path.indexOf('.');
    const key = dot < 0 ? path : path.slice(0, dot);
    const config = node.view.fields[key];
    if ((!config || config === true) && !policyOnly?.has(key)) {
      columns.push(key);
    }
  }
  return columns;
}

const resolveNode = async <Item extends AnyRecord, Context>(
  options: ResolveOptions<Item, Context>,
  cursor?: CursorInputs<Context>,
): Promise<AnyRecord> => {
  const { item, node, options: resolverOptions } = options;
  if (!isRecord(item)) {
    return item;
  }

  // Records outside the page only supply cursors. Their references were never read.
  if (!cursor && node.referenceFields && resolverOptions.references) {
    for (const path of node.referenceFields.values()) {
      if (!resolverOptions.references.get(path)?.has(item)) {
        return { id: item.id };
      }
    }
  }
  if (!options.prepared && !needsResolution(node)) {
    return item;
  }

  // Only stored fields can enter the resolved record directly. In particular,
  // fetching a memo's own column never makes that column a field result.
  const errors = rowFailures(item);
  const result: AnyRecord = options.prepared ? { ...options.prepared } : {};
  if (Object.hasOwn(item, optimisticSnapshotKey)) {
    result[optimisticSnapshotKey] = item[optimisticSnapshotKey];
  }
  for (const key of cursor?.storedColumns ??
    (node.storedColumns ??= storedColumns(node, node.policyOnly))) {
    if (options.prepared && Object.hasOwn(options.prepared, key)) {
      continue;
    }
    const value = errors?.[key] ?? item[key];
    if (value !== undefined || key in item) {
      result[key] = value;
    }
  }

  for (const [field, relationNode] of node.relations) {
    if (!(field in item) || (cursor && !cursor.relations.has(field))) {
      continue;
    }
    const raw = errors?.[field] ?? item[field];
    if (raw instanceof Error) {
      result[field] = raw;
      continue;
    }
    const list = relationNode.view.kind === 'list';
    const window = relationNode.window;
    const resolveFields = needsResolution(relationNode);
    if (!resolveFields) {
      result[field] =
        list && Array.isArray(raw)
          ? window
            ? fromWindow(raw, window, resolverOptions.mode)
            : completeConnection(raw)
          : raw;
      continue;
    }
    const prior = options.prior?.relations.get(field);
    const previous = prior && needsResolution(prior) ? options.prepared?.[field] : undefined;
    // Prepared rows are keyed by logical ID. Without one, resolving the row
    // again is safer than matching its stored ID to another row's computed ID.
    const storedId = relationNode.view.fields.id === true;
    const pageRows =
      isConnectionResult(previous) && (storedId || (relationNode[cursorPlan] && Array.isArray(raw)))
        ? new Map(previous.items.map(({ node }) => [(node as AnyRecord).id, node]))
        : undefined;
    const resolve = (child: AnyRecord) => {
      let prepared = list ? undefined : previous;
      if (pageRows) {
        const id = storedId
          ? child.id
          : resolverOptions.references?.cursorFields?.get(relationNode.path!)?.get(child)?.id;
        if (id != null) {
          prepared = pageRows.get(id);
        }
      }
      return resolveNode(
        {
          item: child,
          node: relationNode,
          options: resolverOptions,
          prepared: isRecord(prepared) ? prepared : undefined,
          prior,
        },
        cursor?.relations.get(field),
      );
    };
    // A pre-paged result owns its cursors. Full arrays first select the
    // visible raw rows, then materialize exactly one connection after resolution.
    if (isConnectionResult(raw)) {
      result[field] = {
        ...raw,
        items: await Promise.all(
          raw.items.map(async (entry) => ({
            ...entry,
            node: await resolve(entry.node as AnyRecord),
          })),
        ),
      };
    } else if (Array.isArray(raw)) {
      if (list && window) {
        const selected = referencePage(raw, relationNode, resolverOptions);
        const page = isPromise(selected) ? await selected : selected;
        const nodes = await Promise.all(page.nodes.map(resolve));
        result[field] = connectionPage({ ...page, nodes });
      } else {
        const rows = await Promise.all(raw.map(resolve));
        result[field] = list ? completeConnection(rows) : rows;
      }
    } else {
      result[field] = isRecord(raw) ? await resolve(raw) : raw;
    }
  }

  if (node.referenceFields) {
    for (const [name, path] of node.referenceFields) {
      result[name] = resolverOptions.references?.get(path)?.get(item)?.value ?? null;
    }
  }

  if (node.resolvers.size || node.computeds.size) {
    let failures: Map<string, unknown> | undefined;
    const { context, fieldFailure } = resolverOptions;
    const prepared =
      options.prepared ?? resolverOptions.references?.cursorFields?.get(node.path!)?.get(item);
    const batches = cursor?.batches ?? (node.batches ??= fieldBatches(node));
    // Callbacks in later batches have always seen earlier sibling results on
    // their source record. Keep that input separate from the returned fields.
    let checkedLegacy = false;
    let source: AnyRecord = node.policyOnly ? callbackSource(item, node) : item;
    const resolveField = async ([field, definition, inputs]: FieldBatch<Context>[number]) => {
      if (
        prepared &&
        Object.hasOwn(prepared, field) &&
        (!options.prepared ||
          options.prior?.resolvers.has(field) ||
          options.prior?.computeds.has(field))
      ) {
        return { field, value: prepared[field] };
      }
      const args = node.fieldArgs?.[field];
      const valid =
        definition.kind !== 'resolver' ||
        !isRecord(definition.select) ||
        checkResolverInputs(item, definition.select, node.view.typeName, field);
      if (definition.authorize) {
        const keys = definition[policyKeys];
        if (!keys && !checkedLegacy) {
          assertCompleteRow(item);
          checkedLegacy = true;
        }
        const input = keys ? policyInput(item, keys, node.view.typeName, field) : source;
        const allowed = await definition.authorize(input, context, args);
        if (keys ? allowed !== true : !allowed) {
          return { field, value: null };
        }
      }
      try {
        if (!valid) {
          throw new Error('fate: A resolver dependency failed.');
        }
        const value =
          definition.kind === 'resolver'
            ? await definition.resolve(source, context, args)
            : await definition.resolve(
                source,
                getComputedDeps(result, field, inputs, failures, options) as never,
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
    for (const batch of batches) {
      // Siblings see the same input. Apply values and failures in selection order.
      const results =
        batch.length === 1
          ? [await resolveField(batch[0])]
          : await Promise.all(batch.map(resolveField));
      const hasDependents = batch !== batches.at(-1);
      for (const entry of results) {
        if (entry.fieldFailure) {
          const { field } = entry;
          const path = node.path ? node.path + '.' + field : field;
          (failures ??= new Map()).set(field, entry.fieldFailure(entry.error, path));
        } else {
          result[entry.field] = entry.value;
          if (hasDependents) {
            if (source === item) {
              source = copySource(item);
            }
            if (errors?.[entry.field]) {
              delete source[entry.field];
            }
            source[entry.field] = entry.value;
          }
        }
      }
    }
    if (failures) {
      for (const [field, failure] of failures) {
        result[field] = failure;
      }
    }
    if (cursor && resolverOptions.references) {
      // The same row can be reached through different views. Reuse only
      // fields computed on this path, including inputs inside nested lists.
      const inputs = (resolverOptions.references.cursorFields ??= new Map());
      let fields = inputs.get(node.path!);
      if (!fields) {
        inputs.set(node.path!, (fields = new Map()));
      }
      fields.set(item, result);
    }
  }
  return result;
};

export type ReferencePages = Map<
  string,
  Map<Array<AnyRecord>, Page<AnyRecord> | Promise<Page<AnyRecord>>>
>;

export function referencePage<Context>(
  rows: Array<AnyRecord>,
  node: ViewPlanNode<Context>,
  options: ResolveOptions<AnyRecord, Context>['options'],
  reads?: Map<string, Promise<void>>,
) {
  const window = node.window!;
  const cursor = node[cursorPlan];
  // Only declared IDs can position a page. A stored column omitted by
  // the view cannot stand in for the logical cursor.
  const mode = cursor || node.view.fields.id === true ? options.mode : 'positioned';
  const path = node.path!;
  // Without reference reads or computed cursor inputs, fields only need
  // the selected rows once. Avoid creating request state for that case.
  if (!rows.length || (!reads && !cursor)) {
    return options.references?.pages?.get(path)?.get(rows) ?? selectPage(rows, window, mode);
  }
  const references: ReferenceValues = (options.references ??= new Map());
  const pages: ReferencePages = (references.pages ??= new Map());
  let pagesAtPath = pages.get(path);
  if (!pagesAtPath) {
    pages.set(path, (pagesAtPath = new Map()));
  }
  let prepared = pagesAtPath.get(rows);
  if (!prepared) {
    prepared = cursor
      ? (async () => {
          if (reads && cursor.references.size) {
            await Promise.all([...cursor.references.keys()].map((key) => reads.get(key)));
          }
          await Promise.all(rows.map((item) => resolveNode({ item, node, options }, cursor)));
          const fields = references.cursorFields!.get(path)!;
          return selectPage(rows, window, mode, (row) => String(fields.get(row)!.id));
        })()
      : selectPage(rows, window, mode);
    pagesAtPath.set(rows, prepared);
  }
  return prepared;
}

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
  projection,
  select: initialSelect,
  selectionArgs,
  view,
}: {
  args?: AnyRecord;
  ctx?: Context;
  fieldFailure?: FieldFailureHandler;
  maxPageSize?: number;
  nestedCursorApplied?: boolean | 'auto';
  projection?: CursorProjection<Context>;
  select: Iterable<string>;
  selectionArgs?: SelectionArgs;
  view: DataView<Item>;
}) {
  const selectedPaths = new Set<string>();
  selectedPaths.add('id');
  const root = createSelectedNode<Context>(view, null, args);
  root.selectedFields.add('id');
  const mode = cursorMode(nestedCursorApplied);
  const options: PlanningOptions<Context> = {
    ctx,
    maxPageSize,
    mode,
    prepared: projection?.prior?.root,
    root,
    selectedPaths,
    selectionArgs,
  };
  if (isComputedField(view.fields.id) || isResolverField(view.fields.id)) {
    assignPath(options, root, ['id']);
  }
  for (const path of initialSelect) {
    if (path) {
      assignPath(options, root, path.split('.'));
    }
  }

  if (options.policies) {
    planPolicies(root);
  }

  // Reuse the original batch order for callbacks that read resolved siblings.
  // Adapters only see the new inputs in root.
  const prior = projection?.prior?.root;
  const execution = prior
    ? {
        ...root,
        computeds: new Map([...prior.computeds, ...root.computeds]),
        resolvers: new Map([...prior.resolvers, ...root.resolvers]),
      }
    : root;
  if (projection) {
    projection.root = execution;
  }
  let project: Project | undefined;
  const resolve = async (item: Item, references?: ReferenceValues): Promise<AnyRecord> => {
    const result = await resolveNode({
      item,
      node: execution,
      options: { context: ctx, fieldFailure, mode, references },
      prepared: projection?.prior?.targets.get(String(item.id))?.prepared,
      prior,
    });
    const record = (project ??= createProjection(
      root.view,
      selectedPaths,
      false,
      '',
      fieldFailure,
    ))(result);
    if (projection) {
      const target = projection.targets.get(String(item.id))!;
      // A source may return more columns than requested. Only reuse resolved
      // fields, never the unprojected row, as the next pass's starting point.
      target.prepared = result === item ? record : result;
      target.row = item;
    }
    return record;
  };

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

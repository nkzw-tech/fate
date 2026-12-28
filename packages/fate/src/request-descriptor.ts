import { aliasedField, isAliasedSelection } from './alias.ts';
import {
  combineArgsPayload,
  hashConnectionArgs,
  hashArgs,
  isBackwardPage,
  resolvedArgsFromPlan,
} from './args.ts';
import { isBoundary } from './error-boundary.ts';
import { keyPart, keyParts } from './key.ts';
import { getListWindowKey } from './list.ts';
import { getRootViewNames } from './ref.ts';
import { getSelectionPlan, type SelectionPlan } from './selection.ts';
import { getListKey } from './store.ts';
import type { ResolvedArgsPayload } from './transport.ts';
import {
  isNodeItem,
  isNodesItem,
  isQueryItem,
  isValueItem,
  isViewTag,
  type AnyRecord,
  type Request,
  type View,
} from './types.ts';
import { getViewNames } from './view.ts';

const isNonFiniteId = (id: string | number) => typeof id === 'number' && !Number.isFinite(id);

// JSON preserves strings and finite numbers as-is, but maps NaN and infinities to null.
const serializeIds = (ids: ReadonlyArray<string | number>) =>
  ids.some(isNonFiniteId) ? ids.map((id) => (isNonFiniteId(id) ? [String(id)] : id)) : ids;

// Cached plans share their immutable path sets across reader and transport keys.
const pathOrder = new WeakMap<ReadonlySet<string>, { key?: string; sorted: Array<string> }>();
const orderedPaths = ({ paths }: SelectionPlan) => {
  let order = pathOrder.get(paths);
  if (!order) {
    order = { sorted: [...paths].sort() };
    pathOrder.set(paths, order);
  }
  return order;
};

const viewSignatures = new WeakMap<object, string>();

export const getViewSignature = (view: unknown): string => {
  if (!view || typeof view !== 'object') {
    return createViewSignature(view);
  }
  let signature = viewSignatures.get(view);
  if (signature === undefined) {
    signature = createViewSignature(view);
    viewSignatures.set(view, signature);
  }
  return signature;
};

const createViewSignature = (view: unknown): string => {
  const viewNames = new Set<string>();
  const seen = new Set<object>();

  const collect = (value: unknown) => {
    if (!value || typeof value !== 'object' || seen.has(value)) {
      return;
    }

    seen.add(value);

    for (const [key, entry] of Object.entries(value)) {
      if (isViewTag(key)) {
        viewNames.add(key);
      }

      collect(entry);
    }
  };

  collect(view);

  return viewNames.size ? [...viewNames].sort().join(',') : '';
};

const getRootDescriptorKey = (name: string, argsKey?: string) =>
  argsKey === undefined ? name : getListKey('__root__', name, argsKey);

export const hasCursorArgs = (argsPayload: ResolvedArgsPayload | undefined): boolean =>
  Boolean(
    argsPayload &&
    (argsPayload.after != null || argsPayload.before != null || argsPayload.cursor != null),
  );

export type NodeRequestDescriptor = Readonly<{
  argsKey?: string;
  ids: ReadonlyArray<string | number>;
  kind: 'node' | 'nodes';
  name: string;
  plan: SelectionPlan;
  refViewNames: ReadonlySet<string>;
  type: string;
  viewSignature: string;
}>;

export type QueryRequestDescriptor = Readonly<{
  argsKey?: string;
  argsPayload: ResolvedArgsPayload | undefined;
  kind: 'query';
  name: string;
  plan: SelectionPlan;
  procedure: string;
  queryKey: string;
  refViewNames: ReadonlySet<string>;
  type: string;
  viewSignature: string;
}>;

export type ValueRequestDescriptor = Readonly<{
  argsKey?: string;
  argsPayload: ResolvedArgsPayload | undefined;
  kind: 'value';
  name: string;
  plan: SelectionPlan;
  procedure: string;
  queryKey: string;
  refViewNames: ReadonlySet<string>;
  type: string;
}>;

export type ListRequestDescriptor = Readonly<{
  argsKey?: string;
  argsPayload: ResolvedArgsPayload | undefined;
  hasItems: boolean;
  kind: 'list';
  listKey: string;
  name: string;
  nodeRefViewNames: ReadonlySet<string>;
  plan: SelectionPlan;
  procedure: string;
  type: string;
  viewSignature: string;
}>;

export const getRootListWindowKey = (item: ListRequestDescriptor): string =>
  getListWindowKey(
    item.argsPayload,
    JSON.stringify([item.name, item.viewSignature, orderedPaths(item.plan).sorted]),
  );

export type RequestItemDescriptor =
  | NodeRequestDescriptor
  | QueryRequestDescriptor
  | ValueRequestDescriptor
  | ListRequestDescriptor;

export type RequestDescriptor = Readonly<{
  items: ReadonlyArray<RequestItemDescriptor>;
  key: string;
}>;

export const getPaginationArgsInfo = (argsPayload: ResolvedArgsPayload | undefined) =>
  ({
    direction: isBackwardPage(argsPayload) ? 'backward' : 'forward',
    hasCursorArg: hasCursorArgs(argsPayload),
  }) as const;

const readerSignature = (item: RequestItemDescriptor, compact: boolean) => {
  let view = item.kind === 'value' ? null : item.viewSignature;
  if (compact && view && view.length > 256) {
    view = intern(view, 'views');
  }
  return item.plan.boundaries
    ? [view, [...item.plan.boundaries].sort(([a], [b]) => a.localeCompare(b))]
    : view;
};

const sortedItems = (items: ReadonlyArray<RequestItemDescriptor>) =>
  items.length === 1 ? items : [...items].sort((a, b) => a.name.localeCompare(b.name));

// Keys that stay in memory name long selections and view signatures instead of
// repeating them. Equal contents get the same name, so equivalent inline views
// still match. Encoded paths start with a digit and signatures with a view tag.
const names = new Map<string, string>();
function intern(content: string, kind: string) {
  let name = names.get(content);
  if (name === undefined) {
    name = `${kind}:${names.size}`;
    names.set(content, name);
  }
  return name;
}

const namesByPaths = new WeakMap<ReadonlySet<string>, string>();
function selectionName(plan: SelectionPlan) {
  if (plan.paths.size < 32) {
    return;
  }
  let name = namesByPaths.get(plan.paths);
  if (name === undefined) {
    name = intern(keyParts(orderedPaths(plan).sorted), 'selection');
    namesByPaths.set(plan.paths, name);
  }
  return name;
}

// Reader keys also identify persisted roots. Preserve their on-disk format.
const descriptorKey = (items: ReadonlyArray<RequestItemDescriptor>, compact: boolean) =>
  JSON.stringify(
    sortedItems(items).map((item) => [
      item.kind,
      item.name,
      'ids' in item ? item.type : item.procedure,
      readerSignature(item, compact),
      'ids' in item ? serializeIds(item.ids) : item.kind === 'list' ? item.hasItems : null,
      item.argsKey ?? null,
      (compact ? selectionName(item.plan) : undefined) ?? orderedPaths(item.plan).sorted,
    ]),
  );

export function selectionKey(item: RequestItemDescriptor) {
  const paths = orderedPaths(item.plan);
  const fields = (paths.key ??= keyPart(selectionName(item.plan) ?? keyParts(paths.sorted)));
  return keyPart('ids' in item ? item.type : item.procedure) + keyPart(item.argsKey) + fields;
}

const readIdsKey = (ids: ReadonlyArray<string | number>) => {
  if (ids.length === 1) {
    const id = ids[0];
    return typeof id === 'number' ? `n${id}:` : keyPart(id);
  }
  // Native array serialization is faster than encoding a batch of IDs in JS.
  return JSON.stringify(serializeIds(ids));
};

// Readers with different views or error policies can share the same work,
// provided it populates the same normalized root.
export function getReadKey({ items }: RequestDescriptor) {
  let key = '';
  for (const item of sortedItems(items)) {
    key += item.kind + keyPart(item.name) + selectionKey(item);
    if ('ids' in item) {
      key += readIdsKey(item.ids);
    } else {
      key +=
        item.kind === 'list'
          ? keyPart(item.listKey) + Number(item.hasItems)
          : keyPart(item.queryKey);
    }
  }
  return key;
}

export const createRequestDescriptor = (
  request: Request,
  getRootType: (name: string) => string,
  options?: { deferred?: 'include' },
  compact = false,
): RequestDescriptor => {
  const items: Array<RequestItemDescriptor> = [];

  for (const [name, rawItem] of Object.entries(request)) {
    const item = isAliasedSelection(rawItem) ? rawItem.selection : rawItem;
    const procedure = isAliasedSelection(rawItem) ? rawItem.field : name;
    if (isAliasedSelection(rawItem)) {
      aliasedField(name, procedure);
    }
    const type = getRootType(procedure);

    if (isValueItem(item)) {
      const plan =
        item.value === true
          ? { args: new Map(), live: new Map(), paths: new Set<string>() }
          : getSelectionPlan(item.value as View<any, any>, null);
      const argsKey = operationArgsKey(item.args && hashArgs(item.args), plan);
      items.push({
        argsKey,
        argsPayload: item.args,
        kind: 'value',
        name,
        plan,
        procedure,
        queryKey: `${getRootDescriptorKey(procedure, argsKey)}#${orderedPaths(plan).sorted.join(',')}`,
        refViewNames: new Set(),
        type,
      });
      continue;
    }

    const node = isNodeItem(item);
    if (node || isNodesItem(item)) {
      const plan = getSelectionPlan(item.view, null, options);
      const args = resolvedArgsFromPlan(plan);
      const descriptor: RequestItemDescriptor = {
        ids: node ? [item.id] : item.ids,
        kind: node ? 'node' : 'nodes',
        name,
        plan,
        refViewNames: getViewNames(item.view),
        type,
        viewSignature: getViewSignature(item.view),
      };
      items.push(args ? { ...descriptor, argsKey: hashArgs(args) } : descriptor);
      continue;
    }

    if (isQueryItem(item)) {
      const { argsPayload, plan } = resolveSelectionPlan(item.view, item.args, options);
      const rootKey = argsPayload && hashArgs(argsPayload);
      const argsKey = operationArgsKey(rootKey, plan);
      const queryKey = getRootDescriptorKey(procedure, rootKey);
      const descriptor: RequestItemDescriptor = {
        argsKey,
        argsPayload,
        kind: 'query',
        name,
        plan,
        procedure,
        queryKey,
        refViewNames: getRootViewNames(item.view),
        type,
        viewSignature: getViewSignature(item.view),
      };
      items.push(descriptor);
      continue;
    }

    const { argsPayload, plan } = resolveSelectionPlan(item.list, item.args, options);
    const hasItems = item.list && typeof item.list === 'object' && 'items' in item.list;
    const nodeView = (
      hasItems && item.list.items ? ((item.list.items as AnyRecord).node ?? item.list) : item.list
    ) as View<any, any>;

    items.push({
      argsKey: operationArgsKey(argsPayload && hashArgs(argsPayload), plan),
      argsPayload,
      hasItems,
      kind: 'list',
      listKey: getRootDescriptorKey(procedure, argsPayload && hashConnectionArgs(argsPayload)),
      name,
      nodeRefViewNames: getRootViewNames(
        isBoundary(nodeView) ? (nodeView.selection as View<any, any>) : nodeView,
      ),
      plan,
      procedure,
      type,
      viewSignature: getViewSignature(item.list),
    });
  }

  return {
    items,
    key: descriptorKey(items, compact),
  };
};

export const resolveSelectionPlan = (
  view: View<any, any>,
  args: AnyRecord | undefined,
  options?: { deferred?: 'include' },
) => {
  const plan = getSelectionPlan(view, null, options);
  const argsPayload = combineArgsPayload(args, plan.args.get('')?.value);
  return { argsPayload, plan };
};

// Different field arguments can share a normalized root but not an in-flight read.
function operationArgsKey(root: string | undefined, plan: SelectionPlan) {
  const fields = resolvedArgsFromPlan(plan);
  return fields ? keyPart(root) + hashArgs(fields) : root;
}

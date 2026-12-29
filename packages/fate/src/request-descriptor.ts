import { aliasedField, isAliasedSelection } from './alias.ts';
import {
  combineArgsPayload,
  hashConnectionArgs,
  hashArgs,
  isBackwardPage,
  resolvedArgsFromPlan,
} from './args.ts';
import { isBoundary } from './error-boundary.ts';
import { keyPart } from './key.ts';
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

// Reader and in-flight keys share the same encoded paths. Only value roots
// also need the original comma-separated form for persisted queries.
const emptyPathOrder = { json: '[]', value: '' };
const pathOrder = new WeakMap<ReadonlySet<string>, { json: string; value?: string }>();
function orderedPaths({ paths }: SelectionPlan, value = false) {
  if (!paths.size) {
    return emptyPathOrder;
  }
  let order = pathOrder.get(paths);
  if (!order || (value && order.value === undefined)) {
    const sorted = [...paths].sort();
    order = { json: JSON.stringify(sorted), value: value ? sorted.join(',') : undefined };
    pathOrder.set(paths, order);
  }
  return order;
}

// Preserve persisted JSON tuples while encoding each immutable selection once.
function keyWithPaths(parts: ReadonlyArray<unknown>, plan: SelectionPlan) {
  const paths = orderedPaths(plan);
  return JSON.stringify(parts).slice(0, -1) + ',' + paths.json + ']';
}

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
  getListWindowKey(item.argsPayload, keyWithPaths([item.name, item.viewSignature], item.plan));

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

const readerSignature = (item: RequestItemDescriptor) => {
  const view = item.kind === 'value' ? null : item.viewSignature;
  return item.plan.boundaries
    ? [view, [...item.plan.boundaries].sort(([a], [b]) => a.localeCompare(b))]
    : view;
};

const sortedItems = (items: ReadonlyArray<RequestItemDescriptor>) =>
  items.length === 1 ? items : [...items].sort((a, b) => a.name.localeCompare(b.name));

// Reader keys also identify persisted roots. Preserve their on-disk format.
const serializeKey = (items: ReadonlyArray<RequestItemDescriptor>) => {
  let key = '[';
  for (const item of sortedItems(items)) {
    if (key.length > 1) {
      key += ',';
    }
    key += keyWithPaths(
      [
        item.kind,
        item.name,
        'ids' in item ? item.type : item.procedure,
        readerSignature(item),
        'ids' in item ? serializeIds(item.ids) : item.kind === 'list' ? item.hasItems : null,
        item.argsKey ?? null,
      ],
      item.plan,
    );
  }
  return key + ']';
};

export type RequestKeys = WeakMap<
  ReadonlySet<string>,
  {
    argsKey?: string;
    key: string;
    kind: RequestItemDescriptor['kind'];
    name: string;
    target: string;
    value?: string | number | boolean;
  }
>;

// Reuse the full string and its hash. Each cached view plan owns its paths,
// signature and boundaries. Keep just the last key per plan and client,
// comparing the other tuple fields afresh without retaining request objects.
function descriptorKey(items: ReadonlyArray<RequestItemDescriptor>, keys?: RequestKeys) {
  const item = items[0];
  if (
    !keys ||
    items.length !== 1 ||
    (item.plan.paths.size < 32 && (item.kind === 'value' || item.viewSignature.length <= 256)) ||
    ('ids' in item && item.ids.length !== 1)
  ) {
    return serializeKey(items);
  }
  const { argsKey, kind, name, plan } = item;
  const target = 'ids' in item ? item.type : item.procedure;
  const value = 'ids' in item ? item.ids[0] : item.kind === 'list' ? item.hasItems : undefined;
  const previous = keys.get(plan.paths);
  if (
    previous?.kind === kind &&
    previous.name === name &&
    previous.target === target &&
    previous.value === value &&
    previous.argsKey === argsKey
  ) {
    return previous.key;
  }
  const key = serializeKey(items);
  keys.set(plan.paths, { argsKey, key, kind, name, target, value });
  return key;
}

export function selectionKey(item: RequestItemDescriptor) {
  return (
    keyPart('ids' in item ? item.type : item.procedure) +
    keyPart(item.argsKey) +
    keyPart(orderedPaths(item.plan).json)
  );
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
  keys?: RequestKeys,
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
        queryKey: `${getRootDescriptorKey(procedure, argsKey)}#${orderedPaths(plan, true).value}`,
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
    key: descriptorKey(items, keys),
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

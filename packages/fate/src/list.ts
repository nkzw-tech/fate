import { getAbsentCursorKeys, hashArgs, isBackwardPage } from './args.ts';
import type { FateClient } from './client.ts';
import { getDeferredMetadata } from './defer.ts';
import { boundaryMode, isBoundary, type FieldResult } from './error-boundary.ts';
import { keyPart } from './key.ts';
import { countPageRows, getInsertedIds, initialWindowSize } from './list-page.ts';
import type { List } from './store.ts';
import { isViewTag } from './types.ts';
import type { Deferred, Pagination, ConnectionMetadata, EntityId, View } from './types.ts';

export type ConnectionSelection = { items?: { node?: unknown } };

export const hasRowBoundary = (selection: ConnectionSelection) => isBoundary(selection.items?.node);

export const hasInlineNode = (selection: ConnectionSelection) => {
  const node = selection.items?.node;
  return (
    !hasRowBoundary(selection) &&
    node != null &&
    typeof node === 'object' &&
    !Object.keys(node).some(isViewTag)
  );
};

const rowViews = {
  null: new WeakMap<object, View<any, any>>(),
  result: new WeakMap<object, View<any, any>>(),
};

export function getNodeView(view: ConnectionSelection): View<any, any> {
  const node = view.items?.node;
  // Inline wrappers around the same view must not restart every row subscription.
  if (isBoundary(node) && node.selection && typeof node.selection === 'object') {
    const cache = rowViews[boundaryMode(node)];
    let wrapped = cache.get(node.selection);
    if (!wrapped) {
      wrapped = { items: { node } } as View<any, any>;
      cache.set(node.selection, wrapped);
    }
    return wrapped;
  }
  if (node && typeof node === 'object' && Object.keys(node).some(isViewTag)) {
    return node as View<any, any>;
  }
  // Keep inline selections wrapped, but let the page supply its cursor.
  return (view.items && 'args' in view ? { items: view.items } : view) as View<any, any>;
}

export type ConnectionValue = { items?: ReadonlyArray<unknown>; pagination?: Pagination };
type NullableConnection = ConnectionValue | null | undefined;
export type ConnectionInput = NullableConnection | FieldResult<NullableConnection>;
export type ListInput = ConnectionInput | Deferred<ConnectionInput>;
export type ConnectionItems<C> =
  C extends Deferred<infer V>
    ? ConnectionItems<V>
    : C extends { ok: false }
      ? C
      : C extends { ok: true; value: infer V }
        ? Readonly<{ ok: true; value: ConnectionItems<V> }>
        : C extends { items?: ReadonlyArray<infer Item> }
          ? ReadonlyArray<Item> | Extract<C['items'], undefined>
          : undefined;

export const pendingConnectionItems = (deferred: Deferred<unknown>) => {
  const { selection } = getDeferredMetadata(deferred);
  return isBoundary(selection) && boundaryMode(selection) === 'result'
    ? { ok: true, value: [] }
    : [];
};

export const connectionValue = (input: ConnectionInput) =>
  input && 'ok' in input ? (input.ok ? input.value : null) : input;
export const connectionItems = (
  input: ConnectionInput,
  items: ReadonlyArray<unknown> | undefined,
) => (input && 'ok' in input ? (input.ok ? { ok: true, value: items } : input) : items);

export type ListEntry = Readonly<{ cursor?: string; id: EntityId }>;

export const getListEntries = (listState: List | undefined): Array<ListEntry> => {
  if (!listState) {
    return [];
  }

  const entries: Array<ListEntry> = [];

  for (const id of listState.pendingBeforeIds ?? []) {
    entries.push({ id });
  }

  listState.ids.forEach((id, index) => {
    entries.push({ cursor: listState.cursors?.[index], id });
  });

  for (const id of listState.pendingAfterIds ?? []) {
    entries.push({ id });
  }

  return entries;
};

export type ListWindow = Readonly<{ end?: string; size: number; start?: string }>;

const argumentKeys = new WeakMap<object, string>();
const projectedLists = new WeakMap<List, Map<string, List>>();

export const getListWindowKey = (
  args: Record<string, unknown> | undefined,
  scope?: string,
): string => {
  if (!args) {
    return scope ? `${keyPart(scope)}|` : '';
  }
  let key = argumentKeys.get(args);
  if (key === undefined) {
    const absent = getAbsentCursorKeys(args);
    key = hashArgs(args, absent.length ? { ignoreKeys: new Set(absent) } : undefined);
    argumentKeys.set(args, key);
  }
  return scope ? `${keyPart(scope)}|${key}` : key;
};

// Nested window scopes are also stored in hydration and persistence snapshots.
export const nestedWindowScope = (scope: string, path: string) => JSON.stringify([scope, path]);

export const nestedWindowKey = (
  args: Record<string, unknown> | undefined,
  scope: string | undefined,
  path: string,
) => getListWindowKey(args, scope === undefined ? undefined : nestedWindowScope(scope, path));

export const getListPageSize = (list: List) => countPageRows(list);

export const getListWindow = (
  list: List | undefined,
  args: Record<string, unknown> | undefined,
  windowKey: string = getListWindowKey(args),
): List | undefined => {
  if (!list) {
    return list;
  }
  const window = list.windows?.[windowKey];
  const first =
    typeof args?.first === 'number' && Number.isFinite(args.first) && args.first >= 0
      ? Math.trunc(args.first)
      : undefined;
  const last =
    typeof args?.last === 'number' && Number.isFinite(args.last) && args.last >= 0
      ? Math.trunc(args.last)
      : undefined;
  const requested = first ?? last;
  const limit =
    window?.size ?? (requested === undefined ? undefined : initialWindowSize(list, requested));
  const after = args?.after;
  const before = args?.before;
  if (after == null && before == null && !window && (limit ?? Infinity) >= list.ids.length) {
    return list;
  }
  const argsKey = getListWindowKey(args);
  const key = window
    ? `${window.size}:${keyPart(window.start)}${keyPart(window.end)}${argsKey}`
    : argsKey;
  let cache = projectedLists.get(list);
  const cached = cache?.get(key);
  if (cached) {
    return cached;
  }
  const inserted = getInsertedIds(list);
  const indices = inserted
    ? list.ids.flatMap((id, index) => (inserted.has(id) ? [] : [index]))
    : undefined;
  const length = indices?.length ?? list.ids.length;
  const cursorIndex = (cursor: unknown) => {
    if (cursor == null) {
      return -1;
    }
    return indices
      ? indices.findIndex((index) => list.cursors?.[index] === cursor)
      : (list.cursors?.indexOf(cursor as string) ?? -1);
  };
  const afterIndex = cursorIndex(after);
  const beforeIndex = cursorIndex(before);
  let start =
    after == null ? 0 : afterIndex >= 0 ? afterIndex + 1 : after === list.afterCursor ? 0 : length;
  let end =
    before == null
      ? length
      : beforeIndex >= 0
        ? beforeIndex
        : before === list.beforeCursor
          ? length
          : 0;
  const windowStart = cursorIndex(window?.start);
  const windowEnd = cursorIndex(window?.end);
  if (windowStart >= 0) {
    start = windowStart;
  }
  if (windowEnd >= 0) {
    end = windowEnd + 1;
  }
  if (limit !== undefined) {
    if (isBackwardPage(args)) {
      if (windowStart < 0) {
        start = Math.max(start, end - limit);
      }
    } else if (windowEnd < 0) {
      end = Math.min(end, start + limit);
    }
  }
  let positions: Array<number> | undefined;
  if (indices && inserted) {
    const selected = new Set(indices.slice(start, end));
    positions = list.ids.flatMap((id, index) =>
      selected.has(index) || inserted.has(id) ? [index] : [],
    );
  }
  const firstIndex = indices ? indices[start] : start;
  const lastIndex = indices ? indices[end - 1] : end - 1;
  const ids = positions ? positions.map((index) => list.ids[index]) : list.ids.slice(start, end);
  let result = list;
  if (ids.length !== list.ids.length || start > 0 || end < length) {
    result = {
      ...list,
      cursors: positions
        ? list.cursors
          ? positions.map((index) => list.cursors?.[index])
          : undefined
        : list.cursors?.slice(start, end),
      ids,
      pagination: {
        hasNext: end < length || Boolean(list.pagination?.hasNext),
        hasPrevious: start > 0 || Boolean(list.pagination?.hasPrevious),
        nextCursor:
          lastIndex === undefined || lastIndex < start ? undefined : list.cursors?.[lastIndex],
        previousCursor:
          firstIndex === undefined || start >= end ? undefined : list.cursors?.[firstIndex],
      },
    };
  }
  if (!cache) {
    cache = new Map();
    projectedLists.set(list, cache);
  }
  cache.set(key, result);
  return result;
};

const firstCursor = (list: List | undefined) =>
  list?.cursors?.[0] ?? list?.pagination?.previousCursor;
const lastCursor = (list: List | undefined) =>
  list?.cursors?.at(-1) ?? list?.pagination?.nextCursor;

export const extendListWindow = (
  previous: List | undefined,
  page: List | undefined,
  args: Record<string, unknown> | undefined,
  window: ListWindow | undefined,
  direction: 'forward' | 'backward',
): ListWindow => {
  const inserted = previous ? getInsertedIds(previous) : null;
  const ids = new Set(previous?.ids.filter((id) => !inserted?.has(id)) ?? []);
  const size =
    ids.size + (page?.ids.filter((id) => !ids.has(id) && !inserted?.has(id)).length ?? 0);
  return {
    end:
      direction === 'forward'
        ? (lastCursor(page) ?? window?.end)
        : (window?.end ?? (isBackwardPage(args) ? undefined : lastCursor(previous))),
    size,
    start:
      direction === 'backward'
        ? (firstCursor(page) ?? window?.start)
        : (window?.start ?? (isBackwardPage(args) ? firstCursor(previous) : undefined)),
  };
};

export const getConnectionReaderKey = (metadata: ConnectionMetadata | undefined | null) =>
  metadata
    ? `${metadata.boundary ?? ''}|${metadata.key}|${metadata.windowKey ?? getListWindowKey(metadata.args)}`
    : '';

type ConnectionReader = {
  canLoad: (pagination: Pagination | undefined, direction: 'forward' | 'backward') => boolean;
  getSnapshot: () => (List & { rows?: ReadonlyArray<unknown> }) | undefined;
  load: (view: View<any, any>, direction: 'forward' | 'backward') => Promise<void>;
  subscribe: (listener: () => void) => () => void;
};

// A mounted reader may still hold its original connection. A null response
// must clear both rows and cursors instead of falling back to that input.
const clearedList: List = { ids: [], pagination: { hasNext: false, hasPrevious: false } };

/** @internal */
export function createConnectionReader(
  client: FateClient<any, any>,
  metadata: ConnectionMetadata,
  rowView?: View<any, any>,
): ConnectionReader {
  const pending = new Map<'forward' | 'backward', Promise<void>>();
  let previous: List | undefined;
  let projection: ReturnType<typeof client.readBoundedRows> | undefined;
  const getSnapshot = () => {
    const list =
      getListWindow(client.store.getListState(metadata.key), metadata.args, metadata.windowKey) ??
      (client.isNullConnection(metadata) ? clearedList : undefined);
    if (!rowView) {
      return list;
    }
    if (previous !== list) {
      previous = list;
      projection = undefined;
    }
    if (list && !projection?.isCurrent()) {
      projection = client.readBoundedRows(list, rowView, metadata.type, projection);
    }
    return projection?.snapshot;
  };
  const canLoad: ConnectionReader['canLoad'] = (pagination, direction) => {
    const forward = direction === 'forward';
    if (!(forward ? pagination?.hasNext : pagination?.hasPrevious)) {
      return false;
    }
    const cursor = forward ? pagination?.nextCursor : pagination?.previousCursor;
    return (
      cursor !== undefined ||
      (forward !== isBackwardPage(metadata.args) &&
        (metadata.args?.first ?? metadata.args?.last) !== 0)
    );
  };
  return {
    canLoad,
    getSnapshot,
    load(view: View<any, any>, direction: 'forward' | 'backward') {
      const existing = pending.get(direction);
      if (existing) {
        return existing;
      }
      const pagination = getSnapshot()?.pagination;
      if (!canLoad(pagination, direction)) {
        return Promise.resolve();
      }
      const forward = direction === 'forward';
      const cursor = forward ? pagination?.nextCursor : pagination?.previousCursor;
      const { after: _after, before: _before, first, last, ...values } = metadata.args ?? {};
      const size = forward ? (first ?? last) : (last ?? first);
      // With no surviving boundary, recover the original page before continuing.
      const args =
        cursor === undefined
          ? (metadata.args ?? {})
          : {
              ...values,
              after: forward ? cursor : undefined,
              before: forward ? undefined : cursor,
              first: forward ? size : undefined,
              last: forward ? undefined : size,
            };
      const loading = client
        .loadConnection(view, metadata, args, { direction })
        .then(() => {})
        .finally(() => pending.delete(direction));
      pending.set(direction, loading);
      return loading;
    },
    subscribe(listener: () => void) {
      if (!rowView) {
        return client.store.subscribeList(metadata.key, listener);
      }
      let current = getSnapshot();
      const fields = client.store.observeFields(() => {
        const next = getSnapshot();
        // A link can change the fields we observe without changing the row result.
        fields.update(projection?.coverage ?? []);
        if (current !== next) {
          current = next;
          listener();
        }
      }, true);
      fields.update(projection?.coverage ?? []);
      const stop = client.store.subscribeList(metadata.key, fields.changed);
      return () => {
        stop();
        fields.dispose();
      };
    },
  };
}

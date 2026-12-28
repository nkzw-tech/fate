import type { List } from './store.ts';
import type { EntityId, Pagination } from './types.ts';

export type RepeatedEdge = { after: EntityId; cursor?: string; id: EntityId };

export const getInsertedIds = (list: List) =>
  list.insertedBeforeIds?.length || list.insertedAfterIds?.length
    ? new Set([...(list.insertedBeforeIds ?? []), ...(list.insertedAfterIds ?? [])])
    : null;

export const countPageRows = (list: List, start = 0, end = list.ids.length): number => {
  const inserted = getInsertedIds(list);
  let size = end - start;
  if (inserted) {
    for (let i = start; i < end; i++) {
      if (inserted.has(list.ids[i])) {
        size--;
      }
    }
  }
  return size;
};

export const initialWindowSize = (list: List, requested: number) => {
  // A default page is not evidence that an explicit request was capped.
  const size = list.initialPageSize;
  return size !== undefined && (list.forwardPageLimit ?? list.backwardPageLimit ?? 0) > size
    ? Math.min(requested, size)
    : requested;
};

// Normalize membership before computing page coverage or extending a reader's
// window. Later rows contribute fields but the first edge owns the cursor.
export function indexPage(
  ids: ReadonlyArray<EntityId>,
  cursors: ReadonlyArray<string | undefined>,
  pagination?: Pagination,
  allowRepeatedIds = false,
) {
  const fresh = new Map<EntityId, string | undefined>();
  let repeats: Array<RepeatedEdge> | undefined;
  let last = ids[0];
  let missingCursor = false;
  let hasCursor = false;
  let aligned = ids.length === cursors.length;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const value =
      cursors[i] ??
      (i === ids.length - 1 ? pagination?.nextCursor : undefined) ??
      (i === 0 ? pagination?.previousCursor : undefined);
    if (fresh.has(id)) {
      if (!allowRepeatedIds) {
        (repeats ??= []).push({ after: last, cursor: value, id });
      }
      continue;
    }
    last = id;
    aligned &&= value === cursors[i];
    missingCursor ||= value === undefined;
    hasCursor ||= value !== undefined;
    fresh.set(id, value);
  }
  if (repeats) {
    ids = [...fresh.keys()];
    aligned = false;
  }
  const edges = hasCursor ? (aligned ? cursors : ids.map((id) => fresh.get(id))) : undefined;
  return {
    cursors: edges,
    fresh,
    ids,
    missingCursor,
    pagination,
    repeats,
  };
}

// Pagination counts server edges, including repeats. Expand only to splice
// or slice a page, then keep the first edge of each member in that window.
export function expandPage(list: List): List {
  if (!list.repeats?.length) {
    return list;
  }
  const ids: Array<EntityId> = [];
  const cursors: Array<string | undefined> = [];
  const seen = new Set<EntityId>();
  let offset = 0;
  for (const [i, id] of list.ids.entries()) {
    ids.push(id);
    cursors.push(list.cursors?.[i]);
    seen.add(id);
    while (list.repeats[offset]?.after === id) {
      const repeat = list.repeats[offset++];
      if (seen.has(repeat.id)) {
        ids.push(repeat.id);
        cursors.push(repeat.cursor);
      }
    }
  }
  return { ...list, cursors, ids, repeats: undefined };
}

export function compactPage(list: List): List {
  const { cursors, ids, repeats } = indexPage(list.ids, list.cursors ?? [], list.pagination);
  return { ...list, cursors, ids, repeats };
}

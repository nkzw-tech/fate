import type { List } from './store.ts';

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

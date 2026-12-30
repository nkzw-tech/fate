import { expandPage, indexPage } from './list-page.ts';
import type { ResolvedInsertion } from './mutation.ts';
import { createNodeRef, getNodeRefId, type NodeRef } from './node-ref.ts';
import type { FateLiveConnectionEvent } from './protocol.ts';
import { getPaginationArgsInfo } from './request-descriptor.ts';
import { type List, type Store, withoutListMembers } from './store.ts';
import type { AnyRecord, ConnectionMetadata, EntityId, View } from './types.ts';

export type PagePolicy = {
  after?: string;
  before?: string;
  completeSnapshot?: boolean;
  direction: 'forward' | 'backward';
  hasCursorArg: boolean;
  pageLimit?: number | null;
  readAt?: number | undefined;
  refreshStale?: boolean;
  replace: boolean;
  resetInsertions?: boolean;
};

type Position = ResolvedInsertion['position'];

type LiveInsert = {
  connection: ConnectionMetadata;
  cursor?: string;
  targetCursor?: string;
  type: Exclude<FateLiveConnectionEvent['type'], 'deleteEdge' | 'invalidate'>;
  view: View<any, any>;
};

export type ListEdit = {
  action: Position | 'delete' | LiveInsert;
  generation: number;
  id: EntityId;
};

type ReconcileMiss = { action: LiveInsert; list: List };

export const getConnectionPageLimit = (
  args: AnyRecord | undefined,
  direction: 'forward' | 'backward',
) => {
  const value = direction === 'forward' ? (args?.first ?? args?.last) : (args?.last ?? args?.first);
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
};

const markConnectionPageAvailable = (listState: List, direction: 'forward' | 'backward') => {
  const pagination = {
    hasNext: Boolean(listState.pagination?.hasNext),
    hasPrevious: Boolean(listState.pagination?.hasPrevious),
    nextCursor: listState.pagination?.nextCursor,
    previousCursor: listState.pagination?.previousCursor,
  };
  // Live nodes can lack cursors. Resume at the nearest known edge and
  // let the page merge reconcile any overlap with those nodes.
  if (direction === 'forward') {
    if (!pagination.hasNext || pagination.nextCursor === undefined) {
      pagination.nextCursor =
        expandPage(listState).cursors?.findLast((cursor) => cursor !== undefined) ??
        pagination.nextCursor;
    }
    pagination.hasNext = true;
  } else {
    if (!pagination.hasPrevious || pagination.previousCursor === undefined) {
      pagination.previousCursor =
        listState.cursors?.find((cursor) => cursor !== undefined) ?? pagination.previousCursor;
    }
    pagination.hasPrevious = true;
  }

  return {
    ...listState,
    pagination,
  };
};

// Nested fields include visible pending edits, never hidden live overflow.
export function memberIds(list: List) {
  return list.pendingBeforeIds?.length || list.pendingAfterIds?.length
    ? [...(list.pendingBeforeIds ?? []), ...list.ids, ...(list.pendingAfterIds ?? [])]
    : list.ids;
}

// A preview and a plain list can share the owner's field. Apply only the
// edited membership, keeping rows outside this window in their original order.
export function editMemberRefs(
  current: Array<NodeRef>,
  next: List | undefined,
  id: EntityId,
  action: ListEdit['action'],
  movePending: boolean,
) {
  const ids = action !== 'delete' && next ? memberIds(next) : undefined;
  const index = ids?.indexOf(id) ?? -1;
  if (!ids || index < 0) {
    // Hidden arrivals leave other windows alone. A pending row can also
    // move into overflow, in which case its visible reference must go.
    if (ids && !movePending) {
      return current;
    }
    return current.some((ref) => getNodeRefId(ref) === id)
      ? current.filter((ref) => getNodeRefId(ref) !== id)
      : current;
  }

  const type = typeof action === 'string' ? action : action.type;
  const existing = current.findIndex((ref) => getNodeRefId(ref) === id);
  if (existing >= 0 && !movePending && type !== 'insertEdgeBefore' && type !== 'insertEdgeAfter') {
    return current;
  }

  // Prefer the targeted edge. Other rows can sit between adjacent preview rows.
  const before = type === 'insertEdgeBefore' || index === 0;
  const anchor = index + (before ? 1 : -1);
  const adjacent = current.findIndex((ref) => getNodeRefId(ref) === ids[anchor]);
  let target = adjacent + (before ? 0 : 1);
  if (adjacent < 0) {
    // A newer snapshot may have dropped the anchor. Fall back to the closest
    // shared row without scanning the whole owner once per missing edge.
    const positions = new Map<EntityId, number>();
    for (let i = 0; i < current.length; i++) {
      positions.set(getNodeRefId(current[i]), i);
    }
    target = before ? 0 : current.length;
    for (let offset = 1; offset < ids.length; offset++) {
      const left = positions.get(ids[index - offset]);
      const right = positions.get(ids[index + offset]);
      if (left !== undefined || right !== undefined) {
        target = left !== undefined ? left + 1 : right!;
        break;
      }
    }
  }
  if (existing < 0) {
    return current.toSpliced(target, 0, createNodeRef(id));
  }
  if (existing < target) {
    target--;
  }
  if (existing === target) {
    return current;
  }
  const refs = current.toSpliced(existing, 1);
  refs.splice(target, 0, current[existing]);
  return refs;
}

function insertMember(listState: List, entityId: EntityId, insert: Position) {
  const pendingBeforeIds = listState.pendingBeforeIds ?? [];
  const pendingAfterIds = listState.pendingAfterIds ?? [];
  const hasEntity =
    listState.ids.includes(entityId) ||
    pendingBeforeIds.includes(entityId) ||
    pendingAfterIds.includes(entityId);

  if (hasEntity) {
    return listState;
  }

  // A live echo can arrive before mutation confirmation. Promote the row
  // out of hidden overflow even if it stays pending beyond the page.
  if (listState.liveAfterIds?.includes(entityId) || listState.liveBeforeIds?.includes(entityId)) {
    listState = withoutListMembers(listState, entityId);
  }

  const shouldStayPending =
    listState.unloaded ||
    (insert === 'before'
      ? Boolean(listState.pagination?.hasPrevious)
      : Boolean(listState.pagination?.hasNext));

  if (shouldStayPending) {
    return insert === 'before'
      ? { ...listState, pendingBeforeIds: [entityId, ...pendingBeforeIds] }
      : { ...listState, pendingAfterIds: [...pendingAfterIds, entityId] };
  }

  const insertion =
    insert === 'before'
      ? { insertedBeforeIds: [entityId, ...(listState.insertedBeforeIds ?? [])] }
      : { insertedAfterIds: [...(listState.insertedAfterIds ?? []), entityId] };
  const ids = insert === 'before' ? [entityId, ...listState.ids] : [...listState.ids, entityId];
  const cursors = listState.cursors
    ? insert === 'before'
      ? [undefined, ...listState.cursors]
      : [...listState.cursors, undefined]
    : listState.cursors;

  return { ...listState, ...insertion, cursors, ids };
}

function getConnectionInsertIndex(
  listState: List,
  type: Exclude<FateLiveConnectionEvent['type'], 'deleteEdge' | 'invalidate'>,
  targetCursor: string | undefined,
): number | null {
  if (type === 'prependEdge' || type === 'prependNode') {
    return 0;
  }

  if (type === 'appendEdge' || type === 'appendNode') {
    return listState.ids.length;
  }

  if (targetCursor && listState.cursors) {
    const index = listState.cursors.indexOf(targetCursor);
    if (index >= 0) {
      return type === 'insertEdgeBefore' ? index : index + 1;
    }
  }

  return null;
}

function insertEdge(
  listState: List,
  entityId: EntityId,
  { connection, cursor, targetCursor, type }: LiveInsert,
): List | undefined {
  const isAppendEvent = type === 'appendEdge' || type === 'appendNode';
  const isPrependEvent = type === 'prependEdge' || type === 'prependNode';

  if (
    (isAppendEvent && listState.pendingAfterIds?.includes(entityId)) ||
    (isPrependEvent && listState.pendingBeforeIds?.includes(entityId))
  ) {
    return listState;
  }

  // An append or prepend can echo a local insertion. Only a targeted
  // insert should move an existing row.
  const visibleIndex = isAppendEvent || isPrependEvent ? listState.ids.indexOf(entityId) : -1;
  if (visibleIndex >= 0) {
    const acknowledge =
      !listState.acknowledgedInsertions?.includes(entityId) &&
      (listState.insertedBeforeIds?.includes(entityId) ||
        listState.insertedAfterIds?.includes(entityId));
    const updateCursor = cursor !== undefined && cursor !== listState.cursors?.[visibleIndex];
    return !updateCursor && !acknowledge
      ? listState
      : {
          ...listState,
          acknowledgedInsertions: acknowledge
            ? [...(listState.acknowledgedInsertions ?? []), entityId]
            : listState.acknowledgedInsertions,
          cursors: updateCursor
            ? listState.ids.map((_, index) =>
                index === visibleIndex ? cursor : listState.cursors?.[index],
              )
            : listState.cursors,
        };
  }

  const withoutExisting = withoutListMembers(listState, entityId);
  let visible = false;
  if (isAppendEvent || isPrependEvent) {
    const direction = isAppendEvent ? 'forward' : 'backward';
    const limit = getConnectionPageLimit(connection.args, direction);
    const full =
      limit !== null &&
      withoutExisting.ids.length + (withoutExisting.repeats?.length ?? 0) >= limit;
    const hasMore = isAppendEvent
      ? withoutExisting.pagination?.hasNext
      : withoutExisting.pagination?.hasPrevious;
    visible = (isAppendEvent ? connection.live?.append : connection.live?.prepend) === 'visible';
    if (hasMore || (full && (!visible || hasMore === undefined))) {
      const next = markConnectionPageAvailable(withoutExisting, direction);
      const pageCursor = isAppendEvent
        ? next.pagination.nextCursor
        : next.pagination.previousCursor;
      // With no cursor a reader can restart only in its original direction.
      // Show the row if hiding it would leave no way to load it.
      if (
        visible ||
        pageCursor !== undefined ||
        limit === 0 ||
        getPaginationArgsInfo(connection.args).direction === direction
      ) {
        const after = visible ? 'pendingAfterIds' : 'liveAfterIds';
        const before = visible ? 'pendingBeforeIds' : 'liveBeforeIds';
        return isAppendEvent
          ? { ...next, [after]: [...(next[after] ?? []), entityId] }
          : { ...next, [before]: [entityId, ...(next[before] ?? [])] };
      }
      visible = true;
    }
  }

  const index = getConnectionInsertIndex(withoutExisting, type, targetCursor);
  if (index == null) {
    return;
  }
  const ids = [...withoutExisting.ids];
  ids.splice(index, 0, entityId);

  const shouldStoreCursors = Boolean(withoutExisting.cursors) || cursor !== undefined;
  const cursors = shouldStoreCursors ? [...(withoutExisting.cursors ?? [])] : undefined;
  if (cursors) {
    while (cursors.length < withoutExisting.ids.length) {
      cursors.push(undefined);
    }
    cursors.splice(index, 0, cursor);
  }

  const inserted = visible || type === 'insertEdgeAfter' || type === 'insertEdgeBefore';
  return {
    ...withoutExisting,
    acknowledgedInsertions: inserted
      ? [...(withoutExisting.acknowledgedInsertions ?? []), entityId]
      : withoutExisting.acknowledgedInsertions,
    cursors,
    ids,
    insertedAfterIds:
      inserted && !isPrependEvent
        ? [...(withoutExisting.insertedAfterIds ?? []), entityId]
        : withoutExisting.insertedAfterIds,
    insertedBeforeIds:
      inserted && isPrependEvent
        ? [entityId, ...(withoutExisting.insertedBeforeIds ?? [])]
        : withoutExisting.insertedBeforeIds,
  };
}

export function applyEdit(list: List, id: EntityId, action: Position | 'delete'): List;
export function applyEdit(list: List, id: EntityId, action: ListEdit['action']): List | undefined;
export function applyEdit(list: List, id: EntityId, action: ListEdit['action']) {
  if (action === 'delete') {
    return withoutListMembers(list, id);
  }
  if (typeof action === 'string') {
    return insertMember(list, id, action);
  }
  return insertEdge(list, id, action);
}

// Replace exactly one interval. Cursor and membership use the same source index.
function spliceWindow(
  previousWindow: List,
  incomingIds: ReadonlyArray<EntityId>,
  fresh: Map<EntityId, string | undefined>,
  window: {
    boundaryIndex: number;
    cursorAnchor: number | undefined;
    hasCursorArg: boolean;
    incomingCursors?: ReadonlyArray<string | undefined>;
    isBackward: boolean;
    keepCursors: boolean;
    missingCursor: boolean;
    preserveTail: boolean;
    repeated: boolean;
    terminalPage: boolean;
  },
) {
  const {
    boundaryIndex,
    cursorAnchor,
    hasCursorArg,
    isBackward,
    keepCursors,
    missingCursor,
    preserveTail,
    terminalPage,
  } = window;
  const existingIds = previousWindow.ids;
  // Replace [from,to). The two retained segments keep their original order.
  const detached = hasCursorArg && cursorAnchor === undefined;
  let from = 0;
  let to = existingIds.length;
  if (detached) {
    from = to = isBackward ? 0 : existingIds.length;
  } else if (hasCursorArg && cursorAnchor !== undefined) {
    if (isBackward) {
      to = cursorAnchor;
      if (!terminalPage) {
        from = boundaryIndex >= 0 && boundaryIndex < to ? boundaryIndex : to;
      }
    } else {
      from = cursorAnchor + 1;
      if (!terminalPage) {
        to = boundaryIndex >= from ? boundaryIndex + 1 : from;
      }
    }
  } else if (isBackward) {
    from = preserveTail && boundaryIndex >= 0 ? boundaryIndex : existingIds.length;
  } else {
    to = preserveTail && boundaryIndex >= 0 ? boundaryIndex + 1 : 0;
  }
  // Only index this page. Old rows can supply a cursor omitted by a partial selection.
  const overlap = detached ? new Set<EntityId>() : undefined;
  // A repeat outside the replaced interval owns a different cursor.
  const replaced = window.repeated && !detached ? new Set<EntityId>() : undefined;
  if (overlap || replaced || (missingCursor && previousWindow.cursors)) {
    const end = replaced ? to : existingIds.length;
    for (let i = replaced ? from : 0; i < end; i++) {
      const id = existingIds[i];
      if (fresh.has(id) && !replaced?.has(id)) {
        overlap?.add(id);
        replaced?.add(id);
        if (fresh.get(id) === undefined) {
          fresh.set(id, previousWindow.cursors?.[i]);
        }
      }
    }
  }
  const ids: Array<EntityId> = [];
  const cursors = keepCursors ? new Array<string | undefined>() : undefined;
  // A retained edge can be a different occurrence of a replaced member.
  let repeated = window.repeated || !!window.incomingCursors;
  const retain = (start: number, end: number) => {
    const before = ids.length;
    for (let i = start; i < end; i++) {
      const id = existingIds[i];
      if (!overlap && fresh.has(id) && !replaced?.has(id)) {
        const cursor = previousWindow.cursors?.[i];
        const incoming = fresh.get(id);
        if (
          !hasCursorArg ||
          cursor === undefined ||
          incoming === undefined ||
          incoming === cursor
        ) {
          continue;
        }
        repeated = true;
      }
      ids.push(id);
      cursors?.push(overlap?.has(id) ? fresh.get(id) : previousWindow.cursors?.[i]);
    }
    return ids.length > before;
  };
  const leading = retain(0, from);
  for (let i = 0; i < incomingIds.length; i++) {
    const id = incomingIds[i];
    if (overlap?.has(id)) {
      continue;
    }
    ids.push(id);
    cursors?.push(window.incomingCursors ? window.incomingCursors[i] : fresh.get(id));
  }
  const trailing = retain(to, existingIds.length);
  const preserveCursorContinuation =
    cursorAnchor !== undefined && (isBackward ? leading : trailing);

  return { cursors, ids, preserveCursorContinuation, repeated };
}

export function reconcilePage(
  store: Pick<Store, 'read' | 'readTimes'>,
  edits: ReadonlyArray<ListEdit> | undefined,
  generation: number,
  previous: List | undefined,
  page: ReturnType<typeof indexPage>,
  options: PagePolicy,
): List | ReconcileMiss {
  const { fresh, ids: incomingIds, missingCursor, pagination: incomingPagination } = page;
  const { replace, resetInsertions } = options;
  const isBackward = options.direction === 'backward';
  const refreshStale = previous?.stale && options.refreshStale && !options.hasCursorArg;
  if (refreshStale) {
    previous = undefined;
  }
  const wireSize = incomingIds.length + (page.repeats?.length ?? 0);
  const preserveTail = Boolean(
    replace &&
    !options.hasCursorArg &&
    !resetInsertions &&
    previous &&
    options.pageLimit != null &&
    previous.ids.length + (previous.repeats?.length ?? 0) > Math.min(options.pageLimit, wireSize) &&
    (isBackward ? incomingPagination?.hasPrevious === true : incomingPagination?.hasNext === true),
  );
  const previousWindow =
    previous && (!replace || options.hasCursorArg || preserveTail)
      ? expandPage(previous)
      : undefined;
  const existingIds = previousWindow?.ids ?? [];
  const cursor = isBackward ? options.before : options.after;
  const cursorIndex =
    cursor === undefined
      ? -1
      : ((!isBackward && previous?.repeats
          ? previousWindow?.cursors?.lastIndexOf(cursor)
          : previousWindow?.cursors?.indexOf(cursor)) ?? -1);
  const cursorAnchor =
    cursorIndex >= 0
      ? cursorIndex
      : cursor !== undefined &&
          cursor === (isBackward ? previousWindow?.beforeCursor : previousWindow?.afterCursor)
        ? isBackward
          ? existingIds.length
          : -1
        : undefined;
  const terminalPage =
    (isBackward ? incomingPagination?.hasPrevious : incomingPagination?.hasNext) === false;

  const keepCursors =
    Boolean(previousWindow?.cursors) || options.hasCursorArg || page.cursors !== undefined;
  const tracking = !!(
    previous?.insertedBeforeIds?.length ||
    previous?.insertedAfterIds?.length ||
    previous?.pendingBeforeIds?.length ||
    previous?.pendingAfterIds?.length
  );
  let cursors: ReadonlyArray<string | undefined> | undefined;
  let preserveCursorContinuation = false;
  const incoming = previousWindow && page.repeats ? expandPage(page) : page;
  const boundary = isBackward ? incoming.ids[0] : incoming.ids.at(-1);
  let boundaryIndex = -1;
  if (previous?.repeats && previousWindow && boundary !== undefined) {
    // Interior edges may lack cursors, and some transports use IDs as
    // cursors. Prefer the matching occurrence in the requested interval.
    const position = isBackward
      ? (cursorAnchor ?? existingIds.length) - wireSize
      : (cursorAnchor ?? -1) + wireSize;
    const edge = isBackward ? incoming.cursors?.[0] : incoming.cursors?.at(-1);
    const old = previousWindow.cursors?.[position];
    if (
      existingIds[position] === boundary &&
      (old === undefined || edge === undefined || old === edge)
    ) {
      boundaryIndex = position;
    } else if (edge !== undefined) {
      boundaryIndex = previousWindow.cursors?.indexOf(edge) ?? -1;
    }
  }
  if (boundaryIndex < 0 && boundary !== undefined && (previousWindow || tracking)) {
    boundaryIndex = (previousWindow ?? previous)?.ids.indexOf(boundary) ?? -1;
  }
  let ids: ReadonlyArray<EntityId> = incomingIds;
  let repeats = page.repeats;
  if (previousWindow) {
    let repeated;
    ({ cursors, ids, preserveCursorContinuation, repeated } = spliceWindow(
      previousWindow,
      incoming.ids,
      fresh,
      {
        boundaryIndex,
        cursorAnchor,
        hasCursorArg: options.hasCursorArg,
        incomingCursors: page.repeats ? incoming.cursors : undefined,
        isBackward,
        keepCursors,
        missingCursor,
        preserveTail,
        repeated: !!previous?.repeats,
        terminalPage,
      },
    ));
    if (repeated) {
      ({ cursors, ids, repeats } = indexPage(ids, cursors ?? []));
    }
  } else if (keepCursors) {
    cursors = page.cursors ?? incomingIds.map((id) => fresh.get(id));
  }
  let acknowledgedInsertions = resetInsertions ? undefined : previous?.acknowledgedInsertions;
  let insertedBeforeIds = resetInsertions ? undefined : previous?.insertedBeforeIds;
  let insertedAfterIds = resetInsertions ? undefined : previous?.insertedAfterIds;

  let canonical: Set<EntityId> | undefined;
  if (!resetInsertions && tracking && previous) {
    const confirmInsertions = (
      existing: ReadonlyArray<EntityId> | undefined,
      pending: ReadonlyArray<EntityId> | undefined,
    ) => {
      const confirmed = pending?.filter((id) => fresh.has(id));
      return confirmed?.length ? [...new Set([...(existing ?? []), ...confirmed])] : existing;
    };
    insertedBeforeIds = confirmInsertions(insertedBeforeIds, previous.pendingBeforeIds);
    insertedAfterIds = confirmInsertions(insertedAfterIds, previous.pendingAfterIds);
    const acknowledged = new Set(acknowledgedInsertions);
    const complete =
      options.completeSnapshot ||
      (incomingPagination?.hasNext === false && incomingPagination.hasPrevious === false);
    // Replay new mutation inserts in order with live events. Carrying them
    // over now would move them ahead of every concurrent live append.
    let replayed: Set<EntityId> | undefined;
    if (edits) {
      for (const edit of edits) {
        if (edit.generation > generation && (edit.action === 'before' || edit.action === 'after')) {
          (replayed ??= new Set()).add(edit.id);
        }
      }
    }
    // Look up only tracked insertions. A terminal page can displace many
    // unconfirmed rows, so never scan the whole window for each one.
    let positions: Map<EntityId, number> | undefined;
    const rows = previousWindow?.ids ?? previous.ids;
    const previousIndex = (id: EntityId) => {
      if ((insertedBeforeIds?.length ?? 0) + (insertedAfterIds?.length ?? 0) <= 1) {
        return rows.indexOf(id);
      }
      if (!positions) {
        positions = new Map();
        for (const value of insertedBeforeIds ?? []) {
          positions.set(value, -1);
        }
        for (const value of insertedAfterIds ?? []) {
          positions.set(value, -1);
        }
        for (let i = 0; i < rows.length; i++) {
          const value = rows[i];
          if (positions.has(value)) {
            positions.set(value, i);
          }
        }
      }
      return positions.get(id) ?? -1;
    };
    const retainInsertion = (id: EntityId) => {
      if (fresh.has(id)) {
        acknowledged.add(id);
        return true;
      }
      if (replayed?.has(id)) {
        return false;
      }
      if (!acknowledged.has(id)) {
        return true;
      }
      const index = previousIndex(id);
      if (options.hasCursorArg) {
        return (
          cursorAnchor === undefined ||
          index < 0 ||
          (isBackward ? index >= cursorAnchor : index <= cursorAnchor) ||
          (!terminalPage &&
            (boundaryIndex < 0 || (isBackward ? index < boundaryIndex : index > boundaryIndex)))
        );
      }
      return (
        !complete &&
        (boundaryIndex < 0 ||
          index < 0 ||
          (isBackward ? index < boundaryIndex : index > boundaryIndex))
      );
    };
    insertedBeforeIds = insertedBeforeIds?.filter(retainInsertion);
    insertedAfterIds = insertedAfterIds?.filter(retainInsertion);
    const retained = new Set([...(insertedBeforeIds ?? []), ...(insertedAfterIds ?? [])]);
    const confirmed = [...acknowledged].filter((id) => retained.has(id));
    acknowledgedInsertions = confirmed.length ? confirmed : undefined;
    const mergedSet = (canonical = new Set(ids));
    const pendingIds = new Set([
      ...(previous.pendingBeforeIds ?? []),
      ...(previous.pendingAfterIds ?? []),
    ]);
    const missingInsertions = (values: ReadonlyArray<EntityId> | undefined) =>
      values?.filter((id) => !mergedSet.has(id) && !pendingIds.has(id)) ?? [];
    const front = missingInsertions(insertedBeforeIds);
    const back = missingInsertions(insertedAfterIds);
    if (front.length || back.length) {
      const oldCursor = (id: EntityId) => previousWindow?.cursors?.[previousIndex(id)];
      if (cursors) {
        cursors = [...front.map(oldCursor), ...cursors, ...back.map(oldCursor)];
      }
      ids = [...front, ...ids, ...back];
      canonical = undefined;
    }
  }

  const dropCanonical = (values: ReadonlyArray<EntityId> | undefined) => {
    if (!values?.length) {
      return undefined;
    }
    const members = (canonical ??= new Set(ids));
    const remaining = values.filter((id) => !members.has(id));
    return remaining.length ? remaining : undefined;
  };

  const previousPagination = previousWindow?.pagination;
  const newPagination = incomingPagination;
  // A continuation preserves the opposite edge. A refresh starting at
  // the original cursor replaces that edge, including its cursor.
  const keepOrigin =
    existingIds.length > 0 &&
    options.hasCursorArg &&
    cursorAnchor !== (isBackward ? existingIds.length : -1);
  const keepContinuation = options.hasCursorArg ? preserveCursorContinuation : preserveTail;
  const keepLeading = isBackward ? keepContinuation : keepOrigin;
  const keepTrailing = isBackward ? keepOrigin : keepContinuation;
  const leadingPagination = keepLeading ? (previousPagination ?? newPagination) : newPagination;
  const trailingPagination = keepTrailing ? (previousPagination ?? newPagination) : newPagination;

  const pagination =
    previousPagination || newPagination
      ? {
          hasNext: !!(trailingPagination?.hasNext ?? previousPagination?.hasNext),
          hasPrevious: !!(leadingPagination?.hasPrevious ?? previousPagination?.hasPrevious),
          nextCursor: trailingPagination?.nextCursor ?? previousPagination?.nextCursor,
          previousCursor: leadingPagination?.previousCursor ?? previousPagination?.previousCursor,
        }
      : undefined;

  // A smaller preview can reuse a larger page until a refresh removes rows.
  const coverage =
    ids.length + (repeats?.length ?? 0) < existingIds.length ? undefined : previousWindow;
  // Continuations expand one reader. Keep the original page boundary for
  // other readers of the same connection, including cache-only previews.
  let initialPageSize = previousWindow?.initialPageSize;
  const limit = options.pageLimit;
  const covered = isBackward ? coverage?.backwardPageLimit : coverage?.forwardPageLimit;
  if (limit !== undefined && (limit !== null || !covered)) {
    const more = isBackward ? incomingPagination?.hasPrevious : incomingPagination?.hasNext;
    if (more && wireSize && (limit === null || wireSize < limit)) {
      initialPageSize = wireSize;
    } else if (!more || (initialPageSize !== undefined && wireSize > initialPageSize)) {
      initialPageSize = undefined;
    }
  }
  const result = replayListEdits(store, edits, generation, {
    acknowledgedInsertions,
    afterCursor: keepLeading ? previousWindow?.afterCursor : options.after,
    backwardPageLimit:
      isBackward && options.pageLimit != null
        ? Math.max(coverage?.backwardPageLimit ?? 0, options.pageLimit)
        : coverage?.backwardPageLimit,
    beforeCursor: keepTrailing ? previousWindow?.beforeCursor : options.before,
    cursors,
    forwardPageLimit:
      !isBackward && options.pageLimit != null
        ? Math.max(coverage?.forwardPageLimit ?? 0, options.pageLimit)
        : coverage?.forwardPageLimit,
    ids,
    initialPageSize,
    ...(repeats && { repeats }),
    insertedAfterIds,
    insertedBeforeIds,
    liveAfterIds: dropCanonical(previous?.liveAfterIds),
    liveBeforeIds: dropCanonical(previous?.liveBeforeIds),
    pagination,
    pendingAfterIds: dropCanonical(previous?.pendingAfterIds),
    pendingBeforeIds: dropCanonical(previous?.pendingBeforeIds),
    stale: previous?.stale,
    windows: previous?.windows,
  });
  if (options.readAt !== undefined && 'ids' in result) {
    store.readTimes?.page(previousWindow ? previous : undefined, result, options.readAt);
  }
  return result;
}

function replayListEdits(
  store: Pick<Store, 'read'>,
  edits: ReadonlyArray<ListEdit> | undefined,
  generation: number,
  list: List,
): List | ReconcileMiss {
  if (!edits) {
    return list;
  }
  const snapshot = list;
  for (let index = 0; index < edits.length; index++) {
    const { action, generation: version, id } = edits[index];
    if (version <= generation) {
      continue;
    }
    if (action === 'delete') {
      // Consecutive removals need only a single pass over the page.
      let removed: Set<EntityId> | undefined;
      while (edits[index + 1]?.action === 'delete') {
        (removed ??= new Set([id])).add(edits[++index].id);
      }
      list = withoutListMembers(list, removed ?? id);
    } else if (!store.read(id)) {
      continue;
    } else if (typeof action === 'string') {
      list = applyEdit(list, id, action);
    } else {
      // If a transient anchor was added and removed during the read, a row
      // already in the snapshot may be in its final position or still need
      // moving. Only a fresh read can distinguish those orderings.
      const ambiguous =
        action.targetCursor &&
        snapshot.ids.includes(id) &&
        !snapshot.cursors?.includes(action.targetCursor);
      const next = ambiguous ? undefined : applyEdit(list, id, action);
      if (!next) {
        // The incoming window no longer contains the insertion anchor.
        return { action, list };
      }
      list = next;
    }
  }
  return list;
}

import { filterConnectionArgs } from './args.ts';
import { countPageRows, expandPage, initialWindowSize } from './list-page.ts';
import { getListWindowKey, type ListWindow } from './list.ts';
import { getErrorStatusCode } from './mutation.ts';
import type { NormalizationInput } from './normalization-input.ts';
import { FateRequestError } from './protocol.ts';
import { throwIfAborted } from './read-control.ts';
import type { List } from './store.ts';
import type { AnyRecord, Pagination, ConnectionMetadata } from './types.ts';

export type ConnectionPage = {
  input: NormalizationInput | undefined;
  items: Array<{ cursor: string | undefined; node: unknown }>;
  pagination: Pagination | undefined;
};

// Once a reader crosses its starting cursor, that cursor is inside the
// accumulated rows. Keep the number loaded on each side independently.
function oppositeSize(list: List, args: AnyRecord | undefined, backward: boolean) {
  const cursor = backward ? args?.before : args?.after;
  const index = typeof cursor === 'string' ? (list.cursors?.indexOf(cursor) ?? -1) : -1;
  return index < 0 ? 0 : backward ? countPageRows(list, index) : countPageRows(list, 0, index + 1);
}

function windowSpan(list: List, window: ListWindow, opposite: number, backward: boolean) {
  const cursor = backward ? window.end : window.start;
  if (!opposite || cursor === undefined) {
    return 0;
  }
  const index = list.cursors?.indexOf(cursor) ?? -1;
  if (index < 0) {
    return 0;
  }
  const outside = backward ? countPageRows(list, index + 1) : countPageRows(list, 0, index);
  return Math.max(0, opposite - outside);
}

export function restoreWindows(
  previous: List,
  next: List,
  args: AnyRecord | undefined,
  backward: boolean,
  pageCount: number,
): List {
  // Only a fresh origin page can establish a different page size. An
  // enlarged implicit request does not tell us the server's default.
  const initialPageSize =
    pageCount > 1 ||
    (args?.first === undefined &&
      args?.last === undefined &&
      previous.initialPageSize !== undefined)
      ? previous.initialPageSize
      : next.initialPageSize;
  if (!previous.windows) {
    return initialPageSize === next.initialPageSize ? next : { ...next, initialPageSize };
  }
  const rows = expandPage(previous);
  const incoming = expandPage(next);
  const offset = oppositeSize(rows, args, backward);
  const fresh = oppositeSize(incoming, args, backward);
  const windows: Record<string, ListWindow> = Object.create(null);
  for (const [key, window] of Object.entries(previous.windows)) {
    const span = windowSpan(rows, window, offset, backward);
    const edge = Math.max(0, fresh - span);
    const bound =
      span > 0 && fresh
        ? incoming.cursors?.[backward ? incoming.ids.length - 1 - edge : edge]
        : undefined;
    windows[key] =
      bound === undefined
        ? { size: window.size }
        : { [backward ? 'end' : 'start']: bound, size: window.size };
  }
  return { ...next, initialPageSize, windows };
}

export type LiveRecovery = {
  readers: ReadonlyArray<{ connection: ConnectionMetadata; pageLimit: number | null }>;
  signal: AbortSignal | undefined;
};

export async function recoverConnection(
  list: List,
  args: AnyRecord | undefined,
  backward: boolean,
  read: (args: AnyRecord | undefined, isolated: boolean) => Promise<ConnectionPage | undefined>,
  { readers, signal }: LiveRecovery,
) {
  list = expandPage(list);
  const opposite = oppositeSize(list, args, backward);
  const depth = countPageRows(list) - opposite;
  const filters = filterConnectionArgs(args);
  const requested = args?.first ?? args?.last;
  const limit = typeof requested === 'number' ? requested : undefined;
  const originalSize = limit ?? list.initialPageSize ?? Infinity;
  const isolated = Math.max(depth, opposite) > originalSize;
  // Grow a short terminal page when new rows arrive. A capped page already
  // has more rows available, so stop at its existing depth.
  const more = backward ? list.pagination?.hasPrevious : list.pagination?.hasNext;
  const mainSize = more && depth ? depth : Math.max(depth, limit ?? 0);
  // A transport may only provide cursors at page boundaries. End a page
  // at each smaller live preview so that reader can still load more.
  let useOriginal = mainSize <= originalSize;
  const mainCuts: Array<number> = [];
  const oppositeCuts: Array<number> = [];
  for (const { connection, pageLimit } of readers) {
    if (pageLimit) {
      // Even when both readers hit the old cap, a larger response must
      // not cross the smaller reader's boundary if the cap has changed.
      if (limit !== undefined && pageLimit < limit) {
        useOriginal = false;
      }
      const window = list.windows?.[connection.windowKey ?? getListWindowKey(connection.args)];
      const span = window ? windowSpan(list, window, opposite, backward) : 0;
      const size = (window?.size ?? initialWindowSize(list, pageLimit)) - span;
      if (size > 0 && size < mainSize) {
        mainCuts.push(size);
      }
      if (span > 0 && span < opposite) {
        oppositeCuts.push(span);
      }
    }
  }
  let cap = Infinity;
  let useDefault = false;
  const readSide = async (reverse: boolean, cursor: unknown, size: number) => {
    const pages: Array<ConnectionPage> = [];
    const key = reverse ? 'before' : 'after';
    const count = reverse ? 'last' : 'first';
    const primary = reverse === backward;
    const cuts = primary ? mainCuts : oppositeCuts;
    const target = primary ? mainSize : size;
    cuts.sort((a, b) => a - b);
    let boundary = 0;
    let loaded = 0;
    while (true) {
      throwIfAborted(signal);
      while (boundary < cuts.length && cuts[boundary] <= loaded) {
        boundary++;
      }
      const end = cuts[boundary] ?? target;
      const take = Math.min(end - loaded, cap);
      const initial = !pages.length && primary;
      const pageArgs = (n: number | undefined) => ({
        ...filters,
        ...(cursor != null ? { [key]: cursor } : null),
        ...(n !== undefined ? { [count]: n } : null),
      });
      const original = initial && end === target && useOriginal;
      const widened = !original && !useDefault && take > (limit ?? 0);
      let page;
      try {
        page = await read(original ? args : pageArgs(useDefault ? undefined : take), isolated);
      } catch (error) {
        // One bounded retry when an upstream server rejects the larger read.
        const status = error instanceof Error && getErrorStatusCode(error);
        if (
          !widened ||
          (error instanceof FateRequestError && error.code !== 'BAD_REQUEST') ||
          (status !== 400 && status !== 413)
        ) {
          throw error;
        }
        throwIfAborted(signal);
        page = await read(initial ? args : pageArgs(limit), isolated);
        useDefault = limit === undefined;
        cap = limit ?? Infinity;
      }
      if (!page) {
        return;
      }
      pages.push(page);
      loaded += page.items.length;
      const info = page.pagination;
      const more = reverse ? info?.hasPrevious : info?.hasNext;
      const next = reverse ? info?.previousCursor : info?.nextCursor;
      if (!more) {
        break;
      }
      if (next !== undefined && next === cursor) {
        throw new Error('fate: Live recovery received the same cursor twice.');
      }
      const pending = loaded < size || (end < target && loaded === end);
      if (!pending) {
        break;
      }
      if (!page.items.length || next === undefined) {
        throw new Error('fate: Live recovery cannot advance the page cursor.');
      }
      if (page.items.length < take) {
        cap = page.items.length;
      }
      cursor = next;
    }
    return reverse ? pages.reverse() : pages;
  };
  const main = await readSide(backward, backward ? args?.before : args?.after, depth);
  if (!main || !opposite) {
    return main;
  }

  // If the origin now lies at the end, start from that end without a cursor.
  const edge = backward ? main.at(-1)! : main[0];
  if (!edge.items.length) {
    return readSide(!backward, undefined, opposite);
  }
  const cursor = backward
    ? (edge.pagination?.nextCursor ?? edge.items.at(-1)?.cursor)
    : (edge.pagination?.previousCursor ?? edge.items[0]?.cursor);
  if (cursor === undefined) {
    throw new Error('fate: Live recovery is missing the opposite page cursor.');
  }
  const other = await readSide(!backward, cursor, opposite);
  return other && (backward ? main.concat(other) : other.concat(main));
}

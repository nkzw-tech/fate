import type { FateLiveConnectionEvent, FateOperation } from './protocol.ts';
import { isRecord } from './record.ts';
import type { AnyRecord, SelectionArgs } from './types.ts';

export type LiveRow = {
  changed?: ReadonlyArray<string>;
  field: string;
  id: string;
  nodeType: string;
};

const validHint = (event: AnyRecord): event is AnyRecord & Pick<LiveRow, 'nodeType' | 'changed'> =>
  typeof event.nodeType === 'string' &&
  (event.changed === undefined ||
    (Array.isArray(event.changed) && event.changed.every((key) => typeof key === 'string')));

export const validRow = (row: unknown): row is LiveRow =>
  isRecord(row) && typeof row.field === 'string' && typeof row.id === 'string' && validHint(row);

// Both delivery paths re-enter through the owner, including its projection,
// permissions and the member selections. A publisher cannot supply row data.
export async function readLiveRow(
  {
    args,
    procedure,
    select,
    selectionArgs,
  }: {
    args?: AnyRecord | undefined;
    procedure: string;
    select: ReadonlyArray<string>;
    selectionArgs?: SelectionArgs | undefined;
  },
  event: AnyRecord,
  read: (operation: Omit<FateOperation, 'id'>) => Promise<unknown>,
): Promise<FateLiveConnectionEvent> {
  const fallback = { type: 'invalidate' } as const;
  const [type, field, extra] = procedure.split('.');
  const { id, ...filters } = args ?? {};
  if (
    !field ||
    !validHint(event) ||
    extra !== undefined ||
    (typeof id !== 'string' && typeof id !== 'number') ||
    (typeof event.id !== 'string' && typeof event.id !== 'number')
  ) {
    return fallback;
  }
  const { changed, nodeType } = event;
  const liveRow = {
    field,
    id: String(event.id),
    nodeType,
    ...(changed !== undefined && { changed }),
  };

  const scoped: SelectionArgs = { [field]: { ...filters, first: 1 } };
  if (selectionArgs) {
    for (const key of Object.keys(selectionArgs)) {
      scoped[field + '.' + key] = selectionArgs[key];
    }
  }
  const rows = await read({
    ids: [id],
    kind: 'byId',
    liveRow,
    select: select.map((path) => field + '.' + path),
    selectionArgs: scoped,
    type,
  }).catch(() => undefined);
  const owner = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (!owner || String(owner.id) !== String(id)) {
    return fallback;
  }
  const items = owner[field]?.items;
  const edge = Array.isArray(items) && items.length === 1 ? items[0] : null;
  return edge?.node?.__typename === nodeType &&
    String(edge.node.id) === liveRow.id &&
    typeof edge.cursor === 'string' &&
    edge.cursor
    ? { edge, nodeType, type: 'updateNode' }
    : fallback;
}

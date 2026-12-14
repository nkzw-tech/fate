import { ConnectionTag, type ConnectionMetadata, type Pagination } from '@nkzw/fate';
import { getNodeView, type ConnectionSelection } from '@nkzw/fate/list';
import { useMemo } from 'react';

export type { ConnectionSelection };

export type LoadMoreFn = () => Promise<void>;

const getConnectionMetadata = (
  connection: { items?: ReadonlyArray<any>; pagination?: Pagination } | null | undefined,
) =>
  connection && typeof connection === 'object'
    ? ((connection as Record<symbol, unknown>)[ConnectionTag] as ConnectionMetadata | undefined)
    : null;

export const useListViewInfo = (
  selection: ConnectionSelection,
  connection: { items?: ReadonlyArray<any>; pagination?: Pagination } | null | undefined,
) => ({
  metadata: getConnectionMetadata(connection),
  nodeView: useMemo(() => getNodeView(selection), [selection]),
});

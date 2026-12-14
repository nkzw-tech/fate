import { ConnectionTag, type ConnectionMetadata, type Pagination } from '@nkzw/fate';

export type LoadMoreFn = () => Promise<void>;

export const getConnectionMetadata = (
  connection: { items?: ReadonlyArray<any>; pagination?: Pagination } | null | undefined,
) =>
  connection && typeof connection === 'object'
    ? ((connection as Record<symbol, unknown>)[ConnectionTag] as ConnectionMetadata | undefined)
    : null;

export { getNodeView, type ConnectionSelection } from '@nkzw/fate/list';

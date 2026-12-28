/**
 * The fate server library.
 *
 * @example
 * import { dataView } from '@nkzw/fate/server';
 *
 * @module @nkzw/fate/server
 */

export { alias } from './alias.ts';
export type { ReadSchema } from './argument-schema.ts';
export type { BoundMemoConfig, BoundResolverConfig } from './server/context.ts';
// Name the helper types so that apps can emit declarations for exported views.
export type {
  DefinedDataView,
  DefinedDataViewList,
  OwnerList,
  ReferenceField,
  PolymorphicList,
  MemoDeps,
  MemoSelectInput,
  NormalizeMemoSelect,
  ResolverField,
  MemoField,
  MemoSelection,
  CountSelection,
  CountWhere,
  DataViewListOptions,
  DataViewOrderBy,
  DataViewOrderDirection,
  DataViewResult,
  Entity,
  FieldSelection,
} from './server/dataView.ts';
export type {
  ConnectionItem,
  ConnectionPagination,
  ConnectionResult,
} from './server/connection.ts';
export type {
  SourcePlan,
  SourcePlanNode,
  OrderDirection,
  SourceConfig,
  SourceDefinition,
  SourceInput,
  SourceOrder,
  SourceOrderField,
  SourceRelationConfig,
  SourceRelation,
} from './server/source.ts';
export type { SourceRegistry } from './server/executor.ts';
export type {
  LiveConnectionEventType,
  LiveConnectionSourceEvent,
  LiveEventBus,
  LiveEventType,
  LiveSourceEvent,
} from './server/live.ts';
export type { AnyRecord as FateRecord } from './types.ts';
export type {
  ContextServer,
  FateServer,
  FateServerFailure,
  FateServerManifest,
  InferFateAPI,
  NativeFateAPI,
} from './server/http.ts';

export {
  defineGraph,
  type GraphTarget,
  type GraphTypes,
  type PublishedGraph,
} from './server/graph.ts';
export { FateRequestError } from './protocol.ts';
export {
  memo,
  count,
  createResolver,
  dataView,
  field,
  list,
  reference,
  resolver,
} from './server/dataView.ts';
export { withConnection, connectionArgs, selectionArgs } from './server/connection.ts';
export { partialRow } from './server/partial-row.ts';
export { createLiveEventBus } from './server/live.ts';
export {
  liveConnectionTopic,
  liveEntityTopic,
  liveGlobalConnectionTopic,
  liveOwnerTopic,
} from './liveTopics.ts';
export {
  FateFieldError,
  partial,
  createFateFetchHandler,
  createFateServer,
  createHonoFateHandler,
} from './server/http.ts';
export {
  resolveSourceById,
  resolveSourceByIds,
  resolveSourceConnection,
  refetchSourceById,
} from './server/executor.ts';
export { byIdInput } from './server/input.ts';
export { toPrismaSelect } from './server/prismaSelect.ts';
export { isRecord } from './record.ts';
export { getScopedArgs } from './server/queryArgs.ts';
export { bindSourceProcedures, createSourceProcedures } from './server/sourceRouter.ts';
export {
  createNestedSourcePlan,
  createSourcePlan,
  getNestedSelection,
  getNestedSourceInput,
  hasNestedSelection,
} from './server/source.ts';
export { createFateServerTypes } from './server/context.ts';

export type { LiveTopic } from './server/live-topic.ts';

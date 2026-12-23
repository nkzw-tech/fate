export {
  errorBoundary,
  type ErrorBoundary,
  type FieldResult,
  type FieldError,
} from './error-boundary.ts';
export { alias, type AliasedSelection, type AliasedView } from './alias.ts';
/**
 * The fate core library.
 *
 * @example
 * import { view } from '@nkzw/fate';
 *
 * @module @nkzw/fate
 */

export type {
  AnyRecord as FateRecord,
  SelectionArgs,
  CheckedRequest,
  ConnectionMetadata,
  ConnectionRef,
  Deferred,
  DeferredMetadata,
  DeferredSelection,
  Entity,
  EntityId,
  FateThenable,
  FateRoots,
  ListItem,
  Mask,
  MutationDefinition,
  MutationEntity,
  MutationIdentifier,
  MutationInput,
  MutationResult,
  OptimisticUpdater,
  NodesItem,
  Pagination,
  Request,
  RequestResult,
  Selection,
  ServerTypeName,
  TypeConfig,
  View,
  ViewData,
  ViewEntity,
  ViewEntityName,
  ViewRef,
  ViewSelection,
  PartialViewSnapshot,
  ViewSnapshot,
  ViewTag,
  ValueItem,
} from './types.ts';
export type { DeferredSnapshot, RequestMode, RequestOptions } from './client.ts';
export type { FateDehydratedState, HydrationLimits, HydrateOptions } from './hydration.ts';
export type {
  FateMutations,
  InsertionTarget,
  InsertPosition,
  ListInsertion,
  ListRemoval,
  MutationInsertion,
  MutationRemoval,
} from './mutation.ts';
export type { MutationContext, ReadContext, Transport } from './transport.ts';
export { withOptimisticSnapshot, type OptimisticSnapshot } from './optimistic-snapshot.ts';
export type {
  GraphQLMutationDefinition,
  GraphQLMutationInput,
  GraphQLMutationMap,
  GraphQLMutationOutput,
  GraphQLRootInput,
  GraphQLRootOutput,
  GraphQLValueRootDefinition,
  GraphQLTransportOptions,
} from './graphqlTransport.ts';

export { createClient, FateClient } from './client.ts';
export { ConnectionTag, DeferTag, DeferredTag, isViewTag } from './types.ts';
export { defer, getDeferredMetadata, isDeferred } from './defer.ts';
export { createTRPCTransport } from './transport.ts';
export {
  createGraphQLTransport,
  graphqlMutation,
  graphqlValueMutation,
  graphqlValueRoot,
} from './graphqlTransport.ts';
export { createHTTPTransport } from './httpTransport.ts';
export { liveConnectionTopic, liveEntityTopic, liveGlobalConnectionTopic } from './liveTopics.ts';
export { getListEntries } from './list.ts';
export type { ListEntry } from './list.ts';
export type { List } from './store.ts';
export type { InferFateAPI } from './server/http.ts';
export type {
  FateLiveConnectionEvent,
  FateLiveEvent,
  FateOperation,
  FateProtocolRequest,
  FateProtocolResponse,
} from './protocol.ts';
export { getSelectionPlan } from './selection.ts';
export { isRecord } from './record.ts';
export { mutation, temporaryId, valueMutation } from './mutation.ts';
export { clientRoot, clientValueRoot } from './root.ts';
export { toEntityId } from './ref.ts';
export { viewFor } from './viewFor.ts';
export { view, resolveView, type ParameterizedView } from './view.ts';

export type {
  PersistedMutationStatus,
  Persistence,
  PersistenceSession,
  PersistenceSnapshot,
  MutationIdentity,
  RequestPersistenceOptions,
} from './persistence-types.ts';

export type { GraphQLArgumentSchema } from './graphqlSchema.ts';

export { FateRequestError } from './protocol.ts';
export { GraphQLRequestError, type GraphQLErrorPayload } from './graphql-error.ts';

export type { OperationListener } from './operation-observer.ts';
export type { RequestObserver, RequestState, RequestStateOptions } from './request-observer.ts';

export { when, type ConditionalSelection } from './when.ts';

export type {
  GraphQLPage,
  GraphQLSelectedResult,
  SelectedMutationResult,
} from './graphql-types.ts';

export type { RefetchConfig, RefetchArgument, RefetchArguments } from './refetch.ts';

export {
  clientQuery,
  clientSchema,
  type ClientSchema,
  type ClientOf,
  type ClientStore,
  type ClientMutationBuilder,
  type ClientMutationContext,
  type ClientMutationStore,
  type EntityOf,
  type ClientDefinitionOf,
  type ClientRegistration,
  type RegisteredClient,
} from './client-schema.ts';
export { dataView, list, memo, field } from './data-view.ts';
export type { ViewObserver, ViewState } from './view-observer.ts';

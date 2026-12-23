/**
 * The vue fate library.
 *
 * @example
 * import { useView, view } from 'vue-fate';
 *
 * @module vue-fate
 */

export {
  alias,
  type AliasedSelection,
  clientRoot,
  clientValueRoot,
  createClient,
  createGraphQLTransport,
  createHTTPTransport,
  createTRPCTransport,
  defer,
  errorBoundary,
  type ErrorBoundary,
  FateRequestError,
  type FieldError,
  type FieldResult,
  graphqlMutation,
  graphqlValueMutation,
  graphqlValueRoot,
  GraphQLRequestError,
  mutation,
  temporaryId,
  valueMutation,
  toEntityId,
  type ConnectionRef,
  type InsertionTarget,
  type InsertPosition,
  type ListInsertion,
  type ListRemoval,
  type MutationInsertion,
  type MutationRemoval,
  type Deferred,
  type GraphQLMutationDefinition,
  type GraphQLMutationInput,
  type GraphQLMutationMap,
  type GraphQLMutationOutput,
  type GraphQLPage,
  type GraphQLSelectedResult,
  type SelectedMutationResult,
  type GraphQLRootInput,
  type GraphQLRootOutput,
  type GraphQLValueRootDefinition,
  type GraphQLTransportOptions,
  type FateDehydratedState,
  type HydrationLimits,
  type HydrateOptions,
  type InferFateAPI,
  type Pagination,
  type Persistence,
  type PersistenceSession,
  type PersistenceSnapshot,
  type RequestMode,
  type ViewRef,
  viewFor,
  view,
  when,
  type ConditionalSelection,
  type AliasedView,
  type ParameterizedView,
} from '@nkzw/fate';

export {
  createFatePlugin,
  FateClient,
  FateClientKey,
  provideFateClient,
  useFateClient,
} from './context.ts';
export { useListView, type ListViewState } from './useListView.ts';
export { useLiveListView } from './useLiveListView.ts';
export { useLiveView } from './useLiveView.ts';
export { useRequest, type RequestResource } from './useRequest.ts';
export { useRefetch } from './useRefetch.ts';
export { useView, type ViewResource } from './useView.ts';
export { useViews } from './useViews.ts';

export {
  clientQuery,
  clientSchema,
  dataView,
  list,
  memo,
  field,
  type ClientSchema,
  type ClientOf,
  type ClientStore,
  type ClientMutationBuilder,
  type ClientMutationContext,
  type ClientMutationStore,
  type EntityOf,
} from '@nkzw/fate';

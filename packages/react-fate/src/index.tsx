export { alias, type AliasedSelection } from '@nkzw/fate';
/**
 * The react fate library.
 *
 * @example
 * import { useView, view } from 'react-fate';
 *
 * @module react-fate
 */

export {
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
  type Pagination,
  type Persistence,
  type PersistenceSession,
  type PersistenceSnapshot,
  type RequestMode,
  type ViewRef,
  type InferFateAPI,
  viewFor,
  view,
  when,
  type ConditionalSelection,
  type AliasedView,
  type ParameterizedView,
} from '@nkzw/fate';

export { FateClient, useFateClient } from './context.tsx';
export { useFateAction } from './useFateAction.ts';
export { useLiveView } from './useLiveView.tsx';
export { useLiveListView } from './useLiveListView.tsx';
export { useView } from './useView.tsx';
export { useViews } from './useViews.tsx';
export { useRequest, type UseRequestOptions } from './useRequest.tsx';
export { useRefetch } from './useRefetch.tsx';
export { useListView } from './useListView.tsx';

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

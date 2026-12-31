import { withAliasSupport } from './alias-transport.ts';
import { responseField, schemaField, typeCondition } from './alias.ts';
import { getArgsAtPath, hashArgs } from './args.ts';
import { outputRelation, relationType } from './embedded.ts';
import type { FieldError } from './error-boundary.ts';
import { readErrorResponse } from './error-response.ts';
import { isFieldFailure, partialError, recoverMappedRecords } from './field-errors.ts';
import {
  durableMutationAlias,
  GraphQLRequestError,
  type GraphQLErrorPayload,
} from './graphql-error.ts';
import { readGraphQLIncremental } from './graphqlIncremental.ts';
import {
  graphQLFieldArguments,
  graphQLOutputRelations,
  isGraphQLEntity,
  isMixedEntity,
  validateGraphQLArguments,
  validateGraphQLRefetchMappings,
  validateGraphQLQueryRefetch,
  type GraphQLArgumentSchema,
  type GraphQLByIdConfig,
} from './graphqlSchema.ts';
import { createLiveEventQueue } from './live-event-queue.ts';
import { liveRetryGroup, isTransientStatus } from './live-retry.ts';
import {
  isNormalizationRead,
  registerNormalizationTransport,
  withNormalizationInput,
  type NormalizationInput,
} from './normalization-input.ts';
import type { MutationIdentity } from './persistence-types.ts';
import { abortable, batchReadControl, getAbortReason, throwIfAborted } from './read-control.ts';
import { isDate, isRecord } from './record.ts';
import { encodeRefetchArgs, getRefetchFields } from './refetch.ts';
import type { LiveHandlers, ReadContext, Transport } from './transport.ts';
import type {
  SelectionArgs,
  AnyRecord,
  Entity,
  MutationShape,
  Pagination,
  TypeConfig,
} from './types.ts';

type TransportMutations = Record<string, MutationShape>;
type EmptyTransportMutations = Record<never, MutationShape>;

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type HeadersFactory = HeadersInit | (() => HeadersInit | Promise<HeadersInit>);

type EventSourceConstructor = new (
  url: string,
  options?: { withCredentials?: boolean },
) => {
  addEventListener(type: string, listener: (event: Event) => void): void;
  close(): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
};

type GraphQLRootConfig = {
  connection?: 'relay';
  embedded?: boolean;
  field?: string;
  type: string;
};

/** Describes a GraphQL query field whose result is read as a value. */
export type GraphQLValueRootDefinition<Output = unknown, Input = unknown> = GraphQLRootConfig & {
  readonly __fateGraphQLRoot?: { input: Input; output: Output };
  embedded: true;
};

/** Extracts the arguments accepted by a GraphQL value root. */
export type GraphQLRootInput<Definition> =
  Definition extends GraphQLValueRootDefinition<infer _Output, infer Input> ? Input : never;
/** Extracts the result returned by a GraphQL value root. */
export type GraphQLRootOutput<Definition> =
  Definition extends GraphQLValueRootDefinition<infer Output, infer _Input> ? Output : never;

/** Defines a GraphQL query root for a value such as a count or a settings object. */
export function graphqlValueRoot<Output, Input = Record<string, never>>(options: {
  field?: string;
  type: string;
}): GraphQLValueRootDefinition<Output, Input> {
  return Object.freeze({ ...options, embedded: true }) as GraphQLValueRootDefinition<Output, Input>;
}

/** Describes how a fate mutation maps to a GraphQL mutation field and its result. */
export type GraphQLMutationDefinition<
  T extends Entity = Entity,
  Input = unknown,
  Output = unknown,
> = Readonly<{
  __fateGraphQLMutation?: {
    input: Input;
    output: Output;
  };
  entity: T['__typename'];
  field: string;
  inputArg?: false | string;
  type?: string;
}>;

/** Extracts the input accepted by a GraphQL mutation definition. */
export type GraphQLMutationInput<Definition> =
  Definition extends GraphQLMutationDefinition<any, infer Input, any> ? Input : never;

/** Extracts the result type of a GraphQL mutation definition. */
export type GraphQLMutationOutput<Definition> =
  Definition extends GraphQLMutationDefinition<any, any, infer Output> ? Output : never;

/** Maps GraphQL mutation definitions to the input and output types used by the transport. */
export type GraphQLMutationMap<Mutations> =
  Mutations extends Record<string, GraphQLMutationDefinition>
    ? {
        [K in keyof Mutations]: {
          input: GraphQLMutationInput<Mutations[K]>;
          output: GraphQLMutationOutput<Mutations[K]>;
        };
      }
    : EmptyTransportMutations;

type GraphQLMutationRuntimeConfig = {
  entity: string;
  field: string;
  inputArg?: false | string;
  type?: string;
};

type GraphQLLiveOptions = {
  connectionField?: string | undefined;
  entityField?: string | undefined;
  /** Select the optional fieldErrors JSON field on live event types. */
  fieldErrors?: boolean | undefined;
  url?: string | URL | undefined;
  withCredentials?: boolean | undefined;
};

/** Configures the GraphQL endpoint, request headers and mappings between roots and schema fields. */
export type GraphQLTransportOptions<
  Mutations extends TransportMutations = EmptyTransportMutations,
> = {
  byId?: Readonly<Record<string, GraphQLByIdConfig>> | undefined;
  decodeNodeId?: ((type: string, id: string | number) => string | number) | undefined;
  durableMutations?: ReadonlyArray<Extract<keyof Mutations, string>> | undefined;
  encodeNodeId?: ((type: string, id: string | number) => string | number) | undefined;
  eventSource?: EventSourceConstructor | undefined;
  fetch?: FetchLike | undefined;
  headers?: HeadersFactory | undefined;
  live?: boolean | GraphQLLiveOptions | undefined;
  mutateDurably?: Transport<Mutations>['mutateDurably'];
  mutations?: Record<Extract<keyof Mutations, string>, GraphQLMutationRuntimeConfig> | undefined;
  nodes?: boolean | undefined;
  roots?: Record<string, GraphQLRootConfig> | undefined;
  schema?: GraphQLArgumentSchema | undefined;
  streaming?: boolean | undefined;
  types: ReadonlyArray<Omit<TypeConfig, 'getId'> & Partial<Pick<TypeConfig, 'getId'>>>;
  url: string | URL;
};

type GraphQLResponse = {
  data?: unknown;
  errors?: Array<GraphQLErrorPayload>;
};

type PendingOperation = {
  alias: string;
  identity?: MutationIdentity;
  kind: 'mutation' | 'query';
  reject: (error: unknown) => void;
  resolve: (value: unknown) => void;
  selection: string;
  signal?: AbortSignal;
  transform: (value: unknown) => unknown;
  tree: SelectionTree;
  variables?: Record<string, { type: string; value: unknown }>;
};

type SelectionTree = {
  connection?: boolean;
  fields: Map<string, SelectionTree>;
  responseFields: Map<string, { field: string; key: string; selection: SelectionTree }>;
  wireAliases?: {
    byField: Map<string, Set<string>>;
    fieldsByAlias: Map<string, string>;
  };
};

// Keep wire keys for locating nulls in the response, but match generated
// union aliases against the same selection fields as successful reads.
function fieldResolver(tree: SelectionTree) {
  let current: SelectionTree | undefined = tree;
  return (key: string, edge: boolean) => {
    // Only normalized connections insert an implicit edges[index].node wrapper.
    if (edge && current?.connection) {
      return undefined;
    }
    const field =
      current?.wireAliases?.fieldsByAlias.get(key) ?? current?.responseFields.get(key)?.key ?? key;
    current = current?.fields.get(field);
    return field;
  };
}

const createSelectionTree = (): SelectionTree => ({
  fields: new Map(),
  responseFields: new Map(),
});

type GraphQLSSEExecutionResult<T> = {
  data?: T;
  errors?: Array<{ extensions?: { code?: string }; message?: string }>;
};

type GraphQLSSESink<T> = {
  complete(): void;
  error(error: unknown): void;
  next(result: T): void;
};

type GraphQLSSEClient = {
  dispose(): void;
  subscribe<T>(
    request: {
      extensions?: { fateRecovery: number };
      query: string;
      variables?: Record<string, unknown>;
    },
    sink: GraphQLSSESink<GraphQLSSEExecutionResult<Record<string, T>>>,
  ): () => void;
};

type GraphQLSSEModule = {
  createClient(options: {
    credentials: 'include' | 'same-origin';
    fetchFn: FetchLike;
    headers: () => Promise<Record<string, string>>;
    lazy: boolean;
    retryAttempts: number;
    singleConnection: boolean;
    url: string;
  }): GraphQLSSEClient;
};

type LiveEntityPayload = {
  data?: unknown;
  delete?: boolean;
  fieldErrors?: ReadonlyArray<FieldError>;
  id?: string | number;
  select?: Array<string>;
};

type LiveConnectionPayload =
  | {
      cursor?: string;
      fieldErrors?: ReadonlyArray<FieldError>;
      node?: unknown;
      nodeType?: string;
      targetCursor?: string;
      type:
        | 'appendEdge'
        | 'appendNode'
        | 'insertEdgeAfter'
        | 'insertEdgeBefore'
        | 'prependEdge'
        | 'prependNode';
    }
  | {
      id?: string | number;
      nodeType?: string;
      type: 'deleteEdge';
    }
  | {
      type: 'invalidate';
    };

const defaultFetch: FetchLike = (input, init) => globalThis.fetch(input, init);

const importGraphQLSSE = async (): Promise<GraphQLSSEModule> => {
  try {
    const { createClient } = await import('graphql-sse');
    return { createClient } as GraphQLSSEModule;
  } catch (error) {
    throw new Error(
      "fate(graphql): GraphQL live queries require the optional 'graphql-sse' package. Install it or pass live: false.",
      { cause: error },
    );
  }
};

const resolveHeaders = async (headers: HeadersFactory | undefined): Promise<HeadersInit> =>
  typeof headers === 'function' ? await headers() : (headers ?? {});

const requestHeaders = async (
  defaults: HeadersInit,
  headers: HeadersFactory | undefined,
): Promise<Headers> => {
  const result = new Headers(defaults);
  const custom = new Headers(await resolveHeaders(headers));

  custom.forEach((value, key) => {
    result.set(key, value);
  });

  return result;
};

const headersToRecord = (headers: Headers) => {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    result[key] = value;
  });
  return result;
};

const assertIdentifier = (value: string, context: string): string => {
  if (!/^[_A-Za-z][_0-9A-Za-z]*$/.test(value)) {
    throw new Error(`fate(graphql): Invalid GraphQL ${context} '${value}'.`);
  }
  return value;
};

const defaultEncodeNodeId = (type: string, id: string | number): string | number => `${type}-${id}`;

const defaultDecodeNodeId = (type: string, id: string | number): string | number => {
  if (typeof id !== 'string') {
    return id;
  }

  const prefix = `${type}-`;
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
};

const responseError = async (response: Response): Promise<Error> => {
  const { message, payload } = await readErrorResponse(response);
  const errors = payload?.errors;
  // Proxies can also return an "errors" array without answering the GraphQL operation.
  const graphQLErrors =
    Array.isArray(errors) &&
    errors.every((error) => isRecord(error) && typeof error.message === 'string')
      ? errors
      : [];
  return new GraphQLRequestError(graphQLErrors, {
    data: payload?.data,
    message,
    status: response.status,
  });
};

const assertGraphQLResponse = (value: unknown): GraphQLResponse => {
  if (!isRecord(value)) {
    throw new Error('fate(graphql): Invalid GraphQL response.');
  }

  return value as GraphQLResponse;
};

const graphQLLiteral = (value: unknown): string => {
  if (value === null) {
    return 'null';
  }

  const type = typeof value;
  if (type === 'string') {
    return JSON.stringify(value);
  }

  if (type === 'number' || type === 'boolean') {
    return String(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(graphQLLiteral).join(', ')}]`;
  }

  if (isDate(value)) {
    return JSON.stringify(value);
  }

  if (isRecord(value)) {
    return `{ ${Object.entries(value)
      .map(([key, entry]) => `${assertIdentifier(key, 'argument')}: ${graphQLLiteral(entry)}`)
      .join(', ')} }`;
  }

  if (value === undefined) {
    return 'null';
  }

  throw new Error(`fate(graphql): Cannot serialize GraphQL argument of type '${type}'.`);
};

const argsToGraphQL = (args?: Record<string, unknown>) => {
  const entries = args ? Object.entries(args).filter(([, value]) => value !== undefined) : [];
  if (entries.length === 0) {
    return '';
  }

  return `(${entries
    .map(([key, value]) => `${assertIdentifier(key, 'argument')}: ${graphQLLiteral(value)}`)
    .join(', ')})`;
};

const getTypeConfig = (types: ReadonlyMap<string, TypeConfig>, type: string): TypeConfig => {
  const config = types.get(type);
  if (!config) {
    throw new Error(`fate(graphql): Unknown entity type '${type}'.`);
  }
  return config;
};

const buildSelectionTree = (select: Iterable<string>): SelectionTree => {
  const root = createSelectionTree();

  for (const path of select) {
    let current = root;
    for (const segment of path.split('.')) {
      if (!segment) {
        continue;
      }

      let next = current.fields.get(segment);
      if (!next) {
        next = createSelectionTree();
        current.fields.set(segment, next);
        const responseKey = responseField(segment);
        if (!current.responseFields.has(responseKey)) {
          current.responseFields.set(responseKey, {
            field: schemaField(segment),
            key: segment,
            selection: next,
          });
        }
      }
      current = next;
    }
  }

  return root;
};

const concreteFieldName = (
  tree: SelectionTree,
  field: string,
  type: string,
  source = schemaField(field),
): string => {
  let alias = `fate_union_${type.length}_${type}_${responseField(field)}`;
  while (tree.responseFields.has(alias)) {
    alias = `_${alias}`;
  }
  const { byField, fieldsByAlias } = (tree.wireAliases ??= {
    byField: new Map(),
    fieldsByAlias: new Map(),
  });
  let aliases = byField.get(field);
  if (!aliases) {
    aliases = new Set();
    byField.set(field, aliases);
  }
  aliases.add(alias);
  fieldsByAlias.set(alias, field);
  return `${assertIdentifier(alias, 'alias')}: ${assertIdentifier(source, 'field')}`;
};

type ArgumentsForField = (type: string, field: string, args?: Record<string, unknown>) => string;

const buildRecordSelection = ({
  args,
  argumentsForField,
  embedded,
  members,
  path,
  schema,
  tree,
  type,
  types,
}: {
  args?: SelectionArgs;
  argumentsForField: ArgumentsForField;
  embedded?: boolean;
  members?: ReadonlyMap<string, ReadonlyArray<string>>;
  path: string;
  schema?: GraphQLArgumentSchema;
  tree: SelectionTree;
  type: string;
  types: ReadonlyMap<string, TypeConfig>;
}): string => {
  const hasConflictingTypes = (field: string, concreteTypes: ReadonlyArray<string>) =>
    concreteTypes.length > 1 &&
    concreteTypes.some(
      (type) =>
        schema?.fieldAliases?.[type]?.[field] ||
        schema?.outputs?.[type]?.[field] !== schema?.outputs?.[concreteTypes[0]]?.[field],
    );

  const walk = (
    currentType: string,
    currentTree: SelectionTree,
    currentPath: string,
    embedded = false,
  ): string => {
    const config = getTypeConfig(types, currentType);
    const possibleTypes = config.possibleTypes ?? [];
    // Ask for the IDs of entity members when other members have none.
    const mixedIds = embedded && possibleTypes.length ? members?.get(currentType) : undefined;
    const needsConcreteIds =
      !embedded &&
      possibleTypes.length > 0 &&
      schema?.outputs !== undefined &&
      !schema.outputs[currentType]?.id;
    const fields = new Set([
      ...currentTree.fields.keys(),
      ...(embedded && !mixedIds && (currentTree === tree || !possibleTypes.length)
        ? []
        : embedded || needsConcreteIds
          ? ['__typename']
          : ['id', '__typename']),
      ...getRefetchFields(config.refetch),
    ]);
    const lines: Array<string> = [];
    let pages: Set<string> | undefined;
    let fragments: Map<string, Array<string>> | undefined;
    const fragment = (type: string) => {
      fragments ??= new Map();
      let lines = fragments.get(type);
      if (!lines) {
        lines = [];
        fragments.set(type, lines);
      }
      return lines;
    };

    for (const field of [...fields].sort()) {
      if (field === '__typename') {
        lines.push('__typename');
        continue;
      }

      const childTree = currentTree.fields.get(field) ?? createSelectionTree();
      const sourceField = schemaField(field);
      const condition = typeCondition(field);
      if (condition && condition !== currentType && !possibleTypes.includes(condition)) {
        continue;
      }
      if (needsConcreteIds && field === 'id') {
        continue;
      }
      const fieldPath = currentPath ? `${currentPath}.${field}` : field;
      const fieldTypes = condition
        ? [condition]
        : sourceField === '__typename'
          ? [currentType]
          : (schema?.unions?.[currentType] ??
            (needsConcreteIds && sourceField === 'id' ? possibleTypes : [currentType]));

      const needsAlias = hasConflictingTypes(sourceField, fieldTypes);
      for (const fieldType of fieldTypes) {
        const aliases = schema?.fieldAliases?.[fieldType];
        const mapped =
          aliases && Object.hasOwn(aliases, sourceField) ? aliases[sourceField] : undefined;
        const values = getArgsAtPath(args, fieldPath);
        // Two projections of one snapshot would overwrite the same embedded array.
        if (mapped && currentTree.fields.size > 1) {
          const key = `${fieldType}.${sourceField}:${hashArgs(values ?? {})}`;
          if (pages?.has(key)) {
            throw new Error(
              `fate(graphql): Combine selections for '${fieldType}.${sourceField}' with the same arguments.`,
            );
          }
          (pages ??= new Set()).add(key);
        }
        const wireField = mapped ?? sourceField;
        const fieldName = needsAlias
          ? concreteFieldName(currentTree, field, fieldType, wireField)
          : mapped || field.includes(':')
            ? `${assertIdentifier(responseField(field), 'alias')}: ${assertIdentifier(wireField, 'field')}`
            : assertIdentifier(field, 'field');
        const selections = fieldType === currentType ? lines : fragment(fieldType);
        const descriptor = types.get(fieldType)?.fields?.[sourceField];
        if (sourceField === '__typename') {
          selections.push(fieldName);
          continue;
        }
        const fieldArguments = argumentsForField(fieldType, wireField, values);

        if (descriptor && typeof descriptor === 'object' && 'type' in descriptor) {
          selections.push(
            `${fieldName}${fieldArguments} { ${walk(descriptor.type, childTree, fieldPath)} }`,
          );
          continue;
        }

        if (descriptor && typeof descriptor === 'object' && 'embedded' in descriptor) {
          selections.push(
            `${fieldName}${fieldArguments} { ${walk(descriptor.embedded, childTree, fieldPath, true)} }`,
          );
          continue;
        }

        if (descriptor && typeof descriptor === 'object' && 'listOf' in descriptor) {
          if (descriptor.array) {
            selections.push(
              `${fieldName}${fieldArguments} { ${walk(descriptor.listOf, childTree, fieldPath)} }`,
            );
            continue;
          }
          childTree.connection = true;
          selections.push(
            `${fieldName}${fieldArguments} { edges { cursor node { ${walk(
              descriptor.listOf,
              childTree,
              fieldPath,
            )} } } pageInfo { endCursor hasNextPage hasPreviousPage startCursor } }`,
          );
          continue;
        }

        selections.push(`${fieldName}${fieldArguments}`);
      }
    }

    const implicitIds = needsConcreteIds
      ? possibleTypes
      : mixedIds && !currentTree.fields.has('id')
        ? mixedIds
        : undefined;
    if (implicitIds) {
      const aliasIds = hasConflictingTypes('id', implicitIds);
      for (const concrete of implicitIds) {
        fragment(concrete).push(aliasIds ? concreteFieldName(currentTree, 'id', concrete) : 'id');
      }
    }
    for (const concrete of possibleTypes) {
      for (const field of getRefetchFields(types.get(concrete)?.refetch)) {
        if (!currentTree.fields.has(field) && (embedded || field !== 'id')) {
          const fieldName = hasConflictingTypes(field, possibleTypes)
            ? concreteFieldName(currentTree, field, concrete)
            : field;
          fragment(concrete).push(`${fieldName}${argumentsForField(concrete, field)}`);
        }
      }
    }
    for (const [concrete, fields] of fragments ?? []) {
      lines.push(`... on ${assertIdentifier(concrete, 'type')} { ${fields.join(' ')} }`);
    }
    return lines.join(' ');
  };

  return walk(type, tree, path, embedded);
};

type GraphQLValueShape = 'connection' | 'record' | 'scalar';

class GraphQLInput implements NormalizationInput {
  private readonly children = new Map<string, Map<string | undefined, GraphQLInput>>();
  private readonly responseKeys = new Map<string, string>();

  constructor(
    private readonly decodeNodeId: (type: string, id: string | number) => string | number,
    private readonly types: ReadonlyMap<string, TypeConfig>,
    private readonly selection?: SelectionTree,
    private readonly type?: string,
    private readonly shape: GraphQLValueShape = 'record',
  ) {
    for (const [responseKey, field] of selection?.responseFields ?? []) {
      if (field.key !== responseKey) {
        this.responseKeys.set(field.key, responseKey);
      }
    }
  }

  keys(record: AnyRecord): Array<string> {
    const keys = Object.keys(record);
    const wireAliases = this.selection?.wireAliases;
    if (this.responseKeys.size || wireAliases) {
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index];
        keys[index] =
          wireAliases?.fieldsByAlias.get(key) ??
          this.selection?.responseFields.get(key)?.key ??
          key;
      }
    }
    return keys;
  }

  private responseKey(record: AnyRecord, key: string): string {
    const aliases = this.selection?.wireAliases?.byField.get(key);
    if (aliases) {
      for (const alias of aliases) {
        if (Object.hasOwn(record, alias)) {
          return alias;
        }
      }
    }
    return this.responseKeys.get(key) ?? key;
  }

  has(record: AnyRecord, key: string): boolean {
    return Object.hasOwn(record, this.responseKey(record, key));
  }

  get(record: AnyRecord, key: string): unknown {
    const value = record[this.responseKey(record, key)];
    if (key !== 'id' && (!key.includes(':') || schemaField(key) !== 'id')) {
      return value;
    }
    const type = typeof record.__typename === 'string' ? record.__typename : this.type;
    return type && (typeof value === 'string' || typeof value === 'number')
      ? this.decodeNodeId(type, value)
      : value;
  }

  child(record: AnyRecord, key: string): GraphQLInput {
    const type =
      typeCondition(key) ?? (typeof record.__typename === 'string' ? record.__typename : this.type);
    let byType = this.children.get(key);
    const cached = byType?.get(type);
    if (cached) {
      return cached;
    }
    const descriptor = type ? outputRelation(this.types, type, schemaField(key)) : undefined;
    const childType = relationType(descriptor);
    const shape =
      !descriptor || descriptor === 'scalar'
        ? 'scalar'
        : 'listOf' in descriptor && !descriptor.array
          ? 'connection'
          : 'record';
    const responseKey = this.responseKeys.get(key) ?? key;
    const selection =
      this.selection?.responseFields.get(responseKey)?.selection ?? this.selection?.fields.get(key);
    const child = new GraphQLInput(this.decodeNodeId, this.types, selection, childType, shape);
    if (!byType) {
      byType = new Map();
      this.children.set(key, byType);
    }
    byType.set(type, child);
    return child;
  }

  connection(value: unknown, materialize = false) {
    if (
      this.shape !== 'connection' ||
      !isRecord(value) ||
      !(value.edges === null || Array.isArray(value.edges))
    ) {
      return value;
    }
    const pageInfo = isRecord(value.pageInfo) ? value.pageInfo : {};
    const items: Array<{ cursor: string | undefined; node: unknown }> = [];
    for (const edge of value.edges ?? []) {
      if (isRecord(edge) && edge.node != null) {
        items.push(
          !materialize && (edge.cursor === undefined || typeof edge.cursor === 'string')
            ? (edge as { cursor: string | undefined; node: unknown })
            : {
                cursor: typeof edge.cursor === 'string' ? edge.cursor : undefined,
                node: materialize ? this.materializeRecord(edge.node) : edge.node,
              },
        );
      }
    }
    return {
      items,
      pagination: {
        hasNext: pageInfo.hasNextPage === true,
        hasPrevious: pageInfo.hasPreviousPage === true,
        nextCursor: typeof pageInfo.endCursor === 'string' ? pageInfo.endCursor : undefined,
        previousCursor: typeof pageInfo.startCursor === 'string' ? pageInfo.startCursor : undefined,
      } satisfies Pagination,
    };
  }

  materialize(value: unknown): unknown {
    if (isFieldFailure(value)) {
      return value;
    }
    if (this.shape === 'scalar') {
      return structuredClone(value);
    }
    const connection = this.connection(value, true);
    return connection !== value ? connection : this.materializeRecord(value);
  }

  private materializeRecord(value: unknown): unknown {
    if (isFieldFailure(value)) {
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((entry) =>
        entry && typeof entry === 'object' ? this.materializeRecord(entry) : entry,
      );
    }
    if (!isRecord(value)) {
      return value;
    }
    const result: AnyRecord = {};
    for (const key of this.keys(value)) {
      const entry = this.get(value, key);
      result[key] =
        entry && typeof entry === 'object' ? this.child(value, key).materialize(entry) : entry;
    }
    // oxlint-disable-next-line quality/no-known-value-widening -- The recursive materializer also returns opaque values from transport responses.
    return result;
  }

  read(value: unknown): unknown {
    return withNormalizationInput(this.connection(value), this);
  }
}

const normalizeGraphQLValue = ({
  context,
  decodeNodeId,
  selection,
  shape,
  type,
  types,
  value,
}: {
  context?: ReadContext;
  decodeNodeId: (type: string, id: string | number) => string | number;
  selection?: SelectionTree;
  shape?: GraphQLValueShape;
  type?: string;
  types: ReadonlyMap<string, TypeConfig>;
  value: unknown;
}): unknown => {
  const input = new GraphQLInput(decodeNodeId, types, selection, type, shape);
  return isNormalizationRead(context) ? input.read(value) : input.materialize(value);
};

const graphQLRequest = async ({
  fetchImpl,
  headers,
  identity,
  query,
  signal,
  streaming,
  url,
  variables,
}: {
  fetchImpl: FetchLike;
  headers: HeadersFactory | undefined;
  identity?: MutationIdentity;
  query: string;
  signal?: AbortSignal;
  streaming?: boolean;
  url: string;
  variables?: Record<string, unknown>;
}) => {
  const requestHeadersValue = await requestHeaders(
    streaming
      ? {
          accept:
            'multipart/mixed;incrementalSpec=v0.2, application/graphql-response+json, application/json',
          'content-type': 'application/json',
        }
      : { 'content-type': 'application/json' },
    headers,
  );
  throwIfAborted(signal);
  const response = await fetchImpl(url, {
    body: JSON.stringify({
      ...(identity && { extensions: { fateMutation: identity } }),
      query,
      variables,
    }),
    headers: requestHeadersValue,
    method: 'POST',
    signal,
  });

  if (!response.ok) {
    throw await responseError(response);
  }

  return response;
};

const terminalLiveErrors = new Set([
  'BAD_REQUEST',
  'FORBIDDEN',
  'NOT_FOUND',
  'UNAUTHORIZED',
  'GRAPHQL_VALIDATION_FAILED',
  'GRAPHQL_PARSE_FAILED',
]);

/** Maps a mutation to a GraphQL field that returns an entity. */
export function graphqlMutation<T extends Entity, Input, Output>(
  entity: T['__typename'],
  options: { field: string; inputArg?: false | string },
): GraphQLMutationDefinition<T, Input, Output> {
  return Object.freeze({
    entity,
    field: options.field,
    inputArg: options.inputArg,
  }) as GraphQLMutationDefinition<T, Input, Output>;
}

/** Maps a mutation to a GraphQL field that returns a value without an entity ID. */
export function graphqlValueMutation<Input, Output>(options: {
  field: string;
  inputArg?: false | string;
  type?: string;
}): GraphQLMutationDefinition<{ __typename: '__value__' }, Input, Output> {
  return Object.freeze({ entity: '__value__', ...options }) as GraphQLMutationDefinition<
    { __typename: '__value__' },
    Input,
    Output
  >;
}

/**
 * Sends fate selections to a GraphQL endpoint and maps the response back to the client.
 *
 * @example
 * const transport = createGraphQLTransport({ types: [{ type: 'Post' }], url: '/graphql' });
 */
export function createGraphQLTransport<
  Mutations extends TransportMutations = EmptyTransportMutations,
>({
  byId,
  decodeNodeId = defaultDecodeNodeId,
  durableMutations,
  encodeNodeId = defaultEncodeNodeId,
  fetch: fetchImpl = defaultFetch,
  headers,
  live = true,
  mutateDurably,
  mutations,
  nodes = true,
  roots,
  schema,
  streaming = false,
  types: typeConfigs,
  url,
}: GraphQLTransportOptions<Mutations>): Transport<Mutations> {
  validateGraphQLRefetchMappings(byId, schema);
  const endpoint = String(url);
  const types = new Map<string, TypeConfig>(
    graphQLOutputRelations(schema).map((type) => [
      type.type,
      { ...type, getId: (record: unknown) => (record as { id: string }).id },
    ]),
  );
  for (const config of typeConfigs) {
    const inferred = types.get(config.type);
    types.set(config.type, {
      ...inferred,
      ...config,
      fields: { ...inferred?.fields, ...config.fields },
    } as TypeConfig);
  }
  const isPolymorphic = (type: string) => Boolean(types.get(type)?.possibleTypes?.length);
  let members: Map<string, ReadonlyArray<string>> | undefined;
  for (const config of types.values()) {
    if (schema && config.possibleTypes?.length && !isGraphQLEntity(schema, config.type)) {
      const entities = config.possibleTypes.filter((name) => isMixedEntity(schema, name));
      if (entities.length) {
        (members ??= new Map()).set(config.type, entities);
      }
    }
    if (config.refetch) {
      validateGraphQLQueryRefetch(config.type, config.refetch, roots, schema);
    }
  }
  let nextQueryId = 0;
  let nextQueryVariableId = 0;
  const operationArguments = (kind: PendingOperation['kind'] = 'query') => {
    let nextMutationVariableId = 0;
    const variables: NonNullable<PendingOperation['variables']> = {};
    const argumentsForField: ArgumentsForField = (type, field, args) => {
      if (!schema) {
        return argsToGraphQL(args);
      }
      const definitions = graphQLFieldArguments(schema, type, field);
      if (!definitions) {
        throw new Error(`fate(graphql): Unknown field '${type}.${field}'.`);
      }
      const values = validateGraphQLArguments(schema, definitions, args, `${type}.${field}`);
      const entries = Object.entries(values).map(([key, value]) => {
        const name = `v${kind === 'mutation' ? ++nextMutationVariableId : ++nextQueryVariableId}`;
        variables[name] = { type: definitions[key].type, value };
        return `${key}: $${name}`;
      });
      return entries.length ? `(${entries.join(', ')})` : '';
    };
    return { argumentsForField, variables };
  };
  let pending: Array<PendingOperation> = [];
  let scheduled = false;
  let graphQLLiveClient: GraphQLSSEClient | undefined;
  let graphQLSSEModule: Promise<GraphQLSSEModule> | undefined;

  const enqueue = (operation: Omit<PendingOperation, 'alias' | 'reject' | 'resolve'>) =>
    abortable(
      new Promise<unknown>((resolve, reject) => {
        pending.push({
          ...operation,
          alias:
            operation.kind === 'query'
              ? `f${++nextQueryId}`
              : operation.identity
                ? durableMutationAlias
                : 'f1',
          reject,
          resolve,
        });

        if (!scheduled) {
          scheduled = true;
          queueMicrotask(flush);
        }
      }),
      operation.signal,
    );

  const execute = async (queued: ReadonlyArray<PendingOperation>) => {
    const operations = queued.filter((operation) => {
      if (operation.signal?.aborted) {
        operation.reject(getAbortReason(operation.signal));
        return false;
      }
      return true;
    });
    if (!operations.length) {
      return;
    }
    const { identity, kind } = operations[0];
    const control = batchReadControl(operations);
    try {
      const variables = Object.assign(
        {},
        ...operations.map((entry) => entry.variables),
      ) as NonNullable<PendingOperation['variables']>;
      const definitions = Object.entries(variables).map(
        ([name, variable]) => `$${name}: ${variable.type}`,
      );
      const variableDefinitions = definitions.length ? `(${definitions.join(', ')})` : '';
      const incremental = streaming && kind === 'query';
      const request = (defer: boolean) =>
        graphQLRequest({
          fetchImpl,
          headers,
          identity,
          query: `${kind} ${kind === 'query' ? 'FateQuery' : 'FateMutation'}${variableDefinitions}${identity ? ' @fateDurable' : ''} { ${operations
            .map((entry) =>
              defer
                ? `... @defer(label: "${entry.alias}") { ${entry.alias}: ${entry.selection} }`
                : `${entry.alias}: ${entry.selection}`,
            )
            .join(' ')} }`,
          signal: control?.signal,
          streaming: defer,
          url: endpoint,
          variables: schema
            ? Object.fromEntries(
                Object.entries(variables).map(([name, variable]) => [name, variable.value]),
              )
            : undefined,
        });
      let response = await request(incremental);
      const contentType = response.headers.get('content-type') || '';
      if (
        incremental &&
        /^multipart\/mixed\s*(?:;|$)/i.test(contentType) &&
        !/;\s*incrementalSpec\s*=/i.test(contentType.replaceAll(/"(?:\\.|[^"\\])*"/g, ''))
      ) {
        void response.body?.cancel().catch(() => {});
        response = await request(false);
      }
      const status = response.status;
      const deliver = (
        operation: PendingOperation,
        data: unknown,
        errors: ReadonlyArray<GraphQLErrorPayload>,
      ) => {
        if (operation.signal?.aborted) {
          operation.reject(getAbortReason(operation.signal));
        } else if (errors.length) {
          const error = new GraphQLRequestError(errors, { data, status });
          operation.reject(
            data != null &&
              errors.every((e) => e.path?.[0] === operation.alias && e.path.length > 1)
              ? partialError(error, {
                  data,
                  errors: errors.map((e) => ({
                    ...(typeof e.extensions?.code === 'string' && { code: e.extensions.code }),
                    message: e.message ?? error.message,
                    path: e.path!.slice(1),
                  })),
                  fieldResolver: () => fieldResolver(operation.tree),
                  transform: operation.transform,
                })
              : error,
          );
        } else {
          operation.resolve(operation.transform(data));
        }
      };
      if (
        incremental &&
        response.headers.get('content-type')?.toLowerCase().startsWith('multipart/mixed')
      ) {
        const waiting = new Map(operations.map((operation) => [operation.alias, operation]));
        await readGraphQLIncremental(
          response,
          new Set(waiting.keys()),
          ({ alias, data, errors }) => {
            const operation = waiting.get(alias)!;
            deliver(operation, data, errors);
            waiting.delete(alias);
            control?.complete(operation);
          },
          control?.signal,
        );
        return;
      }
      const { data, errors = [] } = assertGraphQLResponse(await response.json());
      const aliases = new Set(operations.map((operation) => operation.alias));
      const errorsByAlias = new Map<string, Array<GraphQLErrorPayload>>();
      const globalErrors: Array<GraphQLErrorPayload> = [];

      for (const error of errors) {
        const alias = typeof error.path?.[0] === 'string' ? error.path[0] : undefined;
        if (alias && aliases.has(alias)) {
          const aliasErrors = errorsByAlias.get(alias) ?? [];
          aliasErrors.push(error);
          errorsByAlias.set(alias, aliasErrors);
        } else {
          globalErrors.push(error);
        }
      }

      if (globalErrors.length || !isRecord(data)) {
        throw new GraphQLRequestError(errors, {
          data,
          kind: isRecord(data) || (data == null && errors.length > 0) ? 'execution' : 'protocol',
          message: 'fate(graphql): Expected a GraphQL response data object.',
          status,
        });
      }

      for (const operation of operations) {
        if (operation.signal?.aborted) {
          operation.reject(getAbortReason(operation.signal));
          continue;
        }

        if (!errorsByAlias.has(operation.alias) && !Object.hasOwn(data, operation.alias)) {
          operation.reject(
            new GraphQLRequestError([], {
              data,
              kind: 'protocol',
              message: `fate(graphql): Response is missing result '${operation.alias}'.`,
              status,
            }),
          );
          continue;
        }

        deliver(operation, data[operation.alias], errorsByAlias.get(operation.alias) ?? []);
      }
    } catch (error) {
      for (const operation of operations) {
        operation.reject(error);
      }
    } finally {
      control?.dispose();
    }
  };

  const flush = async () => {
    scheduled = false;
    const batch = pending;
    pending = [];
    // Names belong to one GraphQL document so servers can reuse parsed queries.
    nextQueryId = 0;
    nextQueryVariableId = 0;

    await Promise.all([
      execute(batch.filter((operation) => operation.kind === 'query')),
      (async () => {
        // Separate executions prevent non-null failures from skipping sibling mutations.
        // Preserve the invocation order that GraphQL previously provided within each batch.
        for (const operation of batch) {
          if (operation.kind === 'mutation') {
            await execute([operation]);
          }
        }
      })(),
    ]);
  };

  const mutate = <K extends Extract<keyof Mutations, string>>(
    name: K,
    input: Mutations[K]['input'],
    select: ReadonlySet<string>,
    selectionArgs?: SelectionArgs,
    identity?: MutationIdentity,
  ) => {
    const mutation = mutations?.[name];
    if (!mutation) {
      throw new Error(`fate(graphql): Missing mutation mapping for '${name}'.`);
    }

    const { argumentsForField, variables } = operationArguments('mutation');
    const field = assertIdentifier(mutation.field, 'mutation');
    const tree = buildSelectionTree(select);
    const args =
      mutation.inputArg === false
        ? ((input ?? {}) as Record<string, unknown>)
        : { [mutation.inputArg ?? 'input']: input };
    const selection =
      mutation.entity === '__value__' && !mutation.type
        ? ''
        : buildRecordSelection({
            args: selectionArgs,
            argumentsForField,
            embedded: mutation.entity === '__value__',
            members,
            path: '',
            schema,
            tree,
            type: mutation.type ?? mutation.entity,
            types,
          });

    return enqueue({
      identity,
      kind: 'mutation',
      selection: `${field}${argumentsForField(schema?.mutationType ?? 'Mutation', field, args)}${selection ? ` { ${selection} }` : ''}`,
      transform: (value) =>
        normalizeGraphQLValue({
          decodeNodeId,
          selection: tree,
          shape: selection ? 'record' : 'scalar',
          type: mutation.type ?? mutation.entity,
          types,
          value,
        }),
      tree,
      variables,
    }) as Promise<Mutations[K]['output']>;
  };

  const transport: Transport<Mutations> = {
    durableMutations,
    fetchById(type, ids, select, args, context) {
      if (!ids.length) {
        return Promise.resolve([]);
      }
      const tree = buildSelectionTree(select);
      const input = new GraphQLInput(decodeNodeId, types, tree, type);
      const normalize = (value: unknown) =>
        isNormalizationRead(context) ? input.read(value) : input.materialize(value);
      const mapping = byId?.[type];
      if (mapping) {
        const operations = ids.map((id) => {
          const { argumentsForField, variables } = operationArguments();
          const fieldArgs = argumentsForField(schema?.queryType ?? 'Query', mapping.field, {
            [mapping.idArg ?? 'id']: encodeNodeId(type, id),
          });
          const selection = buildRecordSelection({
            args,
            argumentsForField,
            members,
            path: '',
            schema,
            tree,
            type,
            types,
          });
          return {
            kind: 'query' as const,
            selection: `${mapping.field}${fieldArgs} { ${selection} }`,
            signal: context?.signal,
            transform: normalize,
            tree,
            variables,
          };
        });
        const requests = operations.map(enqueue);
        return Promise.all(requests).then(
          (records) => records.filter((record) => record != null),
          (error) => recoverMappedRecords(error, requests),
        );
      }
      if (!nodes) {
        throw new Error(
          `fate(graphql): No refetch mapping for '${type}' and the nodes fallback is disabled.`,
        );
      }
      const { argumentsForField, variables } = operationArguments();
      const globalIds = ids.map((id) => encodeNodeId(type, id));
      const selection = buildRecordSelection({
        args,
        argumentsForField,
        members,
        path: '',
        schema,
        tree,
        type,
        types,
      });
      return enqueue({
        kind: 'query',
        selection: `nodes${argumentsForField(schema?.queryType ?? 'Query', 'nodes', { ids: globalIds })} { ... on ${assertIdentifier(
          type,
          'type',
        )} { ${selection} } }`,
        signal: context?.signal,
        transform: (value) => (Array.isArray(value) ? value : []).filter(Boolean).map(normalize),
        tree,
        variables,
      }) as Promise<Array<unknown>>;
    },
    fetchList(name, select, args, context) {
      const root = roots?.[name];
      if (!root) {
        throw new Error(`fate(graphql): Missing root list mapping for '${name}'.`);
      }

      const { argumentsForField, variables } = operationArguments();
      const field = assertIdentifier(root.field ?? name, 'field');
      const tree = buildSelectionTree(select);
      tree.connection = true;
      const selection = buildRecordSelection({
        args: context?.selectionArgs,
        argumentsForField,
        members,
        path: '',
        schema,
        tree,
        type: root.type,
        types,
      });
      const rootArgs = argumentsForField(schema?.queryType ?? 'Query', field, args);
      return enqueue({
        kind: 'query',
        selection: `${field}${rootArgs} { edges { cursor node { ${selection} } } pageInfo { endCursor hasNextPage hasPreviousPage startCursor } }`,
        signal: context?.signal,
        transform: (value) =>
          normalizeGraphQLValue({
            context,
            decodeNodeId,
            selection: tree,
            shape: 'connection',
            type: root.type,
            types,
            value,
          }),
        tree,
        variables,
      }) as Promise<{
        items: Array<{ cursor: string | undefined; node: unknown }>;
        pagination: Pagination;
      } | null>;
    },
    fetchQuery(name, select, args, context) {
      const refetch = context?.refetch;
      if (refetch) {
        const recipe = types.get(refetch)?.refetch;
        if (!recipe || recipe.root !== name) {
          throw new Error(`fate(graphql): Missing refetch recipe for '${refetch}'.`);
        }
        args = encodeRefetchArgs(recipe, args ?? {}, (id) => encodeNodeId(refetch, id));
      }
      const root = roots?.[name];
      if (!root) {
        throw new Error(`fate(graphql): Missing root query mapping for '${name}'.`);
      }

      const { argumentsForField, variables } = operationArguments();
      const field = assertIdentifier(root.field ?? name, 'field');
      const tree = buildSelectionTree(select);
      const selection =
        root.type === '__value__' ||
        ['Boolean', 'Int', 'Float', 'String', 'ID'].includes(root.type) ||
        schema?.scalars?.includes(root.type)
          ? ''
          : buildRecordSelection({
              args: context?.selectionArgs,
              argumentsForField,
              embedded: root.embedded,
              members,
              path: '',
              schema,
              tree,
              type: root.type,
              types,
            });
      const rootArgs = argumentsForField(schema?.queryType ?? 'Query', field, args);
      return enqueue({
        kind: 'query',
        selection: `${field}${rootArgs}${selection ? ` { ${selection} }` : ''}`,
        signal: context?.signal,
        transform: (value) =>
          normalizeGraphQLValue({
            context,
            decodeNodeId,
            selection: tree,
            shape: selection ? 'record' : 'scalar',
            type: root.type,
            types,
            value,
          }),
        tree,
        variables,
      });
    },
    mutate: (name, input, select, args) => mutate(name, input, select, args),
    mutateDurably:
      mutateDurably ??
      (durableMutations?.length
        ? (name, input, select, identity, selectionArgs) =>
            mutate(name, input, select, selectionArgs, identity)
        : undefined),
    supportsAliases: true,
    supportsFieldErrors: true,
  };

  if (live !== false) {
    const liveOptions = typeof live === 'object' ? live : {};
    const errorSelection = liveOptions.fieldErrors ? ' fieldErrors' : '';
    const liveUrl = liveOptions.url ?? `${endpoint.replace(/\/$/, '')}/stream`;
    let readers = 0;
    const disposeClient = () => {
      const previous = graphQLLiveClient;
      graphQLLiveClient = undefined;
      previous?.dispose();
    };
    let nextRecovery = 0;
    const pending = new Map<number, { recover(): void }>();
    const getLiveClient = async () => {
      if (graphQLLiveClient) {
        return graphQLLiveClient;
      }

      const graphQLSSE = await (graphQLSSEModule ??= importGraphQLSSE());
      const { createClient } = graphQLSSE;
      if (graphQLLiveClient) {
        return graphQLLiveClient;
      }
      const client: GraphQLSSEClient = createClient({
        credentials: liveOptions.withCredentials === false ? 'same-origin' : 'include',
        fetchFn: async (url, init) => {
          // A disposed client can still try to unregister its operations. The
          // stream is already closed, so never send controls for that client.
          if (graphQLLiveClient !== client) {
            throw new DOMException('Live stream closed.', 'AbortError');
          }
          const response = await fetchImpl(url, init);
          // graphql-sse reports connected before it registers any operations.
          // Each POST can finish independently. Only inspect acknowledgements
          // while re-registering, never ordinary reads or incoming events.
          if (pending.size && response.status === 202 && typeof init?.body === 'string') {
            const id = JSON.parse(init.body).extensions?.fateRecovery;
            const queue = pending.get(id);
            if (queue) {
              pending.delete(id);
              queue.recover();
            }
          }
          return response;
        },
        headers: async () => headersToRecord(await requestHeaders({}, headers)),
        lazy: true,
        retryAttempts: 0,
        singleConnection: true,
        url: String(liveUrl),
      });
      return (graphQLLiveClient = client);
    };
    // graphql-sse retries operations independently, even in single connection
    // mode. Restart interrupted subscriptions together on one shared stream.
    const retries = liveRetryGroup();
    const subscribeLive = <Data extends LiveEntityPayload | LiveConnectionPayload>(
      query: string,
      field: string,
      handlers: LiveHandlers,
      deliver: (event: Data) => void,
      selectionArgs?: SelectionArgs,
    ) => {
      readers++;
      let disposed = false;
      let unsubscribe: (() => void) | undefined;
      const report = (error: unknown) => handlers.onError?.(error);
      let queue: ReturnType<typeof createLiveEventQueue<Data>> | undefined;
      let recoveryId = 0;
      const reset = () => {
        if (recoveryId) {
          pending.delete(recoveryId);
          recoveryId = 0;
        }
        queue?.reset();
      };
      const dispose = () => {
        if (disposed) {
          return;
        }
        disposed = true;
        reset();
        retries.cancel(restart);
        unsubscribe?.();
        // graphql-sse cannot finish unsubscribing until its pending GET settles.
        if (--readers === 0) {
          disposeClient();
        }
      };
      const finish = () => {
        dispose();
        handlers.onClose?.();
      };
      const retry = () => {
        if (disposed) {
          return;
        }
        reset();
        retries.schedule(restart);
      };
      const restart = () => start(true);
      const start = (recover = false) =>
        void getLiveClient()
          .then((client) => {
            if (disposed) {
              return;
            }
            if (recover && handlers.onRecover) {
              queue ??= createLiveEventQueue(deliver, handlers.onRecover, report, retries);
              recoveryId = ++nextRecovery;
              pending.set(recoveryId, queue);
            }
            unsubscribe = client.subscribe<Data>(
              {
                ...(recoveryId && { extensions: { fateRecovery: recoveryId } }),
                query,
                variables: { selectionArgs: selectionArgs ?? null },
              },
              {
                complete: retry,
                error(error) {
                  if (disposed) {
                    return;
                  }
                  // On POST failure graphql-sse forgets the stream without closing it.
                  // Dispose it so siblings join the same reconnect.
                  if (graphQLLiveClient === client) {
                    disposeClient();
                  } else if (!isRecord(error) || !error.response) {
                    retry();
                    return;
                  }
                  report(error);
                  if (
                    isRecord(error) &&
                    isRecord(error.response) &&
                    typeof error.response.status === 'number' &&
                    error.response.status !== 404 &&
                    !isTransientStatus(error.response.status)
                  ) {
                    finish();
                  } else {
                    retry();
                  }
                },
                next(result) {
                  if (disposed) {
                    return;
                  }
                  const event = result.data?.[field];
                  if (result.errors?.length) {
                    report(new GraphQLRequestError(result.errors));
                    if (
                      event == null &&
                      result.errors.some(({ extensions }) =>
                        terminalLiveErrors.has(extensions?.code ?? ''),
                      )
                    ) {
                      finish();
                    }
                  } else if (isRecord(event)) {
                    if (queue?.defer(event, 'delete' in event && !!event.delete, handlers)) {
                      return;
                    }
                    try {
                      deliver(event);
                    } catch (error) {
                      report(error);
                    }
                  }
                },
              },
            );
            if (disposed) {
              unsubscribe();
            }
          })
          .catch((error) => {
            if (!disposed) {
              report(error);
              finish();
            }
          });
      start();
      return dispose;
    };

    transport.subscribeById = (type, id, select, args, handlers) => {
      const field = assertIdentifier(liveOptions.entityField ?? 'fateLiveNode', 'subscription');
      const query = `subscription FateLiveNode($selectionArgs: JSON) { ${field}(type: ${graphQLLiteral(
        type,
      )}, id: ${graphQLLiteral(encodeNodeId(type, id))}, select: ${graphQLLiteral([
        ...select,
      ])}, args: $selectionArgs) { data delete id select${errorSelection} } }`;
      return subscribeLive<LiveEntityPayload>(
        query,
        field,
        handlers,
        (eventPayload) => {
          if (eventPayload.delete) {
            handlers.onDelete?.(eventPayload.id == null ? id : decodeNodeId(type, eventPayload.id));
            return;
          }

          handlers.onData(
            normalizeGraphQLValue({
              decodeNodeId,
              type,
              types,
              value: eventPayload.data,
            }),
            eventPayload.select,
            ...(eventPayload.fieldErrors ? [eventPayload.fieldErrors] : []),
          );
        },
        args,
      );
    };

    transport.subscribeConnection = (procedure, type, args, select, selectionArgs, handlers) => {
      // The connection query owns membership and applies the subscriber's scope.
      const refreshMembership = isPolymorphic(type);
      const field = assertIdentifier(
        liveOptions.connectionField ?? 'fateLiveConnection',
        'subscription',
      );
      const query = `subscription FateLiveConnection($selectionArgs: JSON) { ${field}(procedure: ${graphQLLiteral(
        procedure,
      )}, type: ${graphQLLiteral(type)}, args: ${graphQLLiteral(
        args ?? null,
      )}, select: ${graphQLLiteral(refreshMembership ? [] : [...select])}, selectionArgs: $selectionArgs) { cursor id node nodeType targetCursor type${errorSelection} } }`;
      return subscribeLive<LiveConnectionPayload>(
        query,
        field,
        handlers,
        (eventPayload) => {
          if (refreshMembership || eventPayload.type === 'invalidate') {
            handlers.onEvent({ type: 'invalidate' });
            return;
          }

          if (eventPayload.type === 'deleteEdge') {
            if (eventPayload.id != null) {
              handlers.onEvent({
                id: decodeNodeId(eventPayload.nodeType ?? type, eventPayload.id),
                nodeType: eventPayload.nodeType ?? type,
                type: 'deleteEdge',
              });
            }
            return;
          }

          handlers.onEvent({
            edge: {
              cursor: eventPayload.cursor,
              node: normalizeGraphQLValue({
                decodeNodeId,
                type: eventPayload.nodeType ?? type,
                types,
                value: eventPayload.node,
              }),
            },
            nodeType: eventPayload.nodeType ?? type,
            ...(eventPayload.fieldErrors && { fieldErrors: eventPayload.fieldErrors }),
            targetCursor: eventPayload.targetCursor,
            type: eventPayload.type,
          });
        },
        refreshMembership ? undefined : selectionArgs,
      );
    };
  }

  // The live endpoint uses fate's selection protocol, so lower aliases there as
  // for other native transports. Ordinary GraphQL operations keep native aliases.
  const liveTransport = withAliasSupport({ ...transport, supportsAliases: false });
  const subscribeConnection = transport.subscribeConnection;
  return registerNormalizationTransport(
    {
      ...transport,
      subscribeById: liveTransport.subscribeById,
      subscribeConnection:
        subscribeConnection &&
        ((procedure, type, args, select, selectionArgs, handlers) =>
          (isPolymorphic(type) ? subscribeConnection : liveTransport.subscribeConnection!)(
            procedure,
            type,
            args,
            select,
            selectionArgs,
            handlers,
          )),
    },
    schema && {
      aliases: schema.fieldAliases,
      members,
      mutationType: (key) => mutations?.[key as Extract<keyof Mutations, string>]?.type,
      types,
    },
  );
}

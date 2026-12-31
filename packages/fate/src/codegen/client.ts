import { createHash } from 'node:crypto';
import type { GraphQLSchema } from 'graphql';
import type { DataView } from '../data-view.ts';
import {
  graphQLConnectionNode,
  graphQLOutputRelations,
  isGraphQLEntity,
  validateGraphQLRefetchMappings,
  validateGraphQLQueryRefetch,
  type GraphQLByIdConfig,
} from '../graphqlSchema.ts';
import type { RefetchConfig } from '../refetch.ts';
import { graphTarget, isGraphTarget, serverViews } from '../server/graph.ts';
import { sortObjectKeys } from '../sortObjectKeys.ts';
import type { AnyRecord, RelationDescriptor } from '../types.ts';
import {
  compactGraphQLArgumentSchema,
  createGraphQLArgumentSchema,
  createMappedGraphQLSchemaSource,
  embeddedOutputType,
  type GraphQLScalarTypes,
  graphQLTypeScriptType,
} from './graphql.ts';
import { createSchema, isDataView, lowerTypeName } from './schema.ts';

type ModuleExports = Record<string, any>;
type ClientModule = '@nkzw/fate' | 'react-fate' | 'vue-fate';

const sharedClientOptions = (
  clientModule: ClientModule,
) => `  onFieldError?: ((error: import('${clientModule}').FieldError) => void) | undefined;
  onLiveError?: ((error: unknown) => void) | undefined;
  persistence?: import('${clientModule}').Persistence | undefined;
  requestMode?: import('${clientModule}').RequestMode | undefined;`;

const clientFactory = (schema?: string) =>
  schema ? 'const createBaseClient' : 'export const createFateClient';

const voidClientState = `
createFateClient.withoutClientSchema = createBaseClient;

declare module '@nkzw/fate/codegen' {
  interface VoidClientState {
    schema: typeof clientSchema;
    mutations: typeof clientMutations;
  }
}
`;

const clientModuleAugmentation = (
  clientModule: ClientModule,
  types: ReadonlyArray<{ type: string }>,
  clientSchema: string | undefined,
  voidTransport = false,
) => `${
  clientSchema
    ? `
import { fateOptions } from ${JSON.stringify(clientSchema)};

const defaults = { clientMutations: undefined };
const { clientSchema, clientMutations } = { ...defaults, ...fateOptions };
export const createFateClient = (...args: Parameters<typeof createBaseClient>) =>
  createBaseClient(...args).registerClientSchema(clientSchema, clientMutations);
${voidTransport ? voidClientState : ''}`
    : ''
}
import type {} from '${clientModule}/client';

type GeneratedCreateFateClient = typeof createFateClient;

declare module '${clientModule}/client' {
  interface ClientMutations extends GeneratedClientMutations {}
  interface ClientRoots extends GeneratedClientRoots {}
  interface ClientTypes extends Record<${
    types
      .map(({ type }) => JSON.stringify(type))
      .sort()
      .join(' | ') || 'never'
  }, true> {}

  export function createFateClient(
    ...args: Parameters<GeneratedCreateFateClient>
  ): ReturnType<GeneratedCreateFateClient>;
}
`;

const formatRelation = (value: {
  array?: boolean;
  embedded?: string;
  listOf?: string;
  possibleTypes?: ReadonlyArray<string>;
  type?: string;
}) =>
  'listOf' in value
    ? `{ listOf: '${value.listOf}'${value.array ? ', array: true' : ''}${value.possibleTypes ? `, possibleTypes: ${JSON.stringify(value.possibleTypes)}` : ''} }`
    : 'embedded' in value
      ? `{ embedded: '${value.embedded}' }`
      : `{ type: '${value.type}'${value.possibleTypes ? `, possibleTypes: ${JSON.stringify(value.possibleTypes)}` : ''} }`;

const formatTypes = (
  types: ReadonlyArray<{
    fields?: Record<string, any>;
    possibleTypes?: ReadonlyArray<string>;
    refetch?: RefetchConfig;
    type: string;
  }>,
) => {
  if (!types.length) {
    return '[]';
  }

  const lines = ['['];
  for (const typeConfig of types) {
    lines.push('  {');
    if (typeConfig.fields) {
      lines.push('    fields: {');
      for (const [field, relation] of Object.entries(typeConfig.fields)) {
        lines.push(`      ${field}: ${formatRelation(relation)},`);
      }
      lines.push('    },');
    }
    if (typeConfig.possibleTypes) {
      lines.push(`    possibleTypes: ${JSON.stringify(typeConfig.possibleTypes)},`);
    }
    if (typeConfig.refetch) {
      lines.push(`    refetch: ${JSON.stringify(typeConfig.refetch)},`);
    }
    lines.push(`    type: '${typeConfig.type}',`, '  },');
  }
  lines.push(']');
  return lines.join('\n');
};

const indentBlock = (value: string, spaces: number) =>
  value
    .split('\n')
    .map((line) => (line.length ? `${' '.repeat(spaces)}${line}` : line))
    .join('\n');

const formatMixedLists = ({ roots, types }: ReturnType<typeof createSchema>) => {
  const mixedTypes = new Set(types.filter((type) => type.possibleTypes).map(({ type }) => type));
  const lists = Object.entries(roots).flatMap(([name, root]) =>
    root.kind === 'list' && mixedTypes.has(root.type) ? [name] : [],
  );
  for (const { fields, type } of types) {
    for (const [name, field] of Object.entries(fields ?? {})) {
      if ('listOf' in field && field.possibleTypes) {
        lists.push(`${type}.${name}`);
      }
    }
  }
  return lists.length ? `    mixedLists: ${JSON.stringify(lists)},\n` : '';
};

const compareStrings = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

// Snapshots travel with a matching client build. The journal can be shared
// with older tabs, so it must keep the exact scope generated by 3.8.
function generateScopes(
  moduleName: string,
  roots: Record<string, unknown>,
  types: ReadonlyArray<{ type: string }>,
  argumentSchema?: ReturnType<typeof createGraphQLArgumentSchema>,
) {
  const sortedTypes = [...types].sort((left, right) => compareStrings(left.type, right.type));
  const metadata = JSON.stringify(
    sortObjectKeys({
      moduleName,
      roots: argumentSchema ? { argumentSchema, roots } : roots,
      types: sortedTypes,
    }),
  );
  const digest = createHash('sha256').update(metadata).digest('hex');
  const hydration = `const hydrationScope = "sha256:${digest}" as const;`;
  if (!argumentSchema) {
    return `${hydration}
const persistenceScope = () => ${JSON.stringify(metadata)};`;
  }

  // Reuse the sorted schema in the transport. Restore zero-argument fields
  // only when a client enables persistence, once per generated module.
  return `${hydration}
let savedScope: string | undefined;
function persistenceScope() {
  if (savedScope) {
    return savedScope;
  }
  const { fields, outputs } = graphQL.schema as {
    fields: Record<string, Record<string, unknown>>;
    outputs: Record<string, Record<string, unknown>>;
  };
  const argumentSchema = {
    ...graphQL.schema,
    fields: Object.fromEntries(Object.entries(outputs).map(([type, output]) => [
      type,
      { ...Object.fromEntries(Object.keys(output).map(key => [key, {}])), ...fields[type] },
    ])),
  };
  savedScope = JSON.stringify({
    moduleName: ${JSON.stringify(moduleName)},
    roots: { argumentSchema, roots: ${JSON.stringify(sortObjectKeys(roots))} },
    types: ${JSON.stringify(sortObjectKeys(sortedTypes))},
  });
  return savedScope;
}`;
}

/** Configures the runtime imports, transport and schema used to generate client code. */
export type ClientSourceOptions = {
  /** Package providing the client runtime. Defaults to `@nkzw/fate`. */
  clientModule?: ClientModule;
  /** Import specifier for the module exporting fateOptions. */
  clientSchema?: string | undefined;
  /** The imported server or GraphQL mapping module. */
  moduleExports: ModuleExports;
  /** Import specifier for that module, resolved from the generated file. */
  moduleName: string;
  /** Override the runtime import used by the Void transport during SSR. */
  runtimeModuleName?: string;
  /** Defaults to `trpc`. */
  transport?: 'graphql' | 'native' | 'trpc' | 'void';
};

/** Generates TypeScript source for a client from the server module's exports. */
export const createClientSource = ({
  clientModule = '@nkzw/fate',
  clientSchema,
  moduleExports,
  moduleName,
  runtimeModuleName = moduleName,
  transport = 'trpc',
}: ClientSourceOptions) => {
  if (transport === 'graphql') {
    return createGraphQLClientSource({
      clientModule,
      clientSchema,
      moduleExports,
      moduleName,
    });
  }

  if (transport === 'native' || transport === 'void') {
    return createNativeClientSource({
      clientModule,
      clientSchema,
      moduleExports,
      moduleName,
      runtimeModuleName,
      voidTransport: transport === 'void',
    });
  }

  const { appRouter, Root } = moduleExports;
  const { roots, types } = createSchema(
    Object.values(moduleExports).filter(isDataView),
    Root ?? {},
  );
  const routerRecord = appRouter._def?.record ?? {};
  const mixedLists = formatMixedLists({ roots, types });

  const mutationEntries: Array<{
    entityType: string;
    name: string;
    procedure: string;
    router: string;
  }> = [];
  const byIdRouters = new Map<string, string>();
  const listEntries: Array<{
    list: string;
    procedure: string;
    router: string;
    type: string;
  }> = [];
  const queryEntries: Array<{ name: string; procedure: string; router: string; type: string }> = [];

  const rootsByRouter = new Map<string, Array<[string, (typeof roots)[string]]>>();
  for (const entry of Object.entries(roots)) {
    const list = rootsByRouter.get(entry[1].router) ?? [];
    list.push(entry as [string, (typeof roots)[string]]);
    rootsByRouter.set(entry[1].router, list);
  }

  // A router can serve queries for unrelated types. Its byId and mutations
  // belong to the matching view, even when that view is only nested.
  const typesByRouter = new Map<string, string | null>();
  for (const { type } of types) {
    const router = lowerTypeName(type);
    typesByRouter.set(router, typesByRouter.has(router) ? null : type);
  }
  for (const [router, procedures] of Object.entries(routerRecord)) {
    const routerRoots = rootsByRouter.get(router) ?? [];
    const matchingType = typesByRouter.get(router);
    const entityType = matchingType ?? routerRoots[0]?.[1].type;
    if (!entityType) {
      if (matchingType === null) {
        throw new Error(
          `fate: Multiple types match tRPC router '${router}'. Specify its type in Root.`,
        );
      }
      continue;
    }
    const ambiguous = !matchingType && routerRoots.some(([, root]) => root.type !== entityType);

    for (const [procedureName, procedure] of Object.entries(procedures as Record<string, any>)) {
      const type = procedure?._def?.type;
      if (!type) {
        continue;
      }

      if (ambiguous && (type === 'mutation' || (procedureName === 'byId' && type === 'query'))) {
        throw new Error(
          `fate: Cannot infer the entity type for tRPC router '${router}'. Name it after its data view or use roots of a single type.`,
        );
      }
      if (type === 'mutation') {
        mutationEntries.push({
          entityType,
          name: `${router}.${procedureName}`,
          procedure: procedureName,
          router,
        });
        continue;
      }

      if (procedureName === 'byId' && type === 'query') {
        const previous = byIdRouters.get(entityType);
        // Keep explicit routing when a matching router also exists without roots.
        if (previous && rootsByRouter.has(previous)) {
          if (routerRoots.length) {
            throw new Error(`fate: Multiple tRPC routers expose byId for '${entityType}'.`);
          }
          continue;
        }
        byIdRouters.set(entityType, router);
        continue;
      }

      for (const [queryName, root] of routerRoots) {
        if (root.kind !== 'query') {
          continue;
        }

        if (procedureName === root.procedure && type === 'query') {
          queryEntries.push({
            name: queryName,
            procedure: root.procedure,
            router,
            type: root.type,
          });
        }
      }

      for (const [listName, root] of routerRoots) {
        if (root.kind !== 'list') {
          continue;
        }

        if (procedureName === root.procedure && type === 'query') {
          listEntries.push({
            list: listName,
            procedure: root.procedure,
            router,
            type: root.type,
          });
        }
      }
    }
  }

  mutationEntries.sort((a, b) => a.name.localeCompare(b.name));
  const byIdEntries = Array.from(byIdRouters, ([entityType, router]) => ({ entityType, router }));
  byIdEntries.sort((a, b) => a.entityType.localeCompare(b.entityType));
  queryEntries.sort((a, b) => a.name.localeCompare(b.name));
  listEntries.sort((a, b) => a.list.localeCompare(b.list));

  // Explicit queries and lists replace implicit roots, but the transport
  // still needs the by-ID resolver for nested reads.
  const rootEntries = new Map<string, string>();
  const addRoot = (name: string, router: string, procedure: string, type: string) =>
    rootEntries.set(
      name,
      `'${name}': clientRoot<RouterOutputs['${router}']['${procedure}'], '${type}'>('${type}'),`,
    );
  for (const { entityType, router } of byIdEntries) {
    addRoot(router, router, 'byId', entityType);
  }
  for (const { name, procedure, router, type } of queryEntries) {
    addRoot(name, router, procedure, type);
  }
  for (const { list, procedure, router, type } of listEntries) {
    addRoot(list, router, procedure, type);
  }

  const viewTypes = Array.from([
    'AppRouter',
    ...new Set(mutationEntries.map((entry) => entry.entityType)),
  ]).sort();

  const mutationResolverLines = mutationEntries.map(
    ({ name, procedure, router }) =>
      `'${name}': (client: TRPCClientType) => client.${router}.${procedure}.mutate,`,
  );

  const mutationConfigLines = mutationEntries.map(
    ({ entityType, name, procedure, router }) =>
      `'${name}': mutation<
  ${entityType},
  Omit<RouterInputs['${router}']['${procedure}'], 'select' | 'selectionArgs'>,
  RouterOutputs['${router}']['${procedure}']
>('${entityType}'),`,
  );

  const byIdLines = byIdEntries.map(
    ({ entityType, router }) =>
      `${entityType}: (client: TRPCClientType) => ({
  selectionArgs,
  ids,
  select,
}: { selectionArgs?: Record<string,Record<string,unknown>>; ids: Array<string | number>; select: Array<string> }) =>
  client.${router}.byId.query({
    selectionArgs,
    ids: ids.map(String),
    select,
  }),`,
  );
  const listLines = listEntries.map(
    ({ list, procedure, router }) =>
      `${list}: (client: TRPCClientType) => client.${router}.${procedure}.query,`,
  );
  const queryLines = queryEntries.map(
    ({ name, procedure, router }) =>
      `${name}: (client: TRPCClientType) => client.${router}.${procedure}.query,`,
  );

  const typeImports = `import type { ${viewTypes.join(', ')} } from '${moduleName}';`;

  const typesBlock = indentBlock(
    formatTypes(
      types as ReadonlyArray<{
        fields?: Record<string, any>;
        type: string;
      }>,
    ),
    6,
  );

  const mutationResolverBlock = indentBlock(mutationResolverLines.join('\n'), 4);
  const mutationConfigBlock = indentBlock(mutationConfigLines.join('\n'), 2);
  const byIdBlock = indentBlock(byIdLines.join('\n'), 8);
  const rootBlockContent = [...rootEntries]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, value]) => value)
    .join('\n');
  const rootsBlock = indentBlock(rootBlockContent, 2);
  const listsBlockContent = listLines.join('\n');
  const listsBlock = listLines.length
    ? `      lists: {\n${indentBlock(listsBlockContent, 8)}\n      },\n`
    : '';
  const queriesBlockContent = queryLines.join('\n');
  const queriesBlock = queryLines.length
    ? `      queries: {\n${indentBlock(queriesBlockContent, 8)}\n      },\n`
    : '';
  const trpcFateServer = moduleExports.fateServer?.manifest ? moduleExports.fateServer : null;
  const hasLive =
    trpcFateServer?.manifest.liveConnections === true ||
    Object.keys(trpcFateServer?.manifest.live ?? {}).length > 0;
  const liveOptions = hasLive
    ? `fetch?: typeof fetch | undefined;
headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>) | undefined;
liveRetryMs?: number | undefined;
liveUrl: string | URL;`
    : '';
  const liveImport = hasLive ? ', createHTTPTransport' : '';
  const liveTransportSetup = hasLive
    ? `
  const liveTransport = createHTTPTransport({
${mixedLists}    fetch: options.fetch,
    headers: options.headers,
    liveRetryMs: options.liveRetryMs,
    url: options.liveUrl,
  });
`
    : '';
  const liveTransportAssignment = hasLive
    ? `
  if (liveTransport.subscribeById) {
    transport.subscribeById = liveTransport.subscribeById;
  }
  if (liveTransport.subscribeConnection) {
    transport.subscribeConnection = liveTransport.subscribeConnection;
  }
`
    : '';

  return `// @generated by @nkzw/fate/codegen
${typeImports}
import { createTRPCProxyClient } from '@trpc/client';
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { clientRoot, createClient${liveImport}, createTRPCTransport, mutation } from '${clientModule}';

type TRPCClientType = ReturnType<typeof createTRPCProxyClient<AppRouter>>;
type RouterInputs = inferRouterInputs<AppRouter>;
type RouterOutputs = inferRouterOutputs<AppRouter>;

const mutations = {
${mutationConfigBlock}
} as const;

const roots = {
${rootsBlock}
} as const;

export type GeneratedClientMutations = typeof mutations;
export type GeneratedClientRoots = typeof roots;
${generateScopes(moduleName, roots, types)}

const trpcMutations = {
${mutationResolverBlock}
} as const;

${clientFactory(clientSchema)} = (options: {
  links: Parameters<typeof createTRPCProxyClient>[0]['links'];
${indentBlock(liveOptions.trim(), 2)}
  mutateDurably?: Parameters<typeof createTRPCTransport<AppRouter, typeof trpcMutations>>[0]['mutateDurably'];
${sharedClientOptions(clientModule)}
}) => {
  const trpcClient = createTRPCProxyClient<AppRouter>(options);
${liveTransportSetup}

  const transport = createTRPCTransport<AppRouter, typeof trpcMutations>({
${mixedLists}    byId: {
${byIdBlock}
    },
    client: trpcClient,
${queriesBlock}${listsBlock}    mutations: trpcMutations,
    mutateDurably: options.mutateDurably,
  });
${liveTransportAssignment}

  return createClient<[GeneratedClientRoots, GeneratedClientMutations], typeof hydrationScope>({
    hydrationScope,
    mutations,
    onFieldError: options.onFieldError,
    onLiveError: options.onLiveError,
    persistence: options.persistence,
    persistenceScope: options.persistence ? persistenceScope() : undefined,
    requestMode: options.requestMode,
    roots,
    transport,
    types: ${typesBlock.trimStart()},
  });
};

${clientModuleAugmentation(clientModule, types, clientSchema)}
`;
};

const graphQLConfigExportName = 'fateGraphQL';

const formatGraphQLObject = (value: unknown, depth = 0): string => {
  const indent = '  '.repeat(depth);
  const nextIndent = '  '.repeat(depth + 1);

  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((entry) => formatGraphQLObject(entry, depth)).join(', ')}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>).filter(
    ([, entry]) => entry !== undefined,
  );
  if (entries.length === 0) {
    return '{}';
  }

  return `{\n${entries
    .map(
      ([key, entry]) =>
        `${nextIndent}${JSON.stringify(key)}: ${formatGraphQLObject(entry, depth + 1)},`,
    )
    .join('\n')}\n${indent}}`;
};

type GraphQLTypeMapping = {
  fields?: Record<string, RelationDescriptor | { embedded: true; field: string }>;
  type: string;
};

const graphQLMappings = (
  source?: string | GraphQLSchema,
  mappings: ReadonlyArray<GraphQLTypeMapping> = [],
) => {
  const schema = source ? createGraphQLArgumentSchema(source) : undefined;
  let fieldAliases: Record<string, Record<string, string>> | undefined;
  const explicitTypes = mappings.map((entry) => {
    const { fields, type } = entry;
    const relations: Record<string, RelationDescriptor> = {};
    for (const [alias, mapping] of Object.entries(fields ?? {})) {
      if (mapping === 'scalar' || !('embedded' in mapping) || mapping.embedded !== true) {
        relations[alias] = mapping;
        continue;
      }
      if (!schema) {
        throw new Error(`fate(graphql): Embedded alias '${type}.${alias}' requires a schema.`);
      }
      const { field } = mapping;
      const owner = schema.outputs?.[type];
      const output =
        typeof field === 'string' && owner && Object.hasOwn(owner, field)
          ? owner[field].replace(/!$/, '')
          : undefined;
      const connection = output && schema.outputs?.[output];
      if (
        !output ||
        !connection ||
        !connection.pageInfo ||
        !connection.edges?.startsWith('[') ||
        !schema.outputs?.[connection.edges.replaceAll(/[![\]]/g, '')]?.node ||
        schema.possibleTypes?.[type]
      ) {
        throw new Error(
          `fate(graphql): Expected a connection on a concrete type for '${type}.${field}'.`,
        );
      }
      if (
        !/^[_A-Za-z][_0-9A-Za-z]*$/.test(alias) ||
        alias.startsWith('__') ||
        ['args', 'live', 'pagination', 'items', 'id'].includes(alias) ||
        owner?.[alias]
      ) {
        throw new Error(
          `fate(graphql): Invalid or conflicting connection alias '${type}.${alias}'.`,
        );
      }
      fieldAliases ??= Object.create(null) as Record<string, Record<string, string>>;
      (fieldAliases[type] ??= {})[alias] = field;
      relations[alias] = { embedded: output };
    }
    return { ...entry, fields: relations };
  });
  const argumentSchema = schema && fieldAliases ? { ...schema, fieldAliases } : schema;
  const explicitByType = new Map(explicitTypes.map((entry) => [entry.type, entry]));
  if (fieldAliases && explicitByType.size !== explicitTypes.length) {
    throw new Error(
      'fate(graphql): Duplicate type mapping. Group fields for each type in one entry.',
    );
  }
  const embeddedType = (type: string, field: string) => {
    const relation = explicitByType.get(type)?.fields[field];
    return relation && relation !== 'scalar' && 'embedded' in relation
      ? relation.embedded
      : undefined;
  };
  return { argumentSchema, embeddedType, explicitByType, explicitTypes };
};

const createGraphQLClientSource = ({
  clientModule,
  clientSchema,
  moduleExports,
  moduleName,
}: {
  clientModule: ClientModule;
  clientSchema: string | undefined;
  moduleExports: ModuleExports;
  moduleName: string;
}) => {
  const { Root } = moduleExports;
  const { roots, types } = createSchema(
    Object.values(moduleExports).filter(isDataView),
    Root ?? {},
  );
  const graphQLConfig = (moduleExports[graphQLConfigExportName] ?? {}) as {
    byId?: Readonly<Record<string, GraphQLByIdConfig>>;
    mutations?: Record<
      string,
      { entity: string; field: string; inputArg?: false | string; type?: string }
    >;
    nodes?: boolean;
    refetch?: Readonly<Record<string, RefetchConfig>>;
    roots?: Record<string, { embedded?: boolean; field?: string; type?: string }>;
    scalars?: GraphQLScalarTypes;
    schema?: string | GraphQLSchema;
    types?: ReadonlyArray<GraphQLTypeMapping>;
  };
  const { argumentSchema, embeddedType, explicitByType, explicitTypes } = graphQLMappings(
    graphQLConfig.schema,
    graphQLConfig.types,
  );
  validateGraphQLRefetchMappings(graphQLConfig.byId, argumentSchema);
  for (const [name, root] of Object.entries(graphQLConfig.roots ?? {})) {
    if (roots[name] || root.embedded) {
      continue;
    }
    const output = argumentSchema?.outputs?.[argumentSchema.queryType]?.[
      root.field ?? name
    ]?.replace(/!$/, '');
    const node = output && graphQLConnectionNode(argumentSchema, output);
    const type = root.type ?? node ?? output;
    if (!type || !isGraphQLEntity(argumentSchema, type)) {
      throw new Error(
        `fate(graphql): Root '${name}' needs an entity query or an explicit embedded mapping.`,
      );
    }
    roots[name] = {
      kind: node ? 'list' : 'query',
      procedure: name,
      router: lowerTypeName(type),
      type,
    };
    if (!types.some((entry) => entry.type === type)) {
      types.push({ type });
    }
  }

  if (argumentSchema) {
    const assertOutput = (parent: string, field: string, expected?: string, list = false) => {
      const output = argumentSchema.outputs?.[parent]?.[field];
      if (!output) {
        throw new Error(
          `fate(graphql): Unknown ${parent === argumentSchema.queryType ? 'query' : 'mutation'} field '${parent}.${field}'.`,
        );
      }
      if (!expected || expected === '__value__') {
        return;
      }
      const name = output.replaceAll(/[![\]]/g, '');
      const actual = list ? (graphQLConnectionNode(argumentSchema, name) ?? name) : name;
      if (actual !== expected) {
        throw new Error(
          `fate(graphql): Output '${parent}.${field}' returns '${output}', not '${expected}'.`,
        );
      }
    };
    for (const name of Object.keys({ ...roots, ...graphQLConfig.roots })) {
      assertOutput(
        argumentSchema.queryType,
        graphQLConfig.roots?.[name]?.field ?? name,
        graphQLConfig.roots?.[name]?.type ?? roots[name]?.type,
        roots[name]?.kind === 'list',
      );
    }
    for (const { entity, field, type } of Object.values(graphQLConfig.mutations ?? {})) {
      assertOutput(argumentSchema.mutationType ?? 'Mutation', field, type ?? entity);
    }
  }
  const inferredTypes = graphQLOutputRelations(argumentSchema);
  const inferredByType = new Map(inferredTypes.map((entry) => [entry.type, entry]));
  const transportTypes = [
    ...types.map((entry) => ({
      ...entry,
      fields: {
        ...entry.fields,
        ...inferredByType.get(entry.type)?.fields,
        ...explicitByType.get(entry.type)?.fields,
      },
      possibleTypes: inferredByType.get(entry.type)?.possibleTypes,
    })),
    ...explicitTypes
      .filter((entry) => !types.some((type) => type.type === entry.type))
      .map((entry) => ({
        ...entry,
        fields: { ...inferredByType.get(entry.type)?.fields, ...entry.fields },
        possibleTypes: inferredByType.get(entry.type)?.possibleTypes,
      })),
    ...inferredTypes.filter(
      (entry) =>
        isGraphQLEntity(argumentSchema, entry.type) &&
        !types.some((type) => type.type === entry.type) &&
        !explicitByType.has(entry.type),
    ),
  ];
  for (const [type, refetch] of Object.entries(graphQLConfig.refetch ?? {})) {
    const entry = transportTypes.find((entry) => entry.type === type);
    if (!entry) {
      throw new Error(`fate(graphql): Unknown refetch entity type '${type}'.`);
    }
    Object.assign(entry, { refetch });
    const root = roots[refetch.root];
    validateGraphQLQueryRefetch(
      type,
      refetch,
      root
        ? { [refetch.root]: { field: graphQLConfig.roots?.[refetch.root]?.field, type: root.type } }
        : undefined,
      argumentSchema,
    );
  }
  const mutationInputType = (name: string, field: string, inputArg?: false | string) => {
    if (!argumentSchema) {
      return `GraphQLMutationInput<typeof ${graphQLConfigExportName}.mutations['${name}']>`;
    }
    const args = argumentSchema.fields[argumentSchema.mutationType ?? 'Mutation']?.[field];
    if (!args) {
      throw new Error(`fate(graphql): Unknown mutation field '${field}'.`);
    }
    if (inputArg === false) {
      return `GraphQLFieldArguments[${JSON.stringify(argumentSchema.mutationType)}][${JSON.stringify(field)}]`;
    }
    const input = args[inputArg ?? 'input'];
    if (!input) {
      throw new Error(`fate(graphql): Unknown input argument '${field}.${inputArg ?? 'input'}'.`);
    }
    if (
      Object.entries(args).some(
        ([key, value]) =>
          key !== (inputArg ?? 'input') && value.type.endsWith('!') && !value.hasDefault,
      )
    ) {
      throw new Error(
        `fate(graphql): Mutation '${field}' has additional required arguments; use inputArg: false.`,
      );
    }
    return graphQLTypeScriptType(input.type, argumentSchema, graphQLConfig.scalars);
  };
  if (argumentSchema) {
    for (const [name] of Object.entries({ ...roots, ...graphQLConfig.roots })) {
      const field = graphQLConfig.roots?.[name]?.field ?? name;
      if (!argumentSchema.fields[argumentSchema.queryType]?.[field]) {
        throw new Error(`fate(graphql): Unknown query field '${field}'.`);
      }
    }
    for (const dataView of Object.values(moduleExports).filter(isDataView)) {
      for (const field of Object.keys(dataView.fields)) {
        if (!argumentSchema.fields[dataView.typeName]?.[field]) {
          throw new Error(`fate(graphql): Unknown field '${dataView.typeName}.${field}'.`);
        }
      }
    }
  }
  const embeddedRootType = (name: string, schema: NonNullable<typeof argumentSchema>) => {
    const field = graphQLConfig.roots?.[name]?.field ?? name;
    const output = schema.outputs?.[schema.queryType]?.[field];
    const fields = output && schema.outputs?.[output.replace(/!$/, '')];
    return fields && fields.edges && fields.pageInfo
      ? embeddedOutputType(output, 'GraphQLResponses')
      : `GraphQLResponses[${JSON.stringify(schema.queryType)}][${JSON.stringify(field)}]`;
  };
  const rootArgumentsType = (name: string) => {
    if (!argumentSchema) {
      return '';
    }
    const field = graphQLConfig.roots?.[name]?.field ?? name;
    if (!Object.keys(argumentSchema.fields[argumentSchema.queryType][field]).length) {
      return ', Record<never, never>';
    }
    return `, GraphQLFieldArguments[${JSON.stringify(argumentSchema.queryType)}][${JSON.stringify(field)}]`;
  };
  const byIdTypes = argumentSchema
    ? [
        ...types,
        ...transportTypes.filter(
          (entry) =>
            argumentSchema.outputs?.[entry.type]?.id &&
            !argumentSchema.possibleTypes?.[entry.type] &&
            !argumentSchema.unions?.[entry.type] &&
            !types.some((type) => type.type === entry.type),
        ),
      ]
    : types;
  const byIdEntries = byIdTypes.map((entry) => ({
    name: lowerTypeName(entry.type),
    type: entry.type,
  }));
  const nullableRoot = (name: string) => {
    if (!argumentSchema) {
      return false;
    }
    const field = graphQLConfig.roots?.[name]?.field ?? name;
    return !argumentSchema.outputs?.[argumentSchema.queryType]?.[field]?.endsWith('!');
  };
  const mutationEntries = Object.entries(graphQLConfig.mutations ?? {}).map(([name, config]) => ({
    entity: config.entity,
    field: config.field,
    inputArg: config.inputArg,
    name,
    type: config.type,
  }));
  const rootEntries = [
    ...byIdEntries
      .filter(({ name }) => !roots[name] && !graphQLConfig.roots?.[name])
      .map(({ name, type }) => ({
        name,
        type,
        value: `'${name}': clientRoot<Array<${type}>, '${type}'>('${type}'),`,
      })),
    ...Object.entries(roots)
      .filter(([name]) => !graphQLConfig.roots?.[name]?.embedded)
      .map(([name, root]) => ({
        name,
        type: root.type,
        value: `'${name}': clientRoot<${
          root.kind === 'list'
            ? `{
  items: Array<{ cursor?: string; node: ${root.type} }>;
  pagination: import('${clientModule}').Pagination;
}${nullableRoot(name) ? ' | null' : ''}`
            : `${root.type}${nullableRoot(name) || !argumentSchema ? ' | null' : ''}`
        }, '${root.type}'${rootArgumentsType(name)}>('${root.type}'),`,
      })),
    ...Object.entries(graphQLConfig.roots ?? {})
      .filter(([, root]) => root.embedded)
      .map(([name]) => ({
        name,
        type: '__value__',
        value: argumentSchema
          ? `'${name}': clientValueRoot<GraphQLSelectedResult<${embeddedRootType(name, argumentSchema)}>${rootArgumentsType(name)}>(),`
          : `'${name}': clientValueRoot<GraphQLRootOutput<typeof ${graphQLConfigExportName}.roots['${name}']>, GraphQLRootInput<typeof ${graphQLConfigExportName}.roots['${name}']>>(),`,
      })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  const importedTypes = Array.from(
    new Set([
      ...(!argumentSchema ? types.map((type) => type.type) : []),
      ...mutationEntries
        .filter((entry) => !argumentSchema && entry.entity !== '__value__')
        .map((entry) => entry.entity),
      ...(!argumentSchema &&
      (mutationEntries.length ||
        Object.values(graphQLConfig.roots ?? {}).some((root) => root.embedded) ||
        graphQLConfig.mutations)
        ? [graphQLConfigExportName]
        : []),
    ]),
  ).sort((a, b) => a.localeCompare(b));

  const mutationOutputType = (name: string, field: string, selected = true) =>
    argumentSchema
      ? `${selected ? 'GraphQLSelectedResult<' : ''}GraphQLResponses[${JSON.stringify(argumentSchema.mutationType)}][${JSON.stringify(field)}]${selected ? '>' : ''}`
      : `GraphQLMutationOutput<typeof ${graphQLConfigExportName}.mutations['${name}']>`;
  const entityAliases = argumentSchema
    ? [
        ...new Set([
          ...byIdTypes.map(({ type }) => type),
          ...Object.values(roots)
            .map(({ type }) => type)
            .filter((type) => type !== '__value__'),
          ...mutationEntries
            .filter(({ entity }) => entity !== '__value__')
            .map(({ entity }) => entity),
        ]),
      ]
        .map((type) => `type ${type} = GraphQLEntities[${JSON.stringify(type)}];`)
        .join('\n')
    : '';

  const mutationConfigLines = mutationEntries.map(({ entity, field, inputArg, name }) =>
    entity === '__value__'
      ? `'${name}': valueMutation<
  ${mutationInputType(name, field, inputArg)},
  ${mutationOutputType(name, field)}
>(),`
      : `'${name}': mutation<
  ${entity},
  ${mutationInputType(name, field, inputArg)},
  ${mutationOutputType(name, field)}
>('${entity}'),`,
  );

  const graphQLRoots = Object.fromEntries(
    Object.entries({
      ...roots,
      ...Object.fromEntries(
        Object.entries(graphQLConfig.roots ?? {}).filter(([, root]) => root.embedded),
      ),
    }).map(([name, root]) => [
      name,
      {
        connection: 'kind' in root && root.kind === 'list' ? 'relay' : undefined,
        embedded: graphQLConfig.roots?.[name]?.embedded,
        field: graphQLConfig.roots?.[name]?.field,
        type:
          graphQLConfig.roots?.[name]?.type ??
          root.type ??
          argumentSchema?.outputs?.[argumentSchema.queryType]?.[
            graphQLConfig.roots?.[name]?.field ?? name
          ]?.replace(/!$/, ''),
      },
    ]),
  );
  const graphQLMutations = Object.fromEntries(
    mutationEntries.map(({ entity, field, inputArg, name, type }) => [
      name,
      {
        entity,
        field,
        ...(inputArg !== undefined ? { inputArg } : null),
        ...(type !== undefined ? { type } : null),
      },
    ]),
  );
  const graphQLRuntimeConfig = {
    ...(graphQLConfig.byId ? { byId: graphQLConfig.byId } : null),
    mutations: graphQLMutations,
    ...(graphQLConfig.nodes !== undefined ? { nodes: graphQLConfig.nodes } : null),
    roots: graphQLRoots,
    ...(argumentSchema
      ? { schema: sortObjectKeys(compactGraphQLArgumentSchema(argumentSchema)) }
      : null),
  };

  const typesBlock = indentBlock(
    formatTypes(
      transportTypes as ReadonlyArray<{
        fields?: Record<string, any>;
        type: string;
      }>,
    ),
    6,
  );
  const rootBlock = indentBlock(rootEntries.map((entry) => entry.value).join('\n'), 2);
  const mutationConfigBlock = indentBlock(mutationConfigLines.join('\n'), 2);
  const mutationMapType = argumentSchema
    ? `{ ${mutationEntries.map(({ field, inputArg, name }) => `${JSON.stringify(name)}: { input: ${mutationInputType(name, field, inputArg)}; output: ${mutationOutputType(name, field, false)} };`).join(' ')} }`
    : graphQLConfig.mutations
      ? `GraphQLMutationMap<typeof ${graphQLConfigExportName}.mutations>`
      : 'Record<never, never>';
  const typeImportLine = importedTypes.length
    ? `import type { ${importedTypes.join(', ')} } from '${moduleName}';\n`
    : '';

  return `// @generated by @nkzw/fate/codegen
${typeImportLine}import { clientRoot, createClient, createGraphQLTransport${Object.values(graphQLConfig.roots ?? {}).some((root) => root.embedded) ? `, clientValueRoot${argumentSchema ? '' : ', type GraphQLRootInput, type GraphQLRootOutput'}` : ''}${mutationEntries.some((entry) => entry.entity !== '__value__') ? ', mutation' : ''}${mutationEntries.some((entry) => entry.entity === '__value__') ? ', valueMutation' : ''}${argumentSchema ? ', type GraphQLSelectedResult' : mutationEntries.length ? ', type GraphQLMutationOutput' : ''}${!argumentSchema && graphQLConfig.mutations ? ', type GraphQLMutationMap' : ''}${!argumentSchema && mutationEntries.length ? ', type GraphQLMutationInput' : ''} } from '${clientModule}';

${argumentSchema ? createMappedGraphQLSchemaSource(argumentSchema, graphQLConfig.scalars, clientModule, embeddedType) : ''}
${entityAliases}
type GraphQLTransportMutations = ${mutationMapType};

const graphQL = ${formatGraphQLObject(graphQLRuntimeConfig)} as const;

const mutations = {
${mutationConfigBlock}
} as const;

const roots = {
${rootBlock}
} as const;

export type GeneratedClientMutations = typeof mutations;
export type GeneratedClientRoots = typeof roots;
${generateScopes(moduleName, roots, types, argumentSchema)}

${clientFactory(clientSchema)} = (options: {
  decodeNodeId?: ((type: string, id: string | number) => string | number) | undefined;
  encodeNodeId?: ((type: string, id: string | number) => string | number) | undefined;
  durableMutations?: Parameters<typeof createGraphQLTransport<GraphQLTransportMutations>>[0]['durableMutations'];
  eventSource?: Parameters<typeof createGraphQLTransport>[0]['eventSource'];
  fetch?: typeof fetch | undefined;
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>) | undefined;
  live?: Parameters<typeof createGraphQLTransport>[0]['live'];
  mutateDurably?: Parameters<typeof createGraphQLTransport<GraphQLTransportMutations>>[0]['mutateDurably'];
${sharedClientOptions(clientModule)}
  streaming?: Parameters<typeof createGraphQLTransport>[0]['streaming'];
  url: string | URL;
}) =>
  createClient<[GeneratedClientRoots, GeneratedClientMutations], typeof hydrationScope>({
    hydrationScope,
    mutations,
    onFieldError: options.onFieldError,
    onLiveError: options.onLiveError,
    persistence: options.persistence,
    persistenceScope: options.persistence ? persistenceScope() : undefined,
    requestMode: options.requestMode,
    roots,
    transport: createGraphQLTransport<GraphQLTransportMutations>({
      ${graphQLConfig.byId ? 'byId: graphQL.byId,' : ''}
      decodeNodeId: options.decodeNodeId,
      encodeNodeId: options.encodeNodeId,
      durableMutations: options.durableMutations,
      eventSource: options.eventSource,
      fetch: options.fetch,
      headers: options.headers,
      live: options.live,
      mutations: graphQL.mutations,
      mutateDurably: options.mutateDurably,
      ${graphQLConfig.nodes !== undefined ? 'nodes: graphQL.nodes,' : ''}
      roots: graphQL.roots,
      ${argumentSchema ? 'schema: graphQL.schema,' : ''}
      streaming: options.streaming,
      types: ${typesBlock.trimStart()},
      url: options.url,
    }),
    types: ${typesBlock.trimStart()},
  });

${clientModuleAugmentation(clientModule, transportTypes, clientSchema)}
`;
};

const createNativeClientSource = ({
  clientModule,
  clientSchema,
  moduleExports,
  moduleName,
  runtimeModuleName,
  voidTransport,
}: {
  clientModule: ClientModule;
  clientSchema: string | undefined;
  moduleExports: ModuleExports;
  moduleName: string;
  runtimeModuleName: string;
  voidTransport: boolean;
}) => {
  const { Root } = moduleExports;
  const fateExportName = moduleExports.fate?.manifest
    ? 'fate'
    : moduleExports.fateServer?.manifest
      ? 'fateServer'
      : null;
  const fateServer = fateExportName ? moduleExports[fateExportName] : null;
  if (!fateServer?.manifest) {
    throw new Error(
      `Native fate client generation requires the server module to export a value named "fate" or "fateServer" created by createFateServer().`,
    );
  }

  const graphViews = new Map<string, DataView<AnyRecord>>();
  const lookup = fateServer[serverViews] as
    | ((type: string) => DataView<AnyRecord> | undefined)
    | undefined;
  if (lookup) {
    for (const name of Object.keys(fateServer.manifest.types)) {
      const view = lookup(name);
      if (view && isGraphTarget(view)) {
        graphViews.set(name, view);
      }
    }
  }
  const { roots, types } = createSchema(
    [...Object.values(moduleExports).filter(isDataView), ...graphViews.values()],
    Root ?? {},
  );
  for (const type of graphViews.keys()) {
    if (Object.hasOwn(roots, lowerTypeName(type))) {
      throw new Error(`fate: Graph lookup for '${type}' conflicts with a root.`);
    }
  }
  const manifest = fateServer.manifest as {
    live?: Record<string, true>;
    liveConnections?: true;
    mutations?: Record<string, { selected?: true; type: string }>;
    ownerInvalidations?: ReadonlyArray<string>;
    types?: Record<string, true>;
  };
  const owners = manifest.ownerInvalidations?.length
    ? `ownerInvalidations: ${JSON.stringify(manifest.ownerInvalidations)},\n`
    : '';
  const hasLive = manifest.liveConnections === true || Object.keys(manifest.live ?? {}).length > 0;
  const mixedLists = indentBlock(formatMixedLists({ roots, types }), 2);

  const byIdEntries = Object.keys(manifest.types ?? {})
    .map((type) => ({ name: lowerTypeName(type), type }))
    .filter(({ name }) => !Object.hasOwn(roots, name));
  const mutationEntries = Object.entries(manifest.mutations ?? {}).map(([name, config]) => ({
    name,
    selected: config.selected,
    type: config.type,
  }));
  const entityType = (type: string) =>
    graphViews.has(type) ? `FateAPI['graphTypes']['${type}']` : type;
  const rootEntries = [
    ...byIdEntries.map(({ name, type }) => ({
      name,
      value: `'${name}': clientRoot<Array<${entityType(type)}>, '${type}'>('${type}'),`,
    })),
    ...Object.entries(roots).map(([name, root]) => {
      const apiKey = name;
      const section = root.kind === 'list' ? 'lists' : 'queries';
      return {
        name,
        value: `'${name}': clientRoot<FateAPI['${section}']['${apiKey}']['output'], '${root.type}'>('${root.type}'),`,
      };
    }),
  ].sort((a, b) => a.name.localeCompare(b.name));

  const importedTypes = Array.from(
    new Set([
      fateExportName === 'fate' ? 'fate as fateServer' : 'fateServer',
      ...byIdEntries.filter(({ type }) => !graphViews.has(type)).map(({ type }) => type),
      ...mutationEntries.filter(({ type }) => !graphViews.has(type)).map((entry) => entry.type),
    ]),
  ).sort((a, b) => a.localeCompare(b));

  const mutationConfigLines = mutationEntries.map(
    ({ name, selected, type }) =>
      `'${name}': mutation<
  ${entityType(type)},
  FateAPI['mutations']['${name}']['input'],
  ${selected ? 'SelectedMutationResult<' : ''}FateAPI['mutations']['${name}']['output']${selected ? '>' : ''}
>('${type}'),`,
  );

  const typesBlock = indentBlock(
    formatTypes(
      types as ReadonlyArray<{
        fields?: Record<string, any>;
        type: string;
      }>,
    ),
    6,
  );

  const rootBlock = indentBlock(rootEntries.map((entry) => entry.value).join('\n'), 2);
  const mutationConfigBlock = indentBlock(mutationConfigLines.join('\n'), 2);
  const voidServerFetch = voidTransport
    ? `
import type { VoidClientOptions } from '@nkzw/fate/codegen';
import type { FateServer } from '@nkzw/fate/server';

const defaultVoidFateRpcPath = '/fate';
const defaultVoidFateLivePath = '/fate-live';

let serverFateFetchPromise: Promise<(request: Request) => Promise<Response>> | null = null;

const isFateServer = (value: unknown): value is FateServer<unknown> =>
  Boolean(value && typeof value === 'object' && 'manifest' in value);

const getServerFateFetch = async () => {
  serverFateFetchPromise ??= Promise.all([
    import('@nkzw/fate/server'),
    import('${runtimeModuleName}'),
  ]).then(([{ createFateFetchHandler }, serverModule]) => {
    const moduleRecord = serverModule as Record<string, unknown>;
    const server = isFateServer(moduleRecord.fate)
      ? moduleRecord.fate
      : isFateServer(moduleRecord.fateServer)
        ? moduleRecord.fateServer
        : null;

    if (!server) {
      throw new Error('void-fate: Expected the server module to export a fate server named "fate" or "fateServer".');
    }

    return createFateFetchHandler(server);
  });

  return serverFateFetchPromise;
};

const getDefaultOrigin = () =>
  typeof window === 'undefined' ? 'http://localhost' : window.location.origin;

const toEndpointUrl = (url: string | URL | undefined, path: string, origin: string | URL) =>
  url ?? new URL(path, origin);

const createVoidFetch = (options: VoidClientOptions<string>): typeof fetch => {
  if (options.fetch) {
    return options.fetch;
  }

  if (import.meta.env.SSR) {
    return async (input, init) => (await getServerFateFetch())(new Request(input, init));
  }

  return (input, init) =>
    fetch(input, options.userId ? { ...init, credentials: 'include' } : init);
};
`
    : '';
  const createClientOptions = voidTransport
    ? `options: VoidClientOptions<keyof GeneratedClientMutations> = {}`
    : `options: {
  batchAcrossTasks?: boolean | undefined;
  durableMutations?: ReadonlyArray<keyof GeneratedClientMutations> | undefined;
  fetch?: typeof fetch | undefined;
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>) | undefined;
  liveRetryMs?: number | undefined;
  liveUrl?: string | URL | undefined;
${sharedClientOptions(clientModule)}
  streaming?: boolean | undefined;
  url: string | URL;
}`;
  const voidLive = hasLive
    ? `(url, connection) => {
        const streamOptions = { ...connection, onStatus: options.onLiveStatus };
        return connectLiveStream(new URL(url, globalThis.location?.href), streamOptions);
      }`
    : 'false';
  // Native owners share the host's native relay. Each Void owner manages its
  // own browser stream. Data reads always use the host's normal RPC endpoint.
  const routes = new Map<string, string>();
  const listRoutes = new Map<string, string>();
  let voidOwner = false;
  for (const [type, view] of graphViews) {
    if (!isGraphTarget(view)) {
      continue;
    }
    const meta = view[graphTarget];
    if (meta.live === 'void' && manifest.live?.[type]) {
      routes.set(type, meta.name);
      voidOwner = true;
    } else if (voidTransport && hasLive) {
      routes.set(type, '');
    } else {
      continue;
    }
    for (const [name, field] of Object.entries(view.fields)) {
      if (isDataView(field) && field.kind === 'list') {
        listRoutes.set(type + '.' + name, routes.get(type)!);
      }
    }
  }
  const graphConnector =
    '(url, options) => connectLiveStream(new URL(url, globalThis.location?.href), options)';
  const graphEndpoint = voidOwner
    ? `
        let liveUrl: URL | undefined;
        if (graph) {
          liveUrl = new URL(${voidTransport ? 'url' : 'options.liveUrl ?? url'}, globalThis.location?.href);
          ${voidTransport ? '' : 'if (!options.liveUrl) '}liveUrl.pathname += liveUrl.pathname.endsWith('/') ? 'live' : '/live';
          liveUrl.searchParams.set('graph', graph);
        }`
    : '';
  const graphLive = routes.size
    ? `
  const relay = (local: ReturnType<typeof createHTTPTransport<FateAPI>>): typeof local => {
    const streams = new Map<string, typeof local>();
    const select = (graph: string | undefined) => {
      if (graph === undefined) return local;
      let transport = streams.get(graph);
      if (!transport) {
        const url = ${voidTransport ? 'toEndpointUrl(options.url, options.rpcPath ?? defaultVoidFateRpcPath, origin)' : 'options.url'};
${graphEndpoint}
        transport = createHTTPTransport<FateAPI>({
          fetch: ${voidTransport ? 'createVoidFetch(options)' : 'options.fetch'},
${voidOwner ? indentBlock(owners, 10) : ''}          headers: options.headers,
          ${
            voidOwner
              ? `live: graph ? ${graphConnector} : true,
          liveUrl,`
              : ''
          }
          ${voidOwner && voidTransport ? 'eventSource: graph ? options.eventSource : undefined, releaseHiddenAfter: options.releaseHiddenAfter,' : ''}
          liveRetryMs: options.liveRetryMs,
          url,
        });
        streams.set(graph,transport);
      }
      return transport;
    };
    return {
      ...local,
      closeLiveSubscriptions() {
        local.closeLiveSubscriptions?.();
        for (const stream of streams.values()) stream.closeLiveSubscriptions?.();
        streams.clear();
      },
      subscribeById: (type, ...args) => select(graphRoutes.get(type)).subscribeById!(type, ...args),
      subscribeConnection: (procedure, ...args) =>
        select(graphListRoutes.get(procedure)).subscribeConnection!(procedure, ...args),
    };
  };
`
    : '';
  const clientSetup = voidTransport
    ? ` => {
  const origin = options.origin ?? getDefaultOrigin();
${graphLive}
  return createClient<[GeneratedClientRoots, GeneratedClientMutations], typeof hydrationScope>({
    hydrationScope,
    mutations,
    onFieldError: options.onFieldError,
    onLiveError: options.onLiveError,
    persistence: options.persistence,
    persistenceScope: options.persistence ? persistenceScope() : undefined,
    requestMode: options.requestMode,
    roots,
    transport: ${graphLive ? 'relay(' : ''}createHTTPTransport<FateAPI>({
      batchAcrossTasks: options.batchAcrossTasks,
      durableMutations: options.durableMutations,
${mixedLists}${indentBlock(owners, 6)}      eventSource: options.eventSource,
      fetch: createVoidFetch(options),
      headers: options.headers,
      live: ${voidLive},
      liveRetryMs: options.liveRetryMs,
      liveUrl: toEndpointUrl(
        options.liveUrl,
        options.livePath ?? defaultVoidFateLivePath,
        origin,
      ),
      releaseHiddenAfter: options.releaseHiddenAfter,
      streaming: options.streaming,
      url: toEndpointUrl(options.url, options.rpcPath ?? defaultVoidFateRpcPath, origin),
    })${graphLive ? ')' : ''},
    types: ${typesBlock.trimStart()},
  });
}`
    : ` =>${graphLive ? ' {' + graphLive + '  return ' : '\n  '}createClient<[GeneratedClientRoots, GeneratedClientMutations], typeof hydrationScope>({
    hydrationScope,
    mutations,
    onFieldError: options.onFieldError,
    onLiveError: options.onLiveError,
    persistence: options.persistence,
    persistenceScope: options.persistence ? persistenceScope() : undefined,
    requestMode: options.requestMode,
    roots,
    transport: ${graphLive ? 'relay(' : ''}createHTTPTransport<FateAPI>({
      batchAcrossTasks: options.batchAcrossTasks,
      durableMutations: options.durableMutations,
${mixedLists}      fetch: options.fetch,
      headers: options.headers,
      live: ${String(hasLive)},
      liveRetryMs: options.liveRetryMs,
      liveUrl: options.liveUrl,
      streaming: options.streaming,
      url: options.url,
    })${graphLive ? ')' : ''},
    types: ${typesBlock.trimStart()},
  })${graphLive ? ';\n}' : ''}`;

  return `// @generated by @nkzw/fate/codegen
import type { ${importedTypes.join(', ')} } from '${moduleName}';
import { clientRoot, createClient, createHTTPTransport,${mutationEntries.length ? ' mutation,' : ''}${mutationEntries.some((m) => m.selected) ? ' type SelectedMutationResult,' : ''} type InferFateAPI } from '${clientModule}';
${(voidTransport && hasLive) || voidOwner ? "import { connectLiveStream } from 'void/live/client';\n" : ''}${voidServerFetch}

type FateAPI = InferFateAPI<typeof fateServer>;

const mutations = {
${mutationConfigBlock}
} as const;

const roots = {
${rootBlock}
} as const;

export type GeneratedClientMutations = typeof mutations;
export type GeneratedClientRoots = typeof roots;
${generateScopes(moduleName, roots, types)}

${
  graphLive
    ? `const graphRoutes = new Map<string, string>(${JSON.stringify([...routes])});
const graphListRoutes = new Map<string, string>(${JSON.stringify([...listRoutes])});

`
    : ''
}${clientFactory(clientSchema)} = (${createClientOptions})${clientSetup};

${clientModuleAugmentation(clientModule, types, clientSchema, voidTransport)}
`;
};

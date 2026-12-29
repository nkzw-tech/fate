import { isRecord } from './record.ts';
import { getRefetchFields, type RefetchConfig, type RefetchArgument } from './refetch.ts';
import type { RelationDescriptor } from './types.ts';

export type GraphQLArgument = Readonly<{ hasDefault?: boolean; type: string }>;
export type GraphQLArguments = Readonly<Record<string, GraphQLArgument>>;

export type GraphQLByIdConfig = Readonly<{ field: string; idArg?: string }>;

const noArguments: GraphQLArguments = Object.freeze({});

export const graphQLFieldArguments = (
  schema: GraphQLArgumentSchema,
  type: string,
  field: string,
): GraphQLArguments | undefined =>
  schema.fields[type]?.[field] ?? (schema.outputs?.[type]?.[field] ? noArguments : undefined);

export const validateGraphQLRefetchMappings = (
  byId: Readonly<Record<string, GraphQLByIdConfig>> | undefined,
  schema?: GraphQLArgumentSchema,
) => {
  for (const [type, { field, idArg = 'id' }] of Object.entries(byId ?? {})) {
    for (const name of [type, field, idArg]) {
      if (!/^[_A-Za-z][_0-9A-Za-z]*$/.test(name)) {
        throw new Error(`fate(graphql): Invalid refetch identifier '${name}'.`);
      }
    }
    if (!schema) {
      continue;
    }
    const path = `${schema.queryType}.${field}`;
    const args = graphQLFieldArguments(schema, schema.queryType, field);
    if (!args) {
      throw new Error(`fate(graphql): Unknown refetch field '${path}'.`);
    }
    if (!args[idArg] || !/^(ID|String|Int)!?$/.test(args[idArg].type)) {
      throw new Error(
        `fate(graphql): Refetch argument '${path}.${idArg}' must accept one ID, String, or Int.`,
      );
    }
    for (const [name, arg] of Object.entries(args)) {
      if (name !== idArg && arg.type.endsWith('!') && !arg.hasDefault) {
        throw new Error(
          `fate(graphql): Refetch field '${path}' requires unsupported argument '${name}'.`,
        );
      }
    }
    const output = schema.outputs?.[schema.queryType]?.[field];
    if (schema.outputs && (output?.replace(/!$/, '') !== type || !schema.outputs[type]?.id)) {
      throw new Error(`fate(graphql): Refetch field '${path}' must return one '${type}' entity.`);
    }
  }
};

/** Build-time schema metadata needed to validate inputs and declare wire variables. */
export type GraphQLArgumentSchema = Readonly<{
  fieldAliases?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Arguments by type and field. A field listed only in `outputs` takes no arguments. */
  fields: Readonly<Record<string, Readonly<Record<string, GraphQLArguments>>>>;
  inputs: Readonly<
    Record<
      string,
      | Readonly<{ kind: 'enum'; values: ReadonlyArray<string> }>
      | Readonly<{ fields: GraphQLArguments; kind: 'object' }>
    >
  >;
  mutationType?: string;
  outputs?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  possibleTypes?: Readonly<Record<string, ReadonlyArray<string>>>;
  queryType: string;
  scalars?: ReadonlyArray<string>;
  subscriptionType?: string;
  unions?: Readonly<Record<string, ReadonlyArray<string>>>;
}>;

export const isGraphQLEntity = (schema: GraphQLArgumentSchema | undefined, type: string) => {
  if (schema?.outputs?.[type]?.id) {
    return true;
  }
  const possible = schema?.unions?.[type] ?? schema?.possibleTypes?.[type];
  return Boolean(possible?.length && possible.every((name) => schema?.outputs?.[name]?.id));
};

// Mixed members need a non-null identity that we can select without arguments.
export function isMixedEntity(schema: GraphQLArgumentSchema, type: string) {
  if (!/^(ID|String|Int|Float)!$/.test(schema.outputs?.[type]?.id ?? '')) {
    return false;
  }
  const args = schema.fields[type]?.id;
  return !args || !Object.values(args).some((arg) => arg.type.endsWith('!') && !arg.hasDefault);
}

const baseGraphQLType = (type: string) => type.replaceAll(/[![\]]/g, '');

/** Only connections with identifiable nodes can use fate's normalized lists. */
export const graphQLConnectionNode = (schema: GraphQLArgumentSchema | undefined, type: string) => {
  const fields = schema?.outputs?.[type];
  if (!fields?.edges || !fields.pageInfo) {
    return undefined;
  }
  const node = schema?.outputs?.[baseGraphQLType(fields.edges)]?.node;
  const name = node && baseGraphQLType(node);
  return name && isGraphQLEntity(schema, name) ? name : undefined;
};

/** Infer relation storage shapes from GraphQL output types. */
export const graphQLOutputRelations = (
  schema: GraphQLArgumentSchema | undefined,
): Array<{
  fields: Record<string, RelationDescriptor>;
  possibleTypes?: ReadonlyArray<string>;
  type: string;
}> => {
  const outputs = { ...schema?.outputs };
  for (const name of Object.keys(schema?.unions ?? {})) {
    outputs[name] = {};
  }
  return Object.entries(outputs).map(([type, outputFields]) => {
    const fields: Record<string, RelationDescriptor> = {};
    for (const [field, outputType] of Object.entries(outputFields)) {
      const childType = baseGraphQLType(outputType);
      if (!outputs[childType]) {
        continue;
      }
      const node = graphQLConnectionNode(schema, childType);
      if (node) {
        fields[field] = { listOf: node };
        continue;
      }
      const array = outputType.replaceAll('!', '').startsWith('[');
      const possibleTypes = schema?.unions?.[childType] ?? schema?.possibleTypes?.[childType];
      if (isGraphQLEntity(schema, childType)) {
        const relation = array ? { array: true as const, listOf: childType } : { type: childType };
        fields[field] = possibleTypes ? { ...relation, possibleTypes } : relation;
      } else {
        fields[field] = array ? { array: true, embedded: childType } : { embedded: childType };
      }
    }
    const possibleTypes = schema?.unions?.[type] ?? schema?.possibleTypes?.[type];
    return possibleTypes ? { fields, possibleTypes, type } : { fields, type };
  });
};

const invalidInput = (path: string, type: string): never => {
  throw new Error(`fate(graphql): Invalid input '${path}'; expected ${type}.`);
};

export const validateGraphQLInput = (
  schema: GraphQLArgumentSchema,
  type: string,
  value: unknown,
  path: string,
): unknown => {
  if (value == null) {
    return type.endsWith('!') ? invalidInput(path, type) : null;
  }
  const nullableType = type.endsWith('!') ? type.slice(0, -1) : type;
  if (nullableType.startsWith('[')) {
    const itemType = nullableType.slice(1, -1);
    return (Array.isArray(value) ? value : [value]).map((item, index) =>
      validateGraphQLInput(schema, itemType, item, `${path}[${index}]`),
    );
  }
  const input = schema.inputs[nullableType];
  if (input?.kind === 'enum') {
    return typeof value === 'string' && input.values.includes(value)
      ? value
      : invalidInput(path, type);
  }
  if (input?.kind === 'object') {
    if (!isRecord(value)) {
      return invalidInput(path, type);
    }
    return validateGraphQLArguments(schema, input.fields, value, path);
  }
  switch (nullableType) {
    case 'Boolean':
      return typeof value === 'boolean' ? value : invalidInput(path, type);
    case 'String':
      return typeof value === 'string' ? value : invalidInput(path, type);
    case 'ID':
      return typeof value === 'string' || (typeof value === 'number' && Number.isInteger(value))
        ? value
        : invalidInput(path, type);
    case 'Int':
      return typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= -2_147_483_648 &&
        value <= 2_147_483_647
        ? value
        : invalidInput(path, type);
    case 'Float':
      return typeof value === 'number' && Number.isFinite(value) ? value : invalidInput(path, type);
    default:
      return value;
  }
};

export const validateGraphQLArguments = (
  schema: GraphQLArgumentSchema,
  definitions: GraphQLArguments,
  values: Readonly<Record<string, unknown>> | undefined,
  path: string,
) => {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(values ?? {})) {
    if (!Object.hasOwn(definitions, key)) {
      throw new Error(`fate(graphql): Unknown argument '${path}.${key}'.`);
    }
  }
  for (const [key, definition] of Object.entries(definitions)) {
    const value = values?.[key];
    if (value === undefined) {
      if (definition.type.endsWith('!') && !definition.hasDefault) {
        invalidInput(`${path}.${key}`, definition.type);
      }
      continue;
    }
    result[key] = validateGraphQLInput(schema, definition.type, value, `${path}.${key}`);
  }
  return result;
};

const compatibleRefetchType = (output: string, input: string): boolean => {
  if (input.endsWith('!') && !output.endsWith('!')) {
    return false;
  }
  const from = output.replace(/!$/, '');
  const to = input.replace(/!$/, '');
  return from.startsWith('[') && to.startsWith('[')
    ? compatibleRefetchType(from.slice(1, -1), to.slice(1, -1))
    : from === to || (from === 'Int' && to === 'Float');
};

/** Validate declarative query locators against actual root and input contracts. */
export const validateGraphQLQueryRefetch = (
  type: string,
  recipe: RefetchConfig,
  roots: Readonly<Record<string, { embedded?: boolean; field?: string; type: string }>> | undefined,
  schema?: GraphQLArgumentSchema,
) => {
  getRefetchFields(recipe);
  const root = roots?.[recipe.root];
  if (!root || root.type !== type || root.embedded) {
    throw new Error(`fate(graphql): Refetch root '${recipe.root}' must be a query for '${type}'.`);
  }
  if (!schema) {
    return;
  }
  const field = root.field ?? recipe.root;
  if (
    !schema.outputs?.[type]?.id ||
    schema.outputs?.[schema.queryType]?.[field]?.replace(/!$/, '') !== type
  ) {
    throw new Error(`fate(graphql): Refetch field '${field}' must return one '${type}' entity.`);
  }
  const object = (
    definitions: GraphQLArguments,
    values: Readonly<Record<string, RefetchArgument>>,
    path: string,
  ) => {
    for (const key of Object.keys(values)) {
      if (!definitions[key]) {
        throw new Error(`fate(graphql): Unknown refetch argument '${path}.${key}'.`);
      }
    }
    for (const [key, definition] of Object.entries(definitions)) {
      const value = values[key];
      const currentPath = `${path}.${key}`;
      if (!value) {
        if (definition.type.endsWith('!') && !definition.hasDefault) {
          throw new Error(`fate(graphql): Missing refetch argument '${currentPath}'.`);
        }
        continue;
      }
      if ('field' in value && typeof value.field === 'string') {
        const output = schema.outputs?.[type]?.[value.field];
        if (
          !output ||
          schema.outputs?.[baseGraphQLType(output)] ||
          Object.keys(schema.fields[type]?.[value.field] ?? {}).length ||
          !compatibleRefetchType(output, definition.type)
        ) {
          throw new Error(
            `fate(graphql): Locator '${type}.${value.field}' is incompatible with '${currentPath}' (${definition.type}).`,
          );
        }
      } else if ('value' in value) {
        validateGraphQLInput(schema, definition.type, value.value, currentPath);
      } else if ('object' in value) {
        const input = schema.inputs[definition.type.replace(/!$/, '')];
        if (input?.kind !== 'object') {
          throw new Error(
            `fate(graphql): Refetch argument '${currentPath}' expects ${definition.type}.`,
          );
        }
        object(input.fields, value.object, currentPath);
      }
    }
  };
  object(
    schema.fields[schema.queryType]?.[field] ?? {},
    recipe.args,
    `${schema.queryType}.${field}`,
  );
};

import { createRequire } from 'node:module';
import type { GraphQLInterfaceType, GraphQLSchema } from 'graphql';
import {
  graphQLConnectionNode,
  isGraphQLEntity,
  isMixedMemberId,
  type GraphQLArgumentSchema,
  type GraphQLArguments,
} from '../graphqlSchema.ts';
import type { ClientSourceOptions } from './client.ts';

const require = createRequire(import.meta.url);

const schemaFromSDL = (source: string): GraphQLSchema => {
  try {
    return (require('graphql') as typeof import('graphql')).buildSchema(source);
  } catch (error) {
    const directives =
      error instanceof Error
        ? [
            ...new Set(
              [...error.message.matchAll(/Unknown directive "(@[_A-Za-z][_0-9A-Za-z]*)"/g)].map(
                (match) => match[1],
              ),
            ),
          ]
        : [];
    if (directives.length) {
      throw new Error(
        `fate(graphql): SDL uses undeclared directives ${directives.join(', ')}. Declare them in the SDL, or pass a GraphQLSchema built with buildSchema(sdl, { assumeValidSDL: true }) when this is intentional.`,
        { cause: error },
      );
    }
    throw error;
  }
};

const argument = (value: { default?: unknown; defaultValue?: unknown; type: unknown }) => ({
  ...(value.default !== undefined || value.defaultValue !== undefined
    ? { hasDefault: true }
    : null),
  type: String(value.type),
});

/** Extracts serializable argument metadata without shipping GraphQL's schema implementation. */
export function createGraphQLArgumentSchema(source: string | GraphQLSchema): GraphQLArgumentSchema {
  const schema = typeof source === 'string' ? schemaFromSDL(source) : source;
  const queryType = schema.getQueryType()?.name;
  if (!queryType) {
    throw new Error('fate(graphql): The schema must have a query type.');
  }
  const fields: Record<string, Record<string, GraphQLArguments>> = {};
  const outputs: Record<string, Record<string, string>> = {};
  const possibleTypes: Record<string, Array<string>> = {};
  const scalars: Array<string> = [];
  const unions: Record<string, Array<string>> = {};
  const inputs: Record<string, GraphQLArgumentSchema['inputs'][string]> = {};
  for (const [name, type] of Object.entries(schema.getTypeMap()).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (name.startsWith('__')) {
      continue;
    }
    if ('getFields' in type && 'getInterfaces' in type) {
      if (type.constructor.name === 'GraphQLInterfaceType') {
        possibleTypes[name] = schema
          .getPossibleTypes(type as GraphQLInterfaceType)
          .map((possible) => possible.name);
      }
      outputs[name] = Object.fromEntries(
        Object.entries(type.getFields()).map(([fieldName, field]) => [
          fieldName,
          String(field.type),
        ]),
      );
      fields[name] = Object.fromEntries(
        Object.entries(type.getFields()).map(([name, field]) => [
          name,
          Object.fromEntries(field.args.map((arg) => [arg.name, argument(arg)])),
        ]),
      );
    } else if ('getTypes' in type) {
      unions[name] = type.getTypes().map(({ name }) => name);
    } else if ('getValues' in type) {
      inputs[name] = { kind: 'enum', values: type.getValues().map(({ name }) => name) };
    } else if ('getFields' in type) {
      inputs[name] = {
        fields: Object.fromEntries(
          Object.entries(type.getFields()).map(([name, field]) => [name, argument(field)]),
        ),
        kind: 'object',
      };
    } else {
      scalars.push(name);
    }
  }
  return {
    fields,
    inputs,
    mutationType: schema.getMutationType()?.name,
    outputs,
    possibleTypes,
    queryType,
    scalars,
    subscriptionType: schema.getSubscriptionType()?.name,
    unions,
  };
}

export type GraphQLScalarTypes = Readonly<
  Record<string, string | Readonly<{ input: string; output: string }>>
>;

export const graphQLTypeScriptType = (
  type: string,
  schema: GraphQLArgumentSchema,
  scalars: GraphQLScalarTypes = {},
): string => {
  const nonNull = type.endsWith('!');
  const name = nonNull ? type.slice(0, -1) : type;
  const value = name.startsWith('[')
    ? `ReadonlyArray<${graphQLTypeScriptType(name.slice(1, -1), schema, scalars)}>`
    : schema.inputs[name]
      ? `GraphQLInputs[${JSON.stringify(name)}]`
      : ((typeof scalars[name] === 'string' ? scalars[name] : scalars[name]?.input) ??
        {
          Boolean: 'boolean',
          Float: 'number',
          ID: 'string | number',
          Int: 'number',
          String: 'string',
        }[name] ??
        'unknown');
  return nonNull ? value : `${value} | null`;
};

export const graphQLArgumentsType = (
  args: GraphQLArguments,
  schema: GraphQLArgumentSchema,
  scalars: GraphQLScalarTypes = {},
): string => {
  const fields = Object.entries(args).map(
    ([name, arg]) =>
      `readonly ${JSON.stringify(name)}${arg.type.endsWith('!') && !arg.hasDefault ? '' : '?'}: ${graphQLTypeScriptType(arg.type, schema, scalars)};`,
  );
  return fields.length ? `{ ${fields.join(' ')} }` : 'Record<string, never>';
};

export const embeddedOutputType = (type: string, map: string) =>
  `${map}[${JSON.stringify(type.replace(/!$/, ''))}]${type.endsWith('!') ? '' : ' | null'}`;

const withFieldAliases = <T>(
  fields: Readonly<Record<string, T>>,
  aliases?: Readonly<Record<string, string>>,
) => {
  if (!aliases) {
    return fields;
  }
  const mapped = { ...fields };
  for (const [alias, field] of Object.entries(aliases)) {
    mapped[alias] = fields[field];
  }
  return mapped;
};

export const graphQLArgumentContracts = (
  schema: GraphQLArgumentSchema,
  scalars: GraphQLScalarTypes = {},
): string => `
export type GraphQLInputs = {
${Object.entries(schema.inputs)
  .map(
    ([name, input]) =>
      `  readonly ${JSON.stringify(name)}: ${input.kind === 'enum' ? input.values.map((value) => JSON.stringify(value)).join(' | ') : graphQLArgumentsType(input.fields, schema, scalars)};`,
  )
  .join('\n')}
};

export type GraphQLFieldArguments = {
${Object.entries(schema.fields)
  .map(
    ([type, fields]) =>
      `  readonly ${JSON.stringify(type)}: {\n${Object.entries(
        withFieldAliases(fields, schema.fieldAliases?.[type]),
      )
        .map(
          ([field, args]) =>
            `    readonly ${JSON.stringify(field)}: ${graphQLArgumentsType(args, schema, scalars)};`,
        )
        .join('\n')}\n  };`,
  )
  .join('\n')}
};
`;

/** Generates schema contracts independently of the application's mapping module. */
export const createGraphQLSchemaSource = (
  source: string | GraphQLSchema | GraphQLArgumentSchema,
  scalars: GraphQLScalarTypes = {},
  clientModule: ClientSourceOptions['clientModule'] = '@nkzw/fate',
): string =>
  createMappedGraphQLSchemaSource(
    typeof source === 'object' && 'queryType' in source
      ? source
      : createGraphQLArgumentSchema(source),
    scalars,
    clientModule,
  );

export const createMappedGraphQLSchemaSource = (
  schema: GraphQLArgumentSchema,
  scalars: GraphQLScalarTypes = {},
  clientModule: ClientSourceOptions['clientModule'] = '@nkzw/fate',
  embeddedType?: (type: string, field: string) => string | undefined,
): string => {
  for (const name of Object.keys(scalars)) {
    if (!schema.scalars?.includes(name)) {
      throw new Error(`fate(graphql): Unknown scalar mapping '${name}'.`);
    }
  }
  const outputType = (type: string, map: string): string => {
    const nonNull = type.endsWith('!');
    const name = nonNull ? type.slice(0, -1) : type;
    const node = map !== 'GraphQLTypes' && graphQLConnectionNode(schema, name);
    const value = name.startsWith('[')
      ? `Array<${outputType(name.slice(1, -1), map)}>`
      : node
        ? map === 'GraphQLEntities'
          ? `Array<${map}[${JSON.stringify(node)}]>`
          : `{ items: Array<{ cursor: string | undefined; node: ${map}[${JSON.stringify(node)}] }>; pagination: import('${clientModule}').Pagination }`
        : schema.outputs?.[name] || schema.unions?.[name]
          ? `${map}[${JSON.stringify(name)}]`
          : schema.inputs[name]?.kind === 'enum'
            ? `GraphQLInputs[${JSON.stringify(name)}]`
            : ((typeof scalars[name] === 'string' ? scalars[name] : scalars[name]?.output) ??
              {
                Boolean: 'boolean',
                Float: 'number',
                ID: 'string',
                Int: 'number',
                String: 'string',
              }[name] ??
              'unknown');
    return nonNull ? value : `${value} | null`;
  };
  const fieldType = (type: string, map: string, embedded?: string) => {
    if (!embedded || embedded !== type.replace(/!$/, '')) {
      return outputType(type, map);
    }
    if (map !== 'GraphQLEntities' || !schema.outputs?.[embedded]?.edges) {
      return embeddedOutputType(type, map);
    }
    return `import('${clientModule}').GraphQLPage<${embeddedOutputType(type, 'GraphQLResponses')}>`;
  };
  let inlineBrand = '';
  const memberType = (map: string, type: string, mixed: boolean) => {
    const member = `${map}[${JSON.stringify(type)}]`;
    const id = mixed && schema.outputs?.[type]?.id;
    // Enums and custom scalar mappings can look like a string ID in TypeScript.
    if (id && id.endsWith('!') && !isMixedMemberId(id)) {
      const scalar = id.slice(0, -1);
      if (!scalars[scalar] && schema.inputs[scalar]?.kind !== 'enum') {
        return member;
      }
      inlineBrand = 'declare const inlineMember: unique symbol;\n';
      return `${member} & { readonly [inlineMember]?: 'fate.graphql.inline' }`;
    }
    return member;
  };
  const maps = ['GraphQLTypes', 'GraphQLEntities', 'GraphQLResponses']
    .map(
      (map) => `
export type ${map} = {
${Object.entries({
  ...schema.outputs,
  ...Object.fromEntries(Object.keys(schema.unions ?? {}).map((name) => [name, {}])),
})
  .map(([name, fields]) => {
    const possible = schema.unions?.[name] ?? schema.possibleTypes?.[name];
    const mixed = !!possible && map === 'GraphQLEntities' && !isGraphQLEntity(schema, name);
    const body = possible
      ? possible.map((type) => memberType(map, type, mixed)).join(' | ') || 'never'
      : `{
    readonly __typename: ${JSON.stringify(name)};
${Object.entries(
  withFieldAliases<string>(
    fields,
    map === 'GraphQLTypes' ? undefined : schema.fieldAliases?.[name],
  ),
)
  .map(([field, type]) => {
    const value = fieldType(type, map, embeddedType?.(name, field));
    return `    readonly ${JSON.stringify(field)}: ${value};`;
  })
  .join('\n')}
  }`;
    return `  readonly ${JSON.stringify(name)}: ${body};`;
  })
  .join('\n')}
};
`,
    )
    .join('\n');
  return `// @generated by @nkzw/fate/codegen\n${graphQLArgumentContracts(schema, scalars)}\n${inlineBrand}${maps}`;
};

/** Most fields take no arguments, and `outputs` already lists them. */
export const compactGraphQLArgumentSchema = (
  schema: GraphQLArgumentSchema,
): GraphQLArgumentSchema => ({
  ...schema,
  fields: Object.fromEntries(
    Object.entries(schema.fields).flatMap(([type, fields]) => {
      const withArguments = Object.entries(fields).filter(
        ([, args]) => Object.keys(args).length > 0,
      );
      return withArguments.length ? [[type, Object.fromEntries(withArguments)]] : [];
    }),
  ),
});

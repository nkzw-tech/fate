import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildSchema } from 'graphql';
import { expect, test, vi } from 'vite-plus/test';
import { createGraphQLTransport, graphqlMutation } from '../../graphqlTransport.ts';
import { dataView } from '../../server/dataView.ts';
import { createClientSource } from '../client.ts';
import {
  compactGraphQLArgumentSchema,
  createGraphQLArgumentSchema,
  createGraphQLSchemaSource,
} from '../graphql.ts';

const execFileAsync = promisify(execFile);
const schema = `
  schema { query: Read, mutation: Write }
  enum Biome { Grassland Desert }
  input Filter { biome: Biome!, limit: Int! = 5, next: Filter, biomes: [Biome!] }
  scalar JSON
  type Replay implements Node { id: ID!, content: String! }
  type Image { url: String!, width: Int }
  type ImageEdge { cursor: String!, node: Image! }
  type ImageConnection { edges: [ImageEdge!]!, pageInfo: PageInfo! }
  interface Node { id: ID! }
  type MapEdge { addedAt: String!, cursor: String, node: Map }
  type PageInfo { hasNextPage: Boolean!, hasPreviousPage: Boolean!, endCursor: String, startCursor: String }
  type MapConnection { totalCount: Int!, edges: [MapEdge], pageInfo: PageInfo! }
  type Map implements Node { replay: Replay, related: MapConnection, id: ID!, name: String!, image: Image, json: JSON, state(biome: Biome!): String! }
  extend type Map { images(first: Int): ImageConnection! }
  union Result = Map | Image
  union SearchResult = Map | Replay
  type SearchEdge { cursor: String, node: SearchResult! }
  type SearchConnection { edges: [SearchEdge], pageInfo: PageInfo! }
  type Price { amount: Int! }
  type Receipt { code: String! }
  extend type Map { history: MapConnection, nearby(first: Int): MapConnection! }
  type Read { maps(first: Int): MapConnection, search: SearchConnection!, prices: Price!, map(filter: Filter!): Map, optionalMap(biome: Biome): Map, viewer: Map }
  type Write { end: Boolean!, receipt: Receipt!, edit(input: Filter!): Map, rename(id: ID!, name: String!): Map }
`;
type MapEntity = { __typename: 'Map'; id: string; name: string; state: string };
const mapDataView = dataView<MapEntity>('Map')({ id: true, name: true, state: true });
const moduleExports = {
  fateGraphQL: {
    mutations: {
      edit: graphqlMutation<MapEntity, unknown, MapEntity>('Map', { field: 'edit' }),
      end: { entity: '__value__', field: 'end', inputArg: false },
      receipt: { entity: '__value__', field: 'receipt', inputArg: false, type: 'Receipt' },
      rename: graphqlMutation<MapEntity, unknown, MapEntity>('Map', {
        field: 'rename',
        inputArg: false,
      }),
    },
    roots: {
      mapPage: { embedded: true, field: 'maps', type: 'MapConnection' },
      prices: { embedded: true, type: 'Price' },
      search: {},
      selectedMap: { field: 'map' },
    },
    schema,
    types: [
      {
        fields: {
          history: { embedded: 'MapConnection' },
          nearbyPage: { embedded: true, field: 'nearby' },
        },
        type: 'Map',
      },
    ],
  },
  mapDataView,
  Root: { optionalMap: mapDataView, selectedMap: mapDataView, viewer: mapDataView },
};

const generate = (fateGraphQL: object) =>
  createClientSource({
    moduleExports: { ...moduleExports, fateGraphQL },
    moduleName: './contract.ts',
    transport: 'graphql',
  });

const connectionMapping = (name: string, field: string) => ({
  ...moduleExports.fateGraphQL,
  types: [{ fields: Object.freeze({ [name]: { embedded: true, field } }), type: 'Map' }],
});

test('validates embedded aliases at generation without modifying the mapping', () => {
  const config = connectionMapping('nearbyPage', 'nearby');
  expect(generate(config)).toEqual(generate(config));
  expect(() => generate({ ...config, types: [...config.types, ...config.types] })).toThrow(
    /duplicate/i,
  );
  for (const name of ['related', 'with space', '__typename', 'args', 'pagination']) {
    expect(() => generate(connectionMapping(name, 'nearby'))).toThrow(/alias/);
  }
  for (const source of ['id', 'missing', 'image']) {
    expect(() => generate(connectionMapping('nearbyPage', source))).toThrow(/connection/);
  }
  expect(() => generate({ types: config.types })).toThrow(/schema/);
});

test('extracts input defaults and custom root names from SDL and schema objects', () => {
  const metadata = createGraphQLArgumentSchema(schema);
  expect(metadata).toEqual(createGraphQLArgumentSchema(buildSchema(schema)));
  expect(metadata).toMatchObject({
    inputs: {
      Filter: { fields: { limit: { hasDefault: true, type: 'Int!' }, next: { type: 'Filter' } } },
    },
    mutationType: 'Write',
    queryType: 'Read',
  });
  expect(metadata.fields.Read.map.filter.type).toBe('Filter!');
});

test('ships argument metadata only for fields that take arguments', async () => {
  expect(generate(moduleExports.fateGraphQL)).not.toContain('"name": {}');
  const compact = compactGraphQLArgumentSchema(createGraphQLArgumentSchema(schema));
  expect(Object.keys(compact.fields.Map)).toEqual(['state', 'images', 'nearby']);
  expect(compact.fields.Image).toBeUndefined();

  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) =>
    Response.json({ data: { f1: { __typename: 'Map', id: 'Map-1' } } }),
  );
  const transport = createGraphQLTransport({
    fetch,
    live: false,
    roots: { viewer: { type: 'Map' } },
    schema: compact,
    types: [],
    url: '/graphql',
  });
  await transport.fetchQuery!('viewer', new Set(['name', 'state', 'image.url']), undefined, {
    selectionArgs: { state: { biome: 'Desert' } },
  });
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
    query:
      'query FateQuery($v1: Biome!) { f1: viewer { __typename id image { url } name state(biome: $v1) } }',
    variables: { v1: 'Desert' },
  });
  expect(() => transport.fetchQuery!('viewer', new Set(['missing']))).toThrow(
    "Unknown field 'Map.missing'",
  );
  expect(() => transport.fetchQuery!('viewer', new Set(['name']), { extra: 1 })).toThrow(
    "Unknown argument 'Read.viewer.extra'",
  );
});

test('generates concrete identity metadata for GraphQL interface relations', () => {
  const source = createClientSource({
    moduleExports: {
      ...moduleExports,
      fateGraphQL: {
        ...moduleExports.fateGraphQL,
        schema: schema.replace(
          'type Map implements Node {',
          'type Map implements Node { owner: Node,',
        ),
      },
    },
    moduleName: './contract.ts',
    transport: 'graphql',
  });
  expect(source).toContain('owner: { type: \'Node\', possibleTypes: ["Replay","Map"] }');
  expect(source).toContain('possibleTypes: ["Replay","Map"]');
  expect(source).toContain("type: 'Node'");
});

test('explains undeclared SDL directives without relaxing schema validation', () => {
  const annotatedSDL = `
    type Query @fetchable(field_name: "id") {
      viewer: String @auth(role: "User")
    }
  `;
  expect(() => createGraphQLArgumentSchema(annotatedSDL)).toThrow(
    /SDL uses undeclared directives @fetchable, @auth.*Declare them.*assumeValidSDL/,
  );
  expect(
    createGraphQLArgumentSchema(buildSchema(annotatedSDL, { assumeValidSDL: true })).queryType,
  ).toBe('Query');
  expect(() => createGraphQLArgumentSchema('type Query { viewer: Missing }')).toThrow(
    /Unknown type "Missing"/,
  );
});

test('rejects schema mappings with unknown fields or mutation inputs during generation', () => {
  expect(() =>
    generate({ ...moduleExports.fateGraphQL, roots: { selectedMap: { field: 'typo' } } }),
  ).toThrow(/Unknown query field/);
  expect(() =>
    generate({
      ...moduleExports.fateGraphQL,
      mutations: { edit: { entity: 'Map', field: 'edit', inputArg: 'typo' } },
    }),
  ).toThrow(/Unknown input argument/);
  expect(() =>
    createClientSource({
      moduleExports: {
        ...moduleExports,
        typo: dataView<{ wrong: string }>('Map')({ wrong: true }),
      },
      moduleName: './contract.ts',
      transport: 'graphql',
    }),
  ).toThrow(/Map.wrong/);
});

test.each(['@nkzw/fate', 'react-fate', 'vue-fate'] as const)(
  'generates argument contracts enforced by %s',
  async (clientModule) => {
    const root = process.cwd();
    const directory = await mkdtemp(path.join(root, 'node_modules/.fate-graphql-'));
    try {
      const source = createClientSource({
        clientModule,
        moduleExports: {
          ...moduleExports,
          fateGraphQL: {
            ...moduleExports.fateGraphQL,
            scalars: { UUID: 'string' },
            schema: `${schema}
              scalar UUID
              type External { id: UUID! label: String! }
              type Scoped { id(scope: String!): ID! label: String! }
              union Source = External | Image | Map | Scoped
              extend type Map { source: Source! }
            `,
          },
        },
        moduleName: './contract.ts',
        transport: 'graphql',
      });
      expect(source).toContain('schema: graphQL.schema');
      expect(source).not.toContain('buildSchema');
      if (clientModule !== '@nkzw/fate') {
        expect(source).not.toMatch(/['"]@nkzw\/fate['"/]/);
      }
      await writeFile(path.join(directory, 'client.ts'), source);
      await writeFile(path.join(directory, 'package.json'), '{"type":"module"}');
      await writeFile(
        path.join(directory, 'contract.ts'),
        `
      import type { GraphQLMutationDefinition } from '@nkzw/fate';
      import type { GraphQLEntities } from './client.ts';
      export type Map = GraphQLEntities['Map'];
      export declare const fateGraphQL: { mutations: {
        edit: GraphQLMutationDefinition<Map, unknown, Map>;
        rename: GraphQLMutationDefinition<Map, unknown, Map>;
      } };
    `,
      );
      await writeFile(
        path.join(directory, 'usage.ts'),
        `
      import { alias, viewFor, when, view, type ViewData, type ViewRef, type RefetchArguments, type ServerTypeName } from '@nkzw/fate';
      import type { GraphQLEntities, GraphQLInputs, GraphQLResponses, GraphQLTypes } from './client.ts';
      const biome: GraphQLInputs['Biome'] = 'Grassland';
      const response: GraphQLResponses['Price'] = { __typename: 'Price', amount: 1 };
      void biome;
      void response;
      type Map = GraphQLEntities['Map'];
      import { createFateClient, type GraphQLFieldArguments } from './client.ts';
      import { createPersistence, type PersistenceStorage } from '@nkzw/fate/persistence';
      const serverTypes = { External: false, Map: true, Node: true, Replay: false, Scoped: false, SearchResult: true } satisfies Record<ServerTypeName, boolean>;
      // @ts-expect-error Embedded values are not registered server types.
      const embedded: ServerTypeName = 'Image';
      void embedded;
      declare const storage: PersistenceStorage;
      const persistence = createPersistence({
        filter: (type) => serverTypes[type],
        key: 'test',
        storage,
      });
      // @ts-expect-error Unknown server types are not passed to the filter.
      createPersistence({ filter: (type) => type !== 'Replaay', key: 'test', storage });
      const client = createFateClient({ fetch: undefined, headers: undefined, onLiveError: undefined, persistence, requestMode: { staleAfter: 1000 }, url: '/graphql' });
      client.request({ prices: { value: { amount: true } } });
      client.mutations.end({ input: {} });
      client.mutations.receipt({ input: {}, select: { code: true } });
      const projection = { filter: { object: { biome: { value: 'Grassland' } } } } satisfies RefetchArguments<Map, GraphQLFieldArguments['Read']['map']>;
      void projection;
      // @ts-expect-error Projection fields must have compatible GraphQL argument types.
      const badProjection = { filter: { object: { biome: { field: 'name' } } } } satisfies RefetchArguments<Map, GraphQLFieldArguments['Read']['map']>;
      void badProjection;
      const MapView = view<Map>()({ name: true });
      const ConditionalView = view<Map>()(({ enabled }: { enabled: boolean }) => ({
        name: true,
        details: when(enabled, alias(MapView)),
        image: { url: true },
        related: { items: { node: { name: true } } },
      }));

      client.request({ selectedMap: { args: { filter: { biome: 'Grassland' } }, view: ConditionalView({ enabled: true }) } });
      // @ts-expect-error Parameterized selections reject unknown fields.
      view<Map>()(({ enabled }: { enabled: boolean }) => ({ name: true, absent: true, details: when(enabled, alias(MapView)) }));
      // @ts-expect-error Parameterized selections reject unknown nested fields.
      view<Map>()(({ enabled }: { enabled: boolean }) => ({ image: { missing: true }, details: when(enabled, alias(MapView)) }));
      // @ts-expect-error Parameterized selections reject false scalar selections.
      view<Map>()(({ enabled }: { enabled: boolean }) => ({ name: false, details: when(enabled, alias(MapView)) }));
      const ImageView = view<Map>()({ image: { url: true } });
      const ReplayView = view<GraphQLEntities['Replay']>()({ content: true });
      client.request({ replay: { id: 'Replay-1', view: ReplayView } });
      const SourceView = view<Map>()({
        source: {
          ...viewFor('External', view<GraphQLEntities['External']>()({ label: true })),
          ...viewFor('Scoped', view<GraphQLEntities['Scoped']>()({ label: true })),
          ...viewFor('Map', MapView),
        },
      });
      const { source: origin } = (await client.readView(SourceView, client.ref<Map>('Map', '1', SourceView))).data;
      if (origin.__typename === 'External' || origin.__typename === 'Scoped') {
        const label: string = origin.label;
        void label;
      }
      const SearchView = view<GraphQLEntities['SearchResult']>()({
        ...viewFor('Map', MapView),
        ...viewFor('Replay', ReplayView),
      });
      // @ts-expect-error The branch typename must match the view.
      viewFor('Replay', MapView);
      // @ts-expect-error The typename must be a possible result of the parent view.
      view<Map>()({ ...viewFor('Replay', ReplayView) });
      // @ts-expect-error A branch composes a view of one concrete type.
      viewFor('Map', SearchView);
      const searchRequest = { search: { list: SearchView } };
      client.request(searchRequest).then(({ search }) => {
        for (const result of search) {
          if (result.__typename === 'Map') {
            const ref: ViewRef<'Map'> = result;
            void ref;
          } else {
            const ref: ViewRef<'Replay'> = result;
            void ref;
          }
        }
      });

      // @ts-expect-error A normalized list only exposes its items and pagination.
      view<Map>()({ related: { totalCount: true, items: { node: { name: true } } } });
      // @ts-expect-error An item only exposes cursor and node.
      view<Map>()({ related: { items: { addedAt: true, node: { name: true } } } });
      const first = { first: 1 } satisfies GraphQLFieldArguments['Map']['nearbyPage'];
      const Nearby = view<Map>()({
        nearby: { args: first, items: { cursor: true, node: MapView } },
        nearbyPage: { args: first, totalCount: true, pageInfo: { hasNextPage: true } },
      });
      const nearby = await client.mutations.edit({ input: { biome: 'Desert' }, view: Nearby });
      if (!nearby.error && nearby.result) {
        const total: number = nearby.result.nearbyPage.totalCount;
        void total;
        // @ts-expect-error The embedded selection didn't request edges.
        nearby.result.nearbyPage.edges;
      }
      // @ts-expect-error The alias is local to fate.
      (null as unknown as GraphQLTypes['Map']).nearbyPage;
      // @ts-expect-error An embedded page exposes the schema's fields.
      view<Map>()({ nearbyPage: { items: { node: MapView } } });
      // @ts-expect-error A snapshot needs an explicit selection.
      view<Map>()({ nearbyPage: true });
      // @ts-expect-error Arguments alone do not select any fields.
      view<Map>()({ nearbyPage: { args: first } });
      // @ts-expect-error Edges need a selection too.
      view<Map>()({ nearbyPage: { edges: true } });
      // @ts-expect-error Edges are embedded, not another normalized list.
      view<Map>()({ nearbyPage: { edges: { items: { node: { addedAt: true } } } } });
      // @ts-expect-error Embedded nodes do not produce refs.
      view<Map>()({ nearbyPage: { edges: { node: MapView } } });
      // @ts-expect-error Empty selections don't request any page fields.
      view<Map>()({ nearbyPage: {} });
      // @ts-expect-error A nested normalized connection needs its own page mapping.
      view<Map>()({ nearbyPage: { edges: { node: { nearby: { name: true } } } } });
      view<Map>()({ nearbyPage: { edges: { node: { nearbyPage: { totalCount: true } } } } });
      view<{ __typename: 'Project'; data: { __typename?: 'Message'; text: string } | null }>()({ data: true });
      const History = view<Map>()({ history: { edges: { __typename: true, addedAt: true, node: { name: true } } } });
      const { viewer } = await client.request({ viewer: { view: History } });
      if (viewer) {
        const { data } = await client.readView(History, viewer);
        const name: string | undefined = data.history?.edges?.[0]?.node?.name;
        void name;
        if (data.history?.edges?.[0]) {
          const type: 'MapEdge' = data.history.edges[0].__typename;
          void type;
        }
        // @ts-expect-error Embedded pages only expose selected fields.
        data.history?.__typename;
        // @ts-expect-error An edge can be null.
        data.history?.edges?.[0].addedAt;
      }
      const { mapPage } = await client.request({ mapPage: { args: { first: 1 }, value: { totalCount: true } } });
      const count: number | undefined = mapPage?.totalCount;
      void count;
      // @ts-expect-error Unselected edges aren't part of a count-only root.
      mapPage?.edges;
      const RelatedView = view<Map>()({ related: { items: { node: { name: true } } } });
      view<Map>()({ images: { args: { first: 1 }, edges: { node: { url: true } } } });
      // @ts-expect-error Images have no identity, so this is an embedded connection.
      view<Map>()({ images: { items: { node: { url: true } } } });
      const image: GraphQLResponses['Map']['images']['edges'][number]['node'] = { __typename: 'Image', url: 'photo.jpg', width: 1 };
      void image;
      void ImageView;
      // @ts-expect-error Generated entities reject fields absent from GraphQL.
      view<Map>()({ absent: true });
      const union = null as unknown as GraphQLTypes['Result'];
      if (union.__typename === 'Image') {
        const url: string = union.url;
        void url;
        // @ts-expect-error Discriminated unions retain concrete schema fields.
        union.name;
      }
      const custom = null as unknown as Map['json'];
      // @ts-expect-error Unmapped custom scalars are unknown.
      const json: string = custom;
      void json;
      ${
        clientModule === '@nkzw/fate'
          ? ''
          : `
      import { useRequest } from '${clientModule}';
      ${
        clientModule === 'react-fate'
          ? `import { useRefetch } from 'react-fate';
        const { search } = useRequest(searchRequest);
        const results: Array<ViewRef<'Map'> | ViewRef<'Replay'>> = search;
        void results;
        const refetch = useRefetch({ selectedMap: { args: { filter: { biome: 'Grassland' } }, view: MapView } });
        void refetch();
        // @ts-expect-error Refetch requires schema arguments too.
        useRefetch({ selectedMap: { view: MapView } });
        // @ts-expect-error Refetch validates enum arguments.
        useRefetch({ selectedMap: { args: { filter: { biome: 'Lava' } }, view: MapView } });
        import { useActionState } from 'react';
        const [state, dispatch] = useActionState(client.actions.edit, null);
        dispatch({ input: { biome: 'Grassland' }, view: MapView });
        void state;
        const [selectedState, selectedDispatch] = useActionState(
          client.actions.edit.with(MapView).with({ image: { url: true }, json: true }).with({ json: true }), null,
        );
        selectedDispatch({ input: { biome: 'Grassland' } });
        selectedDispatch('reset');
        // @ts-expect-error Required mutation arguments remain required.
        selectedDispatch({ input: {} });
        // @ts-expect-error A dispatch cannot replace the fixed selection.
        selectedDispatch({ input: { biome: 'Grassland' }, view: MapView });
        if (selectedState && !selectedState.error && selectedState.result) {
          const name: string = selectedState.result.name;
          const url: string | undefined = selectedState.result.image?.url;
          const json: typeof selectedState.result.json = null as unknown;
          void name; void url; void json;
          // @ts-expect-error Unselected fields are not part of the action state.
          selectedState.result.state;
          // @ts-expect-error Nested unselected fields are not exposed either.
          selectedState.result.image?.width;
        }
        const [receiptState] = useActionState(client.actions.receipt.with({ code: true }), null);
        if (receiptState && !receiptState.error) {
          const code: string = receiptState.result.code;
          void code;
        }
        const [overlappingState] = useActionState(
          client.actions.edit.with(MapView).with({ name: when(false, true) }), null,
        );
        if (overlappingState && !overlappingState.error && overlappingState.result) {
          const name: string = overlappingState.result.name;
          void name;
        }
        // @ts-expect-error Unknown fields cannot be bound to an action.
        client.actions.edit.with({ absent: true });
        // @ts-expect-error Unknown nested fields are rejected too.
        client.actions.edit.with({ image: { absent: true } });
        // @ts-expect-error Views for other entities cannot be bound to this action.
        client.actions.edit.with(ReplayView);
        `
          : ''
      }
      useRequest({ selectedMap: { args: { filter: { biome: 'Grassland' } }, view: MapView } });
      // @ts-expect-error Adapter enforces required root arguments.
      useRequest({ selectedMap: { view: MapView } });
      // @ts-expect-error Adapter enforces enum values.
      useRequest({ selectedMap: { args: { filter: { biome: 'Lava' } }, view: MapView } });
      `
      }

      client.request({ selectedMap: { args: { filter: { biome: 'Grassland' } }, view: MapView } });
      client.request({ selectedMap: { args: { filter: { biome: 'Desert', biomes: ['Grassland'], next: null } }, view: MapView } });
      // @ts-expect-error Field arguments belong on the view, even if the root has no arguments.
      client.request({ viewer: { args: { state: { biome: 'Desert' } }, view: MapView } });
      client.request({ viewer: { view: MapView } });
      client.request({ optionalMap: { view: MapView } });
      client.request({ optionalMap: { args: { biome: 'Grassland' }, view: MapView } });
      // @ts-expect-error Optional arguments still enforce their types.
      client.request({ optionalMap: { args: { biome: 'Lava' }, view: MapView } });
      // @ts-expect-error Root without arguments does not accept arbitrary keys.
      client.request({ viewer: { args: { typo: true }, view: MapView } });
      const edited = await client.mutations.edit({ input: { biome: 'Grassland' }, view: MapView });
      if (!edited.error && edited.result) {
        const name: string = edited.result.name;
        const id: string = edited.result.id;
        void [name, id];
        // @ts-expect-error Fields not selected are not promised in mutation results.
        edited.result.state;
        // @ts-expect-error Raw mutation results are not masked ViewData with view tags.
        const masked: ViewData<Map, { name: true }> = edited.result;
        void masked;
      }
      const unselected = await client.mutations.edit({ input: { biome: 'Grassland' } });
      if (!unselected.error && unselected.result) {
        // @ts-expect-error No view means only automatic entity identity is promised.
        unselected.result.name;
      }
      const related = await client.mutations.edit({ input: { biome: 'Grassland' }, view: RelatedView });
      if (!related.error && related.result?.related) {
        const name: string = related.result.related.items[0].node.name;
        void name;
        // @ts-expect-error Nested mutation results also respect selections.
        related.result.related.items[0].node.state;
      }
      const nullable: typeof edited.result = null;
      void nullable;
      client.mutations.edit({ input: { biome: 'Grassland' } });
      client.mutations.rename({ input: { id: 'Map-1', name: 'New' } });
      const nested = { biome: 'Grassland' } satisfies GraphQLFieldArguments['Map']['state'];
      void nested;
      // @ts-expect-error Required root argument.
      client.request({ selectedMap: { view: MapView } });
      // @ts-expect-error Unknown enum value.
      client.request({ selectedMap: { args: { filter: { biome: 'Lava' } }, view: MapView } });
      // @ts-expect-error Unknown root argument.
      client.request({ selectedMap: { args: { filter: { biome: 'Grassland' }, typo: true }, view: MapView } });
      // @ts-expect-error Non-null input even when defaulted.
      client.mutations.edit({ input: { biome: 'Grassland', limit: null } });
      // @ts-expect-error Unknown mutation arguments are rejected.
      client.mutations.rename({ input: { id: 'Map-1', name: 'Name', typo: true } });
      // @ts-expect-error Required input-object field.
      client.mutations.edit({ input: {} });
      // @ts-expect-error Mutation arguments come from the schema, not the manual unknown input.
      client.mutations.rename({ input: { id: 'Map-1' } });
      // @ts-expect-error Nested enum input.
      client.mutations.edit({ input: { biome: 'Grassland', biomes: ['Lava'] } });
      // @ts-expect-error Field argument enum.
      const bad = { biome: 'Lava' } satisfies GraphQLFieldArguments['Map']['state'];
      void bad;
    `,
      );
      await writeFile(
        path.join(directory, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            allowImportingTsExtensions: true,
            exactOptionalPropertyTypes: clientModule === '@nkzw/fate',
            jsx: 'react-jsx',
            module: 'nodenext',
            noEmit: true,
            noUnusedLocals: true,
            paths: {
              '@nkzw/fate': [path.join(root, 'packages/fate/lib/index.d.mts')],
              '@nkzw/fate/client': [path.join(root, 'packages/fate/lib/clientStub.d.mts')],
              '@nkzw/fate/list': [path.join(root, 'packages/fate/lib/list.d.mts')],
              '@nkzw/fate/persistence': [path.join(root, 'packages/fate/lib/persistence.d.mts')],
              react: [path.join(root, 'packages/react-fate/node_modules/@types/react/index.d.ts')],
              'react-fate': [path.join(root, 'packages/react-fate/src/index.tsx')],
              'react-fate/client': [path.join(root, 'packages/react-fate/lib/client.d.mts')],
              'vue-fate': [path.join(root, 'packages/vue-fate/src/index.ts')],
              'vue-fate/client': [path.join(root, 'packages/vue-fate/lib/client.d.mts')],
            },
            skipLibCheck: true,
            strict: true,
            target: 'esnext',
            types: ['node', 'vite/client'],
          },
          include: ['./*.ts'],
        }),
      );
      const result = await execFileAsync(process.execPath, [
        path.join(root, 'node_modules/tsrs/bin/tsrs'),
        '-p',
        path.join(directory, 'tsconfig.json'),
      ]).catch((error: Error & { stdout: string }) => {
        throw new Error(error.stdout || error.message, { cause: error });
      });
      expect(result.stdout).toBe('');
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
);

test('generates schema output contracts without handwritten application types', () => {
  const source = createGraphQLSchemaSource(
    `
    scalar Timestamp
    enum Role { Admin Player }
    interface Node { id: ID! }
    type User implements Node { id: ID!, username: String!, role: Role!, createdAt: Timestamp!, matrix: [[Int!]!]!, friends: [User], image: Image }
    type Image { url: String! }
    union SearchResult = User | Image
    type Query { viewer: User!, search: [SearchResult!]! }
  `,
    { Timestamp: { input: 'string', output: 'number' } },
  );
  expect(source).toContain('export type GraphQLTypes =');
  expect(source).toContain('readonly "username": string;');
  expect(source).toContain('readonly "createdAt": number;');
  expect(source).toContain('readonly "matrix": Array<Array<number>>;');
  expect(source).toContain(
    'readonly "SearchResult": GraphQLTypes["User"] | GraphQLTypes["Image"];',
  );
  expect(source).toContain('readonly "Node": GraphQLTypes["User"];');
  expect(source).toContain('readonly "friends": Array<GraphQLTypes["User"] | null> | null;');
  expect(source).not.toContain("from 'graphql'");
});

test('derives mutation output nullability from the schema instead of its manual declaration', () => {
  const source = generate(moduleExports.fateGraphQL);
  expect(source).toContain('GraphQLSelectedResult<GraphQLResponses["Write"]["edit"]>');
  expect(source).not.toContain("GraphQLMutationOutput<typeof fateGraphQL.mutations['edit']>");
});

test('rejects output mappings that disagree with the GraphQL schema', () => {
  expect(() =>
    generate({
      ...moduleExports.fateGraphQL,
      mutations: { edit: { entity: 'Image', field: 'edit' } },
    }),
  ).toThrow(/returns 'Map', not 'Image'/);
  expect(() =>
    generate({
      ...moduleExports.fateGraphQL,
      roots: { ...moduleExports.fateGraphQL.roots, viewer: { type: 'Image' } },
    }),
  ).toThrow(/returns 'Map', not 'Image'/);
});

const refetchSchema = `
  input Lookup { username: String!, tenant: Int! }
  type User { id: ID!, username: String!, count: Int!, optional: String }
  type Query { user(username: String!): User, lookup(input: Lookup!): User, users: [User!]! }
`;
const refetchSource = (refetch: unknown) =>
  createClientSource({
    moduleExports: {
      fateGraphQL: {
        nodes: false,
        refetch: { User: refetch },
        roots: { lookup: { type: 'User' }, profile: { field: 'user', type: 'User' } },
        schema: refetchSchema,
      },
    },
    moduleName: './contract.ts',
    transport: 'graphql',
  });

test('generates query-based refetch recipes using ordinary roots without data views', () => {
  const source = refetchSource({ args: { username: { field: 'username' } }, root: 'profile' });
  expect(source).toContain('refetch: {"args":{"username":{"field":"username"}},"root":"profile"}');
  expect(source).toContain("'profile': clientRoot<User | null");
  expect(source).toContain('"nodes": false');
});

test('supports nested refetch input projections checked against the schema', () => {
  expect(() =>
    refetchSource({
      args: { input: { object: { tenant: { value: 7 }, username: { field: 'username' } } } },
      root: 'lookup',
    }),
  ).not.toThrow();
});

test.each([
  [{ args: { username: { field: 'missing' } }, root: 'profile' }, /incompatible/],
  [{ args: { username: { field: 'count' } }, root: 'profile' }, /incompatible/],
  [{ args: { username: { field: 'optional' } }, root: 'profile' }, /incompatible/],
  [{ args: {}, root: 'profile' }, /Missing refetch argument/],
  [
    { args: { username: { field: 'username' }, wrong: { value: 1 } }, root: 'profile' },
    /Unknown refetch argument/,
  ],
  [
    { args: { input: { object: { username: { field: 'username' } } } }, root: 'lookup' },
    /Missing refetch argument/,
  ],
  [
    {
      args: { input: { object: { tenant: { value: 'wrong' }, username: { field: 'username' } } } },
      root: 'lookup',
    },
    /Invalid input/,
  ],
  [{ args: { username: { field: 'username' } }, root: 'missing' }, /must be a query/],
])('rejects invalid refetch recipe %j', (refetch, error) => {
  expect(() => refetchSource(refetch)).toThrow(error);
});

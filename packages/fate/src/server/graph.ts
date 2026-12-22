import { type DataView, type DefinedDataView, isDataView, list } from '../data-view.ts';
import type { AnyRecord } from '../types.ts';
import type { SourceRegistry } from './executor.ts';
import type { SourceDefinition } from './source.ts';

// The generator can load the server through a different bundle.
export const graphTarget = Symbol.for('@nkzw/fate/graph-target');
export const serverViews = Symbol.for('@nkzw/fate/server-views');

type GraphInputs = Record<string, ReadonlyArray<string>>;
type Metadata = { inputs?: GraphInputs; live: boolean; name: string };
type Target = DataView<AnyRecord> & {
  readonly [graphTarget]: Metadata;
};

export type Graph = Record<string, Target>;
export type GraphBindings<Context, Graphs extends ReadonlyArray<Graph>> = {
  [K in keyof Graphs]: {
    /** Entity lookups that clients of this server may call independently. */
    byId: ReadonlyArray<keyof NoInfer<Graphs[K]> & string>;
    /** Deliver this native request as the current viewer to the configured owner. */
    fetch: (request: Request, ctx: Context) => Promise<Response>;
    graph: Graphs[K];
    /** Relay live selections on the types published with live support. */
    live?: boolean | undefined;
  };
};

type Targets<G> = G extends Graph ? G[keyof G] : never;
export type GraphTypes<Graphs extends ReadonlyArray<Graph>> = {
  [T in Targets<Graphs[number]> as T['typeName']]: T extends GraphTarget<infer Item, string>
    ? Item
    : never;
};

export type GraphTarget<Item extends AnyRecord, Name extends string> = DefinedDataView<
  Item,
  { [P in keyof Item]: true }
> & {
  readonly [graphTarget]: Metadata;
  typeName: Name;
};
export type PublishedGraph<Entities extends Record<string, AnyRecord>> = {
  [K in keyof Entities]: GraphTarget<Entities[K], K & string>;
};

export type GraphField = true | { type: string } | { listOf: string };
type GraphFieldFor<Value, Name extends string> = Value extends {
  __typename: infer Type extends Name;
}
  ? { type: Type }
  : Value extends ReadonlyArray<{ __typename: infer Type extends Name }>
    ? { listOf: Type }
    : Value extends ReadonlyArray<{ id: string | number }>
      ? true | { listOf: Name }
      : Value extends { id: string | number }
        ? true | { type: Name }
        : true;
export type GraphShape = Record<
  string,
  { fields: Record<string, GraphField>; inputs?: GraphInputs; live?: true }
>;

/** Construct the reference targets in a generated graph module. */
export function defineGraph<
  Entities extends {
    [K in keyof Entities]: { __typename: K; id: string | number };
  },
>(
  name: string,
  version: 1,
  shape: GraphShape & {
    [K in keyof Entities]: {
      fields: {
        [Field in Exclude<keyof Entities[K], '__typename'>]: GraphFieldFor<
          NonNullable<Entities[K][Field]>,
          keyof Entities & string
        >;
      };
      inputs?: GraphInputs;
      live?: true;
    };
  },
): PublishedGraph<Entities> {
  if (!name || version !== 1) {
    throw new Error('fate: Unsupported graph contract.');
  }
  const graph: Graph = Object.create(null);
  for (const [type, { fields, inputs, live }] of Object.entries(shape)) {
    if (fields.id !== true) {
      throw new Error(`fate: Graph type '${type}' needs a stored id.`);
    }
    graph[type] = {
      fields: Object.create(null),
      [graphTarget]: { inputs, live: !!live, name },
      typeName: type,
    };
  }
  for (const [type, { fields }] of Object.entries(shape)) {
    for (const [key, field] of Object.entries(fields)) {
      if (field === true) {
        graph[type].fields[key] = true;
      } else {
        const target = graph['type' in field ? field.type : field.listOf];
        if (!target) {
          throw new Error(`fate: Unknown graph target for '${type}.${key}'.`);
        }
        graph[type].fields[key] = 'type' in field ? target : list(target);
      }
    }
  }
  return graph as PublishedGraph<Entities>;
}

export function isGraphTarget(view: DataView<AnyRecord>): view is Target {
  return graphTarget in view;
}

export function graphInputs(view: DataView<AnyRecord>, field: string) {
  const inputs = isGraphTarget(view) && view[graphTarget].inputs;
  return inputs && Object.hasOwn(inputs, field) ? inputs[field] : undefined;
}

export type Binding = {
  fetch: (request: Request, ctx: unknown) => Promise<Response>;
  live: boolean;
  maxIds: number;
  maxOperations: number;
};
const binding = Symbol('fate.graph');
export type BoundSource = SourceDefinition & { [binding]: Binding };

export const getBinding = (source: SourceDefinition) => (source as Partial<BoundSource>)[binding];

export function graphLive(source: BoundSource) {
  return source[binding].live && isGraphTarget(source.view) && source.view[graphTarget].live;
}

// Install sources on this server only. An adapter can back more than one host.
export function bindGraphs<Context, SourceContext>(
  graphs: GraphBindings<Context, ReadonlyArray<Graph>>,
  sources: {
    getSource: (view: DataView<AnyRecord>) => SourceDefinition;
    registry: SourceRegistry<SourceContext>;
  },
  limits: { maxIds: number; maxOperations: number },
) {
  const registry = new Map(sources.registry);
  const local = new Set(Array.from(registry.keys(), (source) => source.view.typeName));
  const byType = new Map<string, BoundSource>();
  const names = new Set<string>();
  const published = new Set<string>();
  for (const { byId, fetch, graph, live = false } of graphs) {
    const owner: Binding = { ...limits, fetch: (req, ctx) => fetch(req, ctx as Context), live };
    const name = Object.values(graph)[0]?.[graphTarget]?.name;
    if (!name || names.has(name)) {
      throw new Error(`fate: Missing or duplicate graph '${name}'.`);
    }
    names.add(name);
    for (const type of Object.keys(graph)) {
      if (published.has(type)) {
        throw new Error(`fate: Conflicting graph definitions for '${type}'.`);
      }
      published.add(type);
    }
    if (live && !byId.some((type) => graph[type]?.[graphTarget]?.live)) {
      throw new Error(`fate: Graph '${name}' has no native live lookups.`);
    }
    for (const type of byId) {
      const view = graph[type];
      if (!view || view[graphTarget]?.name !== name || view.typeName !== type) {
        throw new Error(`fate: Unknown lookup '${name}.${type}'.`);
      }
      if (local.has(type) || byType.has(type)) {
        throw new Error(`fate: Conflicting owner for '${type}'.`);
      }
      const source = { [binding]: owner, id: 'id', view };
      byType.set(type, source);
      registry.set(source, {});
    }
  }
  const getSource = (view: DataView<AnyRecord>) => {
    if (!isGraphTarget(view)) {
      return sources.getSource(view);
    }
    const source = byType.get(view.typeName);
    if (!source || source.view.fields !== view.fields) {
      throw new Error(`fate: Missing graph lookup for '${view.typeName}'.`);
    }
    return source;
  };
  // The next page or a deferred field reads its owner directly by ID.
  for (const { view } of byType.values()) {
    for (const field of Object.values(view.fields)) {
      if (isDataView(field)) {
        getSource(field);
      }
    }
  }
  return { byType, getSource, original: sources.registry, registry };
}

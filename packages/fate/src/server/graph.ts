import { type DataView, type DefinedDataView, isDataView, list } from '../data-view.ts';
import type { AnyRecord } from '../types.ts';
import type { SourceRegistry } from './executor.ts';
import type { SourceDefinition } from './source.ts';

// The generator can load the server through a different bundle.
export const graphTarget = Symbol.for('@nkzw/fate/graph-target');
export const serverViews = Symbol.for('@nkzw/fate/server-views');

type GraphInputs = Record<string, ReadonlyArray<string>>;
type Metadata = { inputs?: GraphInputs; live: boolean | 'void'; name: string };
type ForwardLiveStream = (
  request: Request,
  options: {
    authorize(topic: string): Promise<Response | void>;
    body: unknown;
    fetch(request: Request): Promise<Response>;
    maxOperationsPerControlRequest: number;
  },
) => Promise<Response>;
type Target = DataView<AnyRecord> & {
  readonly [graphTarget]: Metadata;
};

type Actions = Record<string, { entity: string; input: unknown; output: unknown }>;
const actions = Symbol.for('@nkzw/fate/graph-mutations');
type ActionNames<A extends Actions> = { api?: A; names: Record<keyof A, string> };

export type Graph = Record<string, Target> & { readonly [actions]?: ActionNames<Actions> };
export type GraphSpec = { graph: Graph; mutations?: ReadonlyArray<string> };
type PublishedActions<G> = G extends { readonly [actions]: ActionNames<infer A> } ? A : Actions;
type SelectedActions<S> = S extends { graph: infer G; mutations: ReadonlyArray<infer M> }
  ? Pick<PublishedActions<G>, M & keyof PublishedActions<G>>
  : never;
type Combine<T> = (T extends unknown ? (v: T) => void : never) extends (v: infer R) => void
  ? R
  : never;
export type GraphMutations<Specs extends ReadonlyArray<GraphSpec>> = Combine<
  SelectedActions<Specs[number]>
>;

export type GraphBindings<Context, Graphs extends ReadonlyArray<GraphSpec>> = {
  [K in keyof Graphs]: Graphs[K] & {
    /** Entity lookups that clients of this server may call independently. */
    byId: ReadonlyArray<keyof Graphs[K]['graph'] & string>;
    /** Deliver this native request as the current viewer to the configured owner. */
    fetch: (request: Request, ctx: Context) => Promise<Response>;
    /** Use true for native owners or forwardLiveStream from void/live for Void owners. */
    live?: boolean | ForwardLiveStream | undefined;
    mutations?: ReadonlyArray<keyof PublishedActions<Graphs[K]['graph']> & string>;
  };
};

type Targets<G> = G extends Graph ? G[keyof G & string] : never;
/** Infers the entity types available from a collection of graphs. */
export type GraphTypes<Graphs extends ReadonlyArray<Graph>> = {
  [T in Targets<Graphs[number]> as T['typeName']]: T extends GraphTarget<infer Item, string>
    ? Item
    : never;
};

/** A data view that another graph can reference by name. */
export type GraphTarget<Item extends AnyRecord, Name extends string> = DefinedDataView<
  Item,
  { [P in keyof Item]: true }
> & {
  readonly [graphTarget]: Metadata;
  typeName: Name;
};
/** The entities and API exposed by a graph to other servers. */
export type PublishedGraph<
  Entities extends Record<string, AnyRecord>,
  A extends Actions = Record<never, never>,
> = {
  [K in keyof Entities]: GraphTarget<Entities[K], K & string>;
} & { readonly [actions]: ActionNames<A> };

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
  { fields: Record<string, GraphField>; inputs?: GraphInputs; live?: true | 'void' }
>;

/** Construct the reference targets in a generated graph module. */
export function defineGraph<
  Entities extends {
    [K in keyof Entities]: { __typename: K; id: string | number };
  },
  A extends Actions = Record<never, never>,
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
      live?: true | 'void';
    };
  },
  mutations?: { [K in keyof A]: keyof Entities & string },
): PublishedGraph<Entities, A> {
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
      [graphTarget]: { inputs, live: live ?? false, name },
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
  if (mutations) {
    Object.defineProperty(graph, actions, { value: { names: mutations } });
  }
  return graph as PublishedGraph<Entities, A>;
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
  live: boolean | ForwardLiveStream;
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
  graphs: GraphBindings<Context, ReadonlyArray<GraphSpec>>,
  sources: {
    getSource: (view: DataView<AnyRecord>) => SourceDefinition;
    registry: SourceRegistry<SourceContext>;
  },
  limits: { maxIds: number; maxOperations: number },
) {
  const registry = new Map(sources.registry);
  const local = new Set(Array.from(registry.keys(), (source) => source.view.typeName));
  const byType = new Map<string, BoundSource>();
  const owners = new Map<string, Binding>();
  const writes = new Map<string, BoundSource>();
  const published = new Set<string>();
  for (const { byId, fetch, graph, live = false, mutations } of graphs) {
    const owner: Binding = { ...limits, fetch: (req, ctx) => fetch(req, ctx as Context), live };
    const name = Object.values(graph)[0]?.[graphTarget]?.name;
    if (!name || owners.has(name)) {
      throw new Error(`fate: Missing or duplicate graph '${name}'.`);
    }
    owners.set(name, owner);
    for (const type of Object.keys(graph)) {
      if (published.has(type)) {
        throw new Error(`fate: Conflicting graph definitions for '${type}'.`);
      }
      published.add(type);
    }
    if (live && !byId.some((type) => graph[type]?.[graphTarget]?.live)) {
      throw new Error(`fate: Graph '${name}' has no live lookups.`);
    }
    for (const type of byId) {
      const view = graph[type];
      if (!view || view[graphTarget]?.name !== name || view.typeName !== type) {
        throw new Error(`fate: Unknown lookup '${name}.${type}'.`);
      }
      const mode = view[graphTarget].live;
      if (live && mode && (mode === 'void') !== (typeof live === 'function')) {
        throw new Error(
          `fate: Use ${mode === 'void' ? 'forwardLiveStream from void/live' : 'live: true'} for graph '${name}'.`,
        );
      }
      if (local.has(type) || byType.has(type)) {
        throw new Error(`fate: Conflicting owner for '${type}'.`);
      }
      const source = { [binding]: owner, id: 'id', view };
      byType.set(type, source);
      registry.set(source, {});
    }
    for (const action of mutations ?? []) {
      const names = graph[actions]?.names;
      const source = names && Object.hasOwn(names, action) && byType.get(names[action]);
      if (!source || source[binding] !== owner || writes.has(action)) {
        throw new Error(`fate: Unknown, unbound or duplicate graph mutation '${action}'.`);
      }
      writes.set(action, source);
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
  return { byType, getSource, original: sources.registry, owners, registry, writes };
}

import { type DataView, type DefinedDataView, list } from '../data-view.ts';
import type { AnyRecord } from '../types.ts';

// The generator can load the server through a different bundle.
export const graphTarget = Symbol.for('@nkzw/fate/graph-target');
export const serverViews = Symbol.for('@nkzw/fate/server-views');

type Target = DataView<AnyRecord> & {
  readonly [graphTarget]: { live: boolean; name: string };
};

export type Graph = Record<string, Target>;
export type GraphBindings<Context, Graphs extends ReadonlyArray<Graph>> = {
  [K in keyof Graphs]: {
    /** Entity lookups that clients of this server may call independently. */
    byId: ReadonlyArray<keyof NoInfer<Graphs[K]> & string>;
    /** Deliver this native request as the current viewer to the configured owner. */
    fetch: (request: Request, ctx: Context) => Promise<Response>;
    graph: Graphs[K];
  };
};

export type GraphTypes<Graphs extends ReadonlyArray<Graph>> = {
  [T in Graphs[number][string] as T['typeName']]: T extends DefinedDataView<infer Item, unknown>
    ? Item
    : never;
};

export type PublishedGraph<Entities extends Record<string, AnyRecord>> = {
  [K in keyof Entities]: Target & { typeName: K & string } & DefinedDataView<
      Entities[K],
      { [P in keyof Entities[K]]: true }
    >;
};

export type GraphField = true | { type: string } | { listOf: string };
export type GraphShape = Record<string, { fields: Record<string, GraphField>; live?: true }>;

/** Construct the reference targets in a generated graph module. */
export function defineGraph<Entities extends Record<string, AnyRecord>>(
  name: string,
  version: 1,
  shape: GraphShape & Record<keyof Entities, GraphShape[string]>,
): PublishedGraph<Entities> {
  if (!name || version !== 1) {
    throw new Error('fate: Unsupported graph contract.');
  }
  const graph: Graph = Object.create(null);
  for (const [type, { fields, live }] of Object.entries(shape)) {
    if (fields.id !== true) {
      throw new Error(`fate: Graph type '${type}' needs a stored id.`);
    }
    graph[type] = {
      fields: Object.create(null),
      [graphTarget]: { live: !!live, name },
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

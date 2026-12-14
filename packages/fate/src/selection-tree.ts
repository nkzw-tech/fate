import { isRecord } from './record.ts';
import type { AnyRecord } from './types.ts';

export type SelectionTree = Map<string, SelectionTree>;

export function addSelectionPath(tree: SelectionTree, parts: ReadonlyArray<string>) {
  for (const field of parts) {
    let child = tree.get(field);
    if (!child) {
      child = new Map();
      tree.set(field, child);
    }
    tree = child;
  }
}

export function compileSelectionTree(paths: Iterable<string>): SelectionTree {
  const tree: SelectionTree = new Map();
  for (const path of paths) {
    addSelectionPath(tree, path.split('.'));
  }
  return tree;
}

// Array elements keep their parent's selection. Connection nodes have a
// separate '*' boundary but their fields still use the parent's paths.
export function projectChildren(
  value: unknown,
  tree: SelectionTree,
  project: (value: unknown, tree: SelectionTree, field?: string) => unknown,
  sourceField?: (field: string) => string,
) {
  if (!tree.size) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => project(item, tree));
  }
  if (!isRecord(value)) {
    return value;
  }
  // Some transports omit pagination. In that case, prefer selected fields
  // on the record itself over interpreting an arbitrary items array as edges.
  if (
    Array.isArray(value.items) &&
    (isRecord(value.pagination) ||
      ![...tree.keys()].some((key) => Object.hasOwn(value, sourceField?.(key) ?? key)))
  ) {
    return {
      ...value,
      items: value.items.map((entry) =>
        isRecord(entry) ? { ...entry, node: project(entry.node, tree, '*') } : entry,
      ),
    };
  }
  const result: AnyRecord = sourceField ? { __proto__: null, ...value } : { ...value };
  for (const [field, child] of tree) {
    const source = sourceField?.(field) ?? field;
    if (Object.hasOwn(value, source)) {
      if (field !== source) {
        delete result[source];
      }
      result[field] = project(value[source], child, field);
    }
  }
  return result;
}

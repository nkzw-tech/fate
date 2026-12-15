import type { MemoField, ResolverField } from '../data-view.ts';
import type { AnyRecord } from '../types.ts';
import type { ViewPlanNode } from './dataView.ts';

export type FieldBatch<Context> = Array<
  [string, ResolverField<AnyRecord, unknown, Context> | MemoField<AnyRecord, unknown, Context>]
>;

// A memo selecting itself reads the stored value. Other selected resolvers
// and memos provide their own values and need no column of the same name.
export function selectedSibling<Context>(
  node: ViewPlanNode<Context>,
  field: string,
  dependency: string,
) {
  return dependency === field
    ? undefined
    : (node.computeds.get(dependency) ?? node.resolvers.get(dependency));
}

// Plan once per selection, including when a list resolves many records.
// Resolvers run first. A memo can select its own stored column or depend on
// another selected memo, regardless of the order in the client selection.
export function fieldBatches<Context>(node: ViewPlanNode<Context>) {
  const batches: Array<FieldBatch<Context>> = [];
  if (node.resolvers.size) {
    batches.push([...node.resolvers]);
  }
  const first = batches.length;
  if (node.computeds.size < 2) {
    if (node.computeds.size) {
      batches.push([...node.computeds]);
    }
    return batches;
  }
  const levels = new Map<string, number>();
  const level = (field: string): number => {
    const known = levels.get(field);
    if (known === -1) {
      throw new Error(`fate: Circular memo dependency on '${field}'.`);
    }
    if (known !== undefined) {
      return known;
    }
    levels.set(field, -1);
    let index = first;
    const { select } = node.computeds.get(field)!;
    for (const selection of Object.values(select ?? {})) {
      if (selection.kind === 'field') {
        const dependency = selection.path.split('.', 1)[0];
        if (selectedSibling(node, field, dependency)?.kind === 'computed') {
          index = Math.max(index, level(dependency) + 1);
        }
      }
    }
    levels.set(field, index);
    return index;
  };
  for (const entry of node.computeds) {
    (batches[level(entry[0])] ??= []).push(entry);
  }
  return batches;
}

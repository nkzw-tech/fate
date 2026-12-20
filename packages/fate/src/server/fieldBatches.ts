import type { FieldSelection, MemoField, ResolverField } from '../data-view.ts';
import type { AnyRecord } from '../types.ts';
import type { ViewPlanNode } from './dataView.ts';

export type MemoInput = {
  children?: FieldSelection['children'];
  kind: 'count' | 'stored' | 'resolved';
  name: string;
  path: Array<string>;
};

export type FieldBatch<Context> = Array<
  [
    string,
    ResolverField<AnyRecord, unknown, Context> | MemoField<AnyRecord, unknown, Context>,
    Array<MemoInput>,
  ]
>;

// Planning visits dependencies before their consumers. Compile the reads and
// group independent fields once for every row that uses this plan.
export function fieldBatches<Context>(node: ViewPlanNode<Context>) {
  const batches: Array<FieldBatch<Context>> = [];
  if (node.resolvers.size) {
    const resolvers: FieldBatch<Context> = [];
    for (const [field, resolver] of node.resolvers) {
      resolvers.push([field, resolver, []]);
    }
    batches.push(resolvers);
  }
  const first = batches.length;
  const levels = new Map<string, number>();
  for (const [field, computed] of node.computeds) {
    let level = first;
    const inputs: Array<MemoInput> = [];
    for (const [name, selection] of Object.entries(computed.select ?? {})) {
      if (selection.kind === 'count') {
        inputs.push({ kind: 'count', name, path: ['_count', selection.relation] });
        continue;
      }
      const path = selection.path.split('.');
      const key = path[0];
      // Every other input goes through the plan, including stored fields.
      const stored = key === field;
      inputs.push({
        children: selection.children,
        kind: stored ? 'stored' : 'resolved',
        name,
        path,
      });
      if (!stored && levels.has(key)) {
        level = Math.max(level, levels.get(key)! + 1);
      }
    }
    levels.set(field, level);
    (batches[level] ??= []).push([field, computed, inputs]);
  }
  return batches;
}

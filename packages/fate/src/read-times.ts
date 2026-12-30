import { childMask, coversField, coverageTree, type CoverageField } from './coverage-tree.ts';
import type { FieldMask } from './mask.ts';
import { getNodeRefId, isNodeRef } from './node-ref.ts';
import { parseEntityId } from './ref.ts';
import type { SelectionPlan } from './selection.ts';
import type { List, Store, StoreHydrationState } from './store.ts';
import type { EntityId } from './types.ts';

const covered = (node: CoverageField, mask: FieldMask): boolean => {
  const child = childMask(mask, node.key);
  return (
    coversField(child) ||
    !!(child && node.children && node.children.fields.every((field) => covered(field, child)))
  );
};

// Lists can change identity without replacing the pages they contain.
export class ReadTimes {
  private readonly pages = new WeakMap<List, number>();

  constructor(public common: number | undefined) {}

  inherit(from: List, to: List) {
    if (!this.pages.has(to)) {
      this.copy(from, to);
    }
  }

  copy(from: List, to: List) {
    const at = this.pages.get(from);
    if (at !== undefined) {
      this.pages.set(to, at);
    }
  }

  page(previous: List | undefined, next: List, at: number) {
    this.pages.set(next, previous ? Math.min(at, this.pages.get(previous) ?? 0) : at);
  }

  // Send one conservative bound for the snapshot, not metadata for each row.
  snapshot(
    store: Store,
    state: StoreHydrationState,
    client: { isClientOwnedType(type: string): boolean; isClientStateList(key: string): boolean },
  ) {
    if (this.common !== undefined) {
      return this.common;
    }
    let at = Infinity;
    for (const [id] of state.coverage) {
      const time = store.coverageMask(id)?.readAt;
      if (time === undefined && client.isClientOwnedType(parseEntityId(id).type)) {
        continue;
      }
      at = Math.min(at, time ?? 0);
    }
    for (const [key, list] of state.lists) {
      const time = this.pages.get(list);
      if (time === undefined && client.isClientStateList(key)) {
        continue;
      }
      at = Math.min(at, time ?? 0);
    }
    return at === Infinity ? undefined : at;
  }

  since(store: Store, root: EntityId | List, paths: ReadonlySet<string>, plan: SelectionPlan) {
    if (this.common !== undefined) {
      return this.common;
    }
    const fields = coverageTree(paths, plan);
    let visited: Map<ReadonlyArray<CoverageField>, Set<EntityId>> | undefined;

    const flat = !fields.some((node) => node.children);
    let at = Infinity;
    const follow = (value: unknown, nodes: ReadonlyArray<CoverageField>) => {
      if (isNodeRef(value)) {
        visit(getNodeRefId(value), nodes);
      } else if (Array.isArray(value)) {
        for (const row of value) {
          follow(row, nodes);
        }
      } else if (value && typeof value === 'object') {
        for (const node of nodes) {
          if (node.children) {
            follow((value as Record<string, unknown>)[node.key], node.children.fields);
          }
        }
      }
    };
    const visit = (id: EntityId, nodes: ReadonlyArray<CoverageField>) => {
      if (!at) {
        return;
      }
      // The same linked record can appear under many parents. Only descend
      // once per selection, without allocating a set for flat rows.
      if (nodes !== fields && nodes.some((node) => node.children)) {
        let seen = visited?.get(nodes);
        if (seen?.has(id)) {
          return;
        }
        if (!seen) {
          seen = new Set();
          (visited ??= new Map()).set(nodes, seen);
        }
        seen.add(id);
      }
      const mask = store.confirmedMask(id);
      const latest = mask?.latest;
      if (!latest && flat) {
        at = Math.min(at, mask?.readAt ?? 0);
        return;
      }
      let time = latest?.readAt ?? mask?.readAt ?? 0;
      for (const node of nodes) {
        if (node.condition !== undefined && node.condition !== parseEntityId(id).type) {
          continue;
        }
        if (latest && node.key !== '__typename' && !covered(node, latest)) {
          time = mask?.readAt ?? 0;
        }
        if (node.children) {
          const value = store.confirmedRecord(id)?.[node.key];
          if (Array.isArray(value)) {
            const list = store.confirmedRelationList(id, node.name, plan.args.get(node.path)?.hash);
            if (list) {
              at = Math.min(at, this.pages.get(list) ?? 0);
            }
          }
          follow(value, node.children.fields);
        }
      }
      at = Math.min(at, time);
    };
    if (typeof root === 'string') {
      visit(root, fields);
    } else {
      at = this.pages.get(root) ?? 0;
      for (const id of store.getListReferencedEntityIds(root)) {
        if (!at) {
          break;
        }
        visit(id, fields);
      }
    }
    return at === Infinity ? undefined : at;
  }
}

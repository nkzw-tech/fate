import { schemaField, typeCondition } from '../alias.ts';
import {
  isDataView,
  isOwnerList,
  isReference,
  type DataView,
  type ListViews,
} from '../data-view.ts';
import {
  FateRequestError,
  type FateLiveControlOperation,
  type FateOperation,
} from '../protocol.ts';
import type { AnyRecord, SelectionArgs } from '../types.ts';
import { connectionWindow, isPaginated, pageArgs, requestedPageSize } from './connection.ts';
import { visitMemoInputs, isComputedField, type Ancestors } from './dataView.ts';
import { getScopedArgs } from './queryArgs.ts';

export type ComplexityLimits = {
  /** Total selected fields across the batch, including operation roots. */
  breadth?: number;
  /** Estimated field resolutions across the batch, weighted by page sizes and ID counts. */
  complexity?: number;
  /** Longest selected path, including its operation root. */
  depth?: number;
};

type Operation = FateOperation | Exclude<FateLiveControlOperation, { kind: 'unsubscribe' }>;
type View = DataView<AnyRecord>;
type Root = {
  defaultSize?: number;
  fallback?: View;
  members?: Set<View>;
  view?: View | { views: ListViews };
};

// Remember the weight and schema at each shared prefix as we check it. No
// recursion over client paths or materialization of a rejected selection.
type Selection = {
  children?: Map<string, Selection>;
  computedId?: true;
  implicit?: true;
  list?: true;
  members?: Map<View, Selection>;
  memos?: Array<View>;
  views?: [View] | Set<View>;
  weight: number;
};

// Only mixed lists and live selections with distinct node types need a set.
function addView(node: Selection, view: View) {
  const current = node.views;
  if (!current) {
    node.views = [view];
  } else if (!Array.isArray(current)) {
    current.add(view);
  } else if (current[0] !== view) {
    node.views = new Set([current[0], view]);
  }
}

// A dependency belongs to the memo's declaring view. Other members of a
// union can define an unrelated field (or memo) with the same name.
function memberSelection(node: Selection, view: View) {
  if (!node.views || Array.isArray(node.views) || node.views.size === 1) {
    return node;
  }
  const members = (node.members ??= new Map<View, Selection>());
  let member = members.get(view);
  if (!member) {
    member = { views: [view], weight: node.weight };
    members.set(view, member);
  }
  return member;
}

function childSelection(
  parent: Selection,
  key: string,
  args?: AnyRecord,
  maxPageSize?: number,
): Selection {
  const child: Selection = { weight: parent.weight };
  if (!parent.views) {
    return child;
  }

  const name = schemaField(key);
  const condition = typeCondition(key);
  // A shared field on a mixed list may be a list on only some members.
  let size = 1;
  for (const view of parent.views) {
    if (condition && condition !== view.typeName) {
      continue;
    }
    const field = view.fields[name];
    if (field === true) {
      continue;
    }
    if (isComputedField(field)) {
      (child.memos ??= []).push(view);
      continue;
    }
    if (isOwnerList(field)) {
      for (const member of Object.values(field.views)) {
        addView(child, member);
      }
    } else if (isReference(field)) {
      addView(child, field.view);
      continue;
    } else if (isDataView(field)) {
      addView(child, field);
      if (field.kind === 'list' && isComputedField(field.fields.id)) {
        child.computedId = true;
      }
    } else {
      continue;
    }
    if (field.kind === 'list') {
      child.list = true;
      // Owner lists always page. Unbounded relations use a ten-row estimate.
      const paged = 'views' in field || isPaginated(args, maxPageSize);
      size = Math.max(size, paged ? (requestedPageSize(args, 20, maxPageSize) ?? 20) : 10);
    }
  }
  child.weight *= size;
  return child;
}

type Budget = {
  charge: ((weight: number, implicit?: boolean) => void) | undefined;
  depth: number;
  reject: () => never;
};

// The same schema walk prices operations and checks mutation result windows.
// Only normalize defaults when actually executing a write, never on replay.
function walkSelection(
  root: Selection,
  { select, selectionArgs }: Operation,
  maxPageSize?: number,
  budget?: Budget,
) {
  let normalized: SelectionArgs | undefined;
  let chain: Ancestors | undefined;
  const visit = (path: string, node = root, start = 0, implicit = false) => {
    let level = 1;
    while (true) {
      if (budget && !implicit && ++level > budget.depth) {
        budget.reject();
      }
      const end = path.indexOf('.', start);
      if (!budget || budget.charge) {
        const key = end < 0 ? path.slice(start) : path.slice(start, end);
        const children = (node.children ??= new Map<string, Selection>());
        let child = children.get(key);
        if (!child) {
          const prefix = end < 0 || (budget && !selectionArgs) ? path : path.slice(0, end);
          const args = selectionArgs && getScopedArgs(selectionArgs, prefix);
          child = childSelection(node, key, args, maxPageSize);
          if (budget?.charge) {
            budget.charge(child.weight, implicit);
            if (implicit) {
              child.implicit = true;
            }
          } else if (child.list) {
            const bounded = pageArgs(args, connectionWindow(args, 20, maxPageSize));
            if (bounded !== args) {
              normalized ??= { ...selectionArgs };
              normalized[prefix] = bounded;
            }
          }
          children.set(key, child);
          // A memo reads its dependencies even when the client only selects
          // its result. Share the same windows and charges as explicit fields.
          if (child.memos) {
            const name = schemaField(key);
            for (const view of child.memos) {
              const field = view.fields[name];
              if (isComputedField(field)) {
                visitMemoInputs((chain ??= []), view, name, field, (dep) =>
                  visit(path.slice(0, start) + dep, memberSelection(node, view), start, true),
                );
              }
            }
          }
          if (child.computedId) {
            const parent = end < 0 ? path : path.slice(0, end);
            visit(parent + '.id', child, parent.length + 1, true);
          }
        } else if (child.implicit && !implicit) {
          // Only explicit fields count towards the client's breadth limit.
          child.implicit = undefined;
          budget?.charge?.(0);
        }
        node = child;
      }
      if (end < 0 || (!budget && !node.views)) {
        break;
      }
      start = end + 1;
    }
  };
  if (root.views) {
    for (const view of root.views) {
      if (isComputedField(view.fields.id)) {
        visit('id', root, 0, true);
        break;
      }
    }
  }
  for (const path of select) {
    visit(path);
  }
  return normalized ?? selectionArgs;
}

export function mutationSelectionArgs(
  operation: FateOperation,
  views: Set<View>,
  maxPageSize: number,
) {
  return walkSelection({ views, weight: 1 }, operation, maxPageSize);
}

export function createComplexityCheck(
  { breadth = Infinity, complexity = Infinity, depth = Infinity }: ComplexityLimits,
  maxPageSize: number | undefined,
  rootFor: (operation: Operation) => Root,
) {
  const countFields = breadth !== Infinity || complexity !== Infinity;
  return (operations: ReadonlyArray<FateOperation | FateLiveControlOperation>, status = 400) => {
    let fields = breadth;
    let remaining = complexity;
    const reject = () => {
      throw new FateRequestError('BAD_REQUEST', 'Invalid fate request.', { status });
    };
    const charge = (weight: number, implicit = false) => {
      remaining -= weight;
      if ((!implicit && --fields < 0) || remaining < 0) {
        reject();
      }
    };
    const budget = { charge: countFields ? charge : undefined, depth, reject };
    for (const operation of operations) {
      if (operation.kind === 'unsubscribe') {
        continue;
      }
      const root: Selection = { weight: 1 };
      if (complexity !== Infinity) {
        const { defaultSize, fallback, members, view } = rootFor(operation);
        root.views = members;
        if (view) {
          root.views = 'views' in view ? new Set(Object.values(view.views)) : [view];
        }
        if (fallback) {
          addView(root, fallback);
        }
        if (operation.kind === 'list') {
          root.weight = Math.max(
            1,
            requestedPageSize(operation.args, defaultSize, maxPageSize) ?? 20,
          );
        } else if (operation.kind === 'byId') {
          root.weight = Math.max(1, operation.ids!.length);
        }
      }
      charge(root.weight);
      walkSelection(root, operation, maxPageSize, budget);
    }
  };
}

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
import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';
import { isPaginated, requestedPageSize } from './connection.ts';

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
type Root = { defaultSize?: number; fallback?: View; view?: View | { views: ListViews } };

// Remember the weight and schema at each shared prefix as we check it. No
// recursion or materialization of the rest of a rejected selection.
type Selection = {
  args?: AnyRecord;
  children?: Map<string, Selection>;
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

function childSelection(parent: Selection, key: string, maxPageSize?: number): Selection {
  const value = parent.args?.[key];
  const args = isRecord(value) ? value : undefined;
  const child: Selection = { args, weight: parent.weight };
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
    if (isOwnerList(field)) {
      for (const member of Object.values(field.views)) {
        addView(child, member);
      }
    } else if (isReference(field)) {
      addView(child, field.view);
      continue;
    } else if (isDataView(field)) {
      addView(child, field);
    } else {
      continue;
    }
    if (field.kind === 'list') {
      // Owner lists always page. Unbounded relations use a ten-row estimate.
      const paged = 'views' in field || isPaginated(args, maxPageSize);
      size = Math.max(size, paged ? (requestedPageSize(args, 20, maxPageSize) ?? 20) : 10);
    }
  }
  child.weight *= size;
  return child;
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
    const charge = (weight: number) => {
      remaining -= weight;
      if (--fields < 0 || remaining < 0) {
        reject();
      }
    };
    for (const operation of operations) {
      if (operation.kind === 'unsubscribe') {
        continue;
      }
      const root: Selection = { weight: 1 };
      if (complexity !== Infinity) {
        const { defaultSize, fallback, view } = rootFor(operation);
        const args =
          operation.kind === 'subscribeConnection'
            ? operation.selectionArgs
            : operation.kind === 'mutation'
              ? undefined
              : operation.args;
        root.args = args;
        if (view) {
          root.views = 'views' in view ? new Set(Object.values(view.views)) : [view];
        }
        if (fallback) {
          addView(root, fallback);
        }
        if (operation.kind === 'list') {
          root.weight = Math.max(1, requestedPageSize(args, defaultSize, maxPageSize) ?? 20);
        } else if (operation.kind === 'byId') {
          root.weight = Math.max(1, operation.ids!.length);
        }
      }
      charge(root.weight);
      for (const path of operation.select) {
        let node = root;
        let level = 1;
        let start = 0;
        while (true) {
          if (++level > depth) {
            reject();
          }
          const end = path.indexOf('.', start);
          if (countFields) {
            const key = end < 0 ? path.slice(start) : path.slice(start, end);
            const children = (node.children ??= new Map<string, Selection>());
            let child = children.get(key);
            if (!child) {
              child = childSelection(node, key, maxPageSize);
              charge(child.weight);
              children.set(key, child);
            }
            node = child;
          }
          if (end < 0) {
            break;
          }
          start = end + 1;
        }
      }
    }
  };
}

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
  views?: Set<View>;
  weight: number;
};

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
    if (isOwnerList(field)) {
      for (const member of Object.values(field.views)) {
        (child.views ??= new Set()).add(member);
      }
    } else if (isReference(field)) {
      (child.views ??= new Set()).add(field.view);
      continue;
    } else if (isDataView(field)) {
      (child.views ??= new Set()).add(field);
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
          root.views = new Set('views' in view ? Object.values(view.views) : [view]);
        }
        if (fallback) {
          (root.views ??= new Set()).add(fallback);
        }
        if (operation.kind === 'list') {
          root.weight = Math.max(1, requestedPageSize(args, defaultSize, maxPageSize) ?? 20);
        } else if (operation.kind === 'byId') {
          root.weight = Math.max(1, operation.ids!.length);
        }
      }
      charge(root.weight);
      for (const path of operation.select) {
        const parts = path.split('.');
        if (parts.length >= depth) {
          reject();
        }
        if (breadth === Infinity && complexity === Infinity) {
          continue;
        }
        let node = root;
        for (const key of parts) {
          const children = (node.children ??= new Map<string, Selection>());
          let child = children.get(key);
          if (!child) {
            child = childSelection(node, key, maxPageSize);
            charge(child.weight);
            children.set(key, child);
          }
          node = child;
        }
      }
    }
  };
}

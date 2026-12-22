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
import { visitMemoInputs, isComputedField, isResolverField, type Ancestors } from './dataView.ts';
import { graphInputs, isGraphTarget } from './graph.ts';
import { getScopedArgs, prepareFieldArgs, type FieldSchemas } from './queryArgs.ts';

export type ComplexityLimits = {
  /** Total selected fields across the batch, including operation roots. */
  breadth?: number;
  /** Estimated field resolutions across the batch, weighted by page sizes and ID counts. */
  complexity?: number;
  /** Longest selected path, including its operation root. */
  depth?: number;
};

export type Operation = FateOperation | Exclude<FateLiveControlOperation, { kind: 'unsubscribe' }>;
type View = DataView<AnyRecord>;
export type Root = {
  defaultSize?: number;
  fallback?: View;
  members?: Set<View>;
  view?: View | { views: ListViews };
};

// Remember the weight and schema at each shared prefix as we check it. No
// recursion over client paths or materialization of a rejected selection.
type Selection = {
  charges?: Map<string, number>;
  children?: Map<string, Selection>;
  computedId?: true;
  computeds?: Array<View>;
  implicit?: true;
  list?: true;
  members?: Map<View, Selection>;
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

function hasMembers({ views }: Selection) {
  return views && !Array.isArray(views) && views.size > 1;
}

// A dependency belongs to the memo's declaring view. Other members of a
// union can define an unrelated field (or memo) with the same name.
function memberSelection(node: Selection, view: View) {
  if (!hasMembers(node)) {
    return node;
  }
  const members = (node.members ??= new Map<View, Selection>());
  let member = members.get(view);
  if (!member) {
    member = { charges: node.charges, views: [view], weight: node.weight };
    members.set(view, member);
  }
  return member;
}

function childSelection(
  parent: Selection,
  key: string,
  args?: AnyRecord,
  maxPageSize?: number,
  includeResolvers = false,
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
    if (isComputedField(field) || (includeResolvers && isResolverField(field))) {
      (child.computeds ??= []).push(view);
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
      if (
        field.kind === 'list' &&
        (isComputedField(field.fields.id) || (includeResolvers && isResolverField(field.fields.id)))
      ) {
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
  { select, selectionArgs }: Pick<Operation, 'select' | 'selectionArgs'>,
  {
    budget,
    fields,
    inputs,
    maxPageSize,
  }: {
    budget?: Budget;
    fields?: Map<string, FieldSchemas>;
    inputs?: Set<string>;
    maxPageSize?: number;
  },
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
          if (budget && !node.charges && hasMembers(node)) {
            node.charges = new Map();
          }
          const prefix =
            end < 0 || (budget && !selectionArgs && !node.charges) ? path : path.slice(0, end);
          const args = selectionArgs && getScopedArgs(selectionArgs, prefix);
          child = childSelection(node, key, args, maxPageSize, !!fields || !!inputs);
          if (inputs && implicit) {
            if (child.computeds || child.views) {
              inputs.add(prefix);
            }
            // The owner runs these resolvers. Their inputs still need independent
            // argument slots when a sibling alias selects the same field.
            if (node.views) {
              for (const view of node.views) {
                if (isGraphTarget(view)) {
                  inputs.add(prefix);
                  const deps = graphInputs(view, schemaField(key));
                  if (deps) {
                    for (const dep of deps) {
                      inputs.add(path.slice(0, start) + dep);
                    }
                  }
                }
              }
            }
          }
          if (budget?.charge) {
            // Members share a page, so a common path costs at most its
            // heaviest branch. Traverse each member's schema independently.
            if (node.charges) {
              child.charges = node.charges;
              const previous = node.charges.get(prefix) ?? 0;
              const weight = Math.max(previous, child.weight);
              budget.charge(weight - previous, implicit);
              node.charges.set(prefix, weight);
            } else {
              budget.charge(child.weight, implicit);
            }
            if (implicit) {
              child.implicit = true;
            }
          } else if (child.list && maxPageSize !== undefined) {
            const bounded = pageArgs(args, connectionWindow(args, 20, maxPageSize));
            if (bounded !== args) {
              normalized ??= { ...selectionArgs };
              normalized[prefix] = bounded;
            }
          }
          children.set(key, child);
          if (child.computedId) {
            const parent = end < 0 ? path : path.slice(0, end);
            visit(parent + '.id', child, parent.length + 1, true);
          }
        } else if (child.implicit && !implicit) {
          // Only explicit fields count towards the client's breadth limit.
          child.implicit = undefined;
          budget?.charge?.(0);
        }
        // A scalar on one member can be a relationship on another. Only
        // run it for an explicit leaf or a memo reading through its value.
        if (child.computeds && (implicit || end < 0)) {
          const views = child.computeds;
          child.computeds = undefined;
          const name = schemaField(key);
          for (const view of views) {
            const field = view.fields[name];
            if (
              fields &&
              (isComputedField(field) || isResolverField(field)) &&
              field.args !== undefined
            ) {
              const key = end < 0 ? path : path.slice(0, end);
              let schemas = fields.get(key);
              if (!schemas) {
                fields.set(key, (schemas = new Map()));
              }
              schemas.set(view.fields, field.args);
            }
            if (isComputedField(field)) {
              visitMemoInputs((chain ??= []), view, name, field, (dep) =>
                visit(path.slice(0, start) + dep, memberSelection(node, view), start, true),
              );
            }
          }
        }
        node = child;
      }
      if (end < 0 || (!budget && !node.views)) {
        break;
      }
      start = end + 1;
    }
  };
  if (!inputs && root.views) {
    for (const view of root.views) {
      if (isComputedField(view.fields.id) || (fields && isResolverField(view.fields.id))) {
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

// Aliased mixed-list reads reserve the same inputs that the source plan uses.
export function memoInputs(view: View, name: string) {
  const inputs = new Set<string>();
  walkSelection({ views: [view], weight: 1 }, { select: [name] }, { inputs });
  return inputs;
}

function rootSelection({ fallback, members, view }: Root): Selection {
  const root: Selection = { views: members, weight: 1 };
  if (view) {
    root.views = 'views' in view ? new Set(Object.values(view.views)) : [view];
  }
  if (fallback) {
    addView(root, fallback);
  }
  return root;
}

// Share the dependency walk with mutation result pagination. Defer validation
// until after complexity checks and, for durable writes, receipt lookup.
export function prepareSelectionArgs(
  operation: Operation,
  root: Root,
  validate: boolean,
  maxPageSize?: number,
) {
  const fields = validate ? new Map<string, FieldSchemas>() : undefined;
  const args = walkSelection(rootSelection(root), operation, { fields, maxPageSize });
  return fields?.size ? prepareFieldArgs(args, fields) : args;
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
      const definition = complexity !== Infinity ? rootFor(operation) : undefined;
      const root: Selection = definition ? rootSelection(definition) : { weight: 1 };
      if (definition) {
        const { defaultSize } = definition;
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
      walkSelection(root, operation, { budget, maxPageSize });
    }
  };
}

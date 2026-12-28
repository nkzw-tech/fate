import {
  publicFieldName,
  responseField,
  schemaField,
  fieldAppliesTo,
  typeCondition,
} from './alias.ts';
import type { FieldError, BoundaryMode, BoundaryValue } from './error-boundary.ts';
import { getFieldKey, getStoragePath } from './field-key.ts';
import { getListEntries, getListWindow, nestedWindowKey } from './list.ts';
import { isNodeRef, getNodeRefId } from './node-ref.ts';
import { isRecord, setRecordValue } from './record.ts';
import {
  compileSelectionTree,
  mergeSelections,
  projectChildren,
  type SelectionTree,
} from './selection-tree.ts';
import type { SelectionPlan } from './selection.ts';
import { getListKey, type Store } from './store.ts';
import type { AnyRecord, EntityId } from './types.ts';
import type { ViewCoverageBuilder } from './view-coverage.ts';

const Failure = Symbol('fate.fieldFailure');

/** A normalized failure occupies the same slot as a value, so ordinary writes,
 * invalidation, optimistic rollback and collection share its lifetime. */
export const isFieldFailure = (value: unknown): value is FieldFailure =>
  value instanceof Error && Failure in value;
export class FieldFailure extends Error {
  readonly [Failure] = true;
  constructor(readonly errors: ReadonlyArray<FieldError>) {
    super(errors[0].message);
  }
}

// Value roots and embedded objects are stored as a single cache value.
export function findFieldFailure(value: unknown, seen?: Set<object>): FieldFailure | undefined {
  if (!value || typeof value !== 'object' || seen?.has(value)) {
    return;
  }
  if (isFieldFailure(value)) {
    return value;
  }
  (seen ??= new Set()).add(value);
  for (const child of Object.values(value)) {
    const failure = findFieldFailure(child, seen);
    if (failure) {
      return failure;
    }
  }
}

export const fieldResult = <T>(
  mode: BoundaryMode,
  value: T,
  errors?: ReadonlyArray<FieldError>,
): BoundaryValue<T, BoundaryMode> =>
  mode === 'null'
    ? errors?.length
      ? null
      : value
    : errors?.length
      ? { errors, ok: false }
      : { ok: true, value };

export const isFieldError = (value: unknown): value is FieldError =>
  isRecord(value) &&
  typeof value.message === 'string' &&
  (value.code === undefined || typeof value.code === 'string') &&
  Array.isArray(value.path) &&
  value.path.length > 0 &&
  value.path.every((part) => typeof part === 'string' || (Number.isSafeInteger(part) && part >= 0));

type FieldResolver = (key: string, edge: boolean) => string | undefined;
type PartialResponse = {
  committed?: boolean;
  data: unknown;
  errors: ReadonlyArray<FieldError>;
  fieldResolver?: () => FieldResolver;
  transform?: (data: unknown) => unknown;
};
export const publicFieldError = ({ code, message, path }: FieldError) => ({
  ...(code !== undefined && { code }),
  message,
  path: path.map((key) => (typeof key === 'string' ? responseField(key) : key)),
});

const partials = new WeakMap<Error, PartialResponse>();
export const getPartial = (error: unknown) =>
  error instanceof Error ? partials.get(error) : undefined;
export const partialError = (error: Error, response: PartialResponse) => {
  partials.set(error, response);
  return error;
};

export function boundaryFor(
  path: string,
  boundaries: SelectionPlan['boundaries'] | ReadonlySet<string>,
) {
  if (!boundaries) {
    return;
  }
  let current = path;
  while (current) {
    if (boundaries.has(current)) {
      return current;
    }
    const dot = current.lastIndexOf('.');
    if (dot === -1) {
      break;
    }
    current = current.slice(0, dot);
    if (boundaries.has(current + '.*')) {
      return current + '.*';
    }
  }
  return boundaries.has('*') ? '*' : undefined;
}

// A non-null error can propagate through several parents. Validate the
// entire reported path even when only its first few fields survived.
function selectedPath(
  plan: SelectionPlan,
  path: FieldError['path'],
  error: ReturnType<typeof publicFieldError>,
  resolve?: FieldResolver,
  shared?: ReadonlySet<string>,
) {
  const covered: Array<boolean | undefined> = [];
  let prefix = '';
  for (let i = 0; i < path.length; i++) {
    const key = path[i];
    if (typeof key === 'number') {
      continue;
    }
    const edge =
      (key === 'edges' || key === 'items') &&
      typeof path[i + 1] === 'number' &&
      path[i + 2] === 'node';
    const resolved = resolve ? resolve(key, edge) : edge ? undefined : key;
    if (resolved === undefined) {
      i += 2;
      continue;
    }
    let field;
    for (const selected of plan.paths) {
      if (!selected.startsWith(prefix)) {
        continue;
      }
      const segment = selected.slice(prefix.length).split('.', 1)[0];
      if (segment === resolved || responseField(segment) === resolved) {
        field = segment;
        break;
      }
    }
    if (!field || schemaField(field) === 'id' || schemaField(field) === '__typename') {
      throw Error('Unselected field.');
    }
    error.path[i] = publicFieldName(field);
    const name = prefix + field;
    covered[i] = Boolean(
      boundaryFor(name, plan.boundaries) ||
      (shared && boundaryFor(getStoragePath(name, plan), shared)),
    );
    prefix = name + '.';
  }
  return covered;
}

// Clone only branches leading to failed slots. Raw error payloads may be
// frozen and must remain intact for strict consumers of the same operation.
function mark(
  value: unknown,
  path: FieldError['path'],
  index: number,
  error: ReturnType<typeof publicFieldError>,
  fields: ReturnType<typeof selectedPath> | undefined,
): AnyRecord | Array<unknown> | null {
  const key = path[index];
  if (Array.isArray(value)) {
    if (typeof key !== 'number' || !Object.hasOwn(value, key)) {
      throw Error('Missing list item.');
    }
    const item = value[key] === null ? null : mark(value[key], path, index + 1, error, fields);
    if (item === null) {
      return null;
    }
    const copy = value.slice();
    copy[key] = item;
    return copy;
  }
  if (!isRecord(value) || typeof key !== 'string' || !Object.hasOwn(value, key)) {
    throw Error('Missing field.');
  }
  const child = value[key];
  if (child !== null && !isFieldFailure(child)) {
    const marked = mark(child, path, index + 1, error, fields);
    if (marked !== null) {
      return { ...value, [key]: marked };
    }
  }
  // A null edge or node has no entity to normalize. Propagate through
  // structural segments until we reach a selected field that can own it.
  if (fields && fields[index] === undefined) {
    return null;
  }
  if (schemaField(key) === 'id' || schemaField(key) === '__typename' || fields?.[index] === false) {
    throw Error('Uncaught field.');
  }
  return {
    ...value,
    [key]: new FieldFailure(isFieldFailure(child) ? [...child.errors, error] : [error]),
  };
}

export function recoverFields<T>(
  reason: unknown,
  plan: SelectionPlan | undefined,
  report?: (error: FieldError) => void,
  shared?: ReadonlySet<string>,
): T {
  const response = getPartial(reason);
  if (
    !response ||
    (!plan?.boundaries && !shared && !response.committed) ||
    !response.errors.length
  ) {
    throw reason;
  }
  // A native receipt confirms the write even if the caller didn't select
  // a boundary. Commit the good fields before surfacing the result error.
  const selection = response.committed ? undefined : plan;
  const errors: Array<FieldError> = [];
  let value = response.data;
  try {
    for (const error of response.errors) {
      if (!isFieldError(error)) {
        throw reason;
      }
      const safe = publicFieldError(error);
      errors.push(safe);
      const fields =
        selection && selectedPath(selection, error.path, safe, response.fieldResolver?.(), shared);
      value = mark(value, error.path, 0, safe, fields);
      if (value === null) {
        throw reason;
      }
    }
  } catch {
    throw reason;
  }
  const result = response.transform ? response.transform(value) : value;
  if (report) {
    for (const error of errors) {
      try {
        report(error);
      } catch {
        /* Reporting cannot change the outcome of the read. */
      }
    }
  }
  return result as T;
}

/** Follow only this selection's normalized paths, including masked references. */
export function selectedErrors(
  record: AnyRecord,
  plan: SelectionPlan,
  store: Store,
  ownerId: EntityId,
  windowScope: string,
  boundary?: string,
  coverage?: ViewCoverageBuilder,
  prefix = '',
) {
  let errors: Set<FieldError> | undefined;
  const visit = (
    value: unknown,
    parts: Array<string>,
    index: number,
    path: string,
    owner?: EntityId,
  ): void => {
    if (isFieldFailure(value)) {
      if (boundaryFor(path, plan.boundaries) === boundary) {
        if (!boundary) {
          throw value;
        }
        for (const error of value.errors) {
          (errors ??= new Set()).add(error);
        }
      }
      return;
    }
    if (index === parts.length) {
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        visit(entry, parts, index, path);
      }
      return;
    }
    if (isNodeRef(value)) {
      owner = getNodeRefId(value);
      value = store.read(owner);
    }
    if (!isRecord(value)) {
      return;
    }
    const field = parts[index];
    if (typeof value.__typename === 'string' && !fieldAppliesTo(field, value.__typename)) {
      return;
    }
    const next = path ? path + '.' + field : field;
    const key = getFieldKey(next, plan);
    if (owner) {
      coverage?.addField(owner, key);
    }
    const child = value[key];
    if (owner && Array.isArray(child) && index + 1 < parts.length) {
      const args = plan.args.get(next);
      const list = store.getListState(getListKey(owner, schemaField(field), args?.hash));
      if (list) {
        const window = getListWindow(
          list,
          args?.value,
          list.windows ? nestedWindowKey(args?.value, windowScope, next) : undefined,
        );
        for (const { id } of getListEntries(window)) {
          visit(store.read(id), parts, index + 1, next, id);
        }
        return;
      }
    }
    visit(child, parts, index + 1, next);
  };
  // A row owns its entire subtree. A deeper boundary may have vanished
  // during null propagation, so resolve ownership at the actual failure.
  const scope = boundary && boundary !== '*' && !boundary.endsWith('.*') ? boundary : prefix;
  for (const path of plan.paths) {
    if (scope && path !== scope && !path.startsWith(scope + '.')) {
      continue;
    }
    visit(record, path.slice(prefix ? prefix.length + 1 : 0).split('.'), 0, prefix, ownerId);
  }
  return errors ? [...errors] : undefined;
}

// Project unmasked action and value results after committing the raw response.
// Only selected paths are visited. Arbitrary scalar JSON remains opaque.
export function projectFields<T>(data: T, plan?: SelectionPlan): T {
  if (!plan?.boundaries && !plan?.hasTypeBranches) {
    return data;
  }
  const { boundaries, paths } = plan;
  const visit = (
    value: unknown,
    tree: SelectionTree,
    path: string,
    errors?: Array<FieldError>,
    mode?: BoundaryMode,
  ): unknown => {
    const caught = mode ? [] : errors;
    if (isFieldFailure(value)) {
      if (!caught) {
        throw value;
      }
      caught.push(...value.errors);
    } else if (tree.size) {
      value = projectChildren(value, tree, (child, selection, field) => {
        if (!field) {
          return visit(child, selection, path, caught);
        }
        const next = path ? path + '.' + field : field;
        return visit(child, selection, field === '*' ? path : next, caught, boundaries?.get(next));
      });
      // Project both selections before combining them so a common field and
      // a type branch can select different children in either order.
      if (plan.hasTypeBranches && isRecord(value)) {
        for (const [field, child] of tree) {
          if (typeCondition(field) && Object.hasOwn(value, field)) {
            const key = publicFieldName(field);
            const branch = value[field];
            delete value[field];
            setRecordValue(
              value,
              key,
              child.size && Object.hasOwn(value, key)
                ? mergeSelections(value[key], branch)
                : branch,
            );
          }
        }
      }
    }
    return mode ? fieldResult(mode, value, caught) : value;
  };
  return visit(data, compileSelectionTree(paths), '') as T;
}

/** A GraphQL by-ID mapping executes one aliased operation per ID. Recover
 * the array as a unit, preserving the order and all successful siblings. */
export async function recoverMappedRecords(
  reason: unknown,
  operations: ReadonlyArray<Promise<unknown>>,
): Promise<never> {
  if (!(reason instanceof Error) || !partials.has(reason)) {
    throw reason;
  }
  const results = await Promise.allSettled(operations);
  const errors: Array<FieldError> = [];
  let fieldResolver: PartialResponse['fieldResolver'];
  const transforms = new Map<number, NonNullable<PartialResponse['transform']>>();
  const data = results.map((result, index) => {
    if (result.status === 'fulfilled') {
      return result.value;
    }
    const response = partials.get(result.reason);
    if (!response) {
      throw result.reason;
    }
    fieldResolver ??= response.fieldResolver;
    errors.push(...response.errors.map((error) => ({ ...error, path: [index, ...error.path] })));
    if (response.transform) {
      transforms.set(index, response.transform);
    }
    return response.data;
  });
  throw partialError(reason, {
    data,
    errors,
    fieldResolver,
    transform: (values) => {
      const records: Array<unknown> = [];
      for (const [index, value] of (values as Array<unknown>).entries()) {
        const record = transforms.get(index)?.(value) ?? value;
        if (record != null) {
          records.push(record);
        }
      }
      return records;
    },
  });
}

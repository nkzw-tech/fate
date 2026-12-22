import type { DataView } from '../data-view.ts';
import type { FieldError } from '../error-boundary.ts';
import { getPartial, isFieldError } from '../field-errors.ts';
import { createHTTPTransport } from '../httpTransport.ts';
import { readOptimisticSnapshot, withOptimisticSnapshot } from '../optimistic-snapshot.ts';
import { FateRequestError } from '../protocol.ts';
import { isRecord, setRecordValue } from '../record.ts';
import { compileSelectionTree, type SelectionTree } from '../selection-tree.ts';
import type { AnyRecord, SelectionArgs } from '../types.ts';
import { isConnectionResult, nestedWindow, pageArgs } from './connection.ts';
import { FateFieldError } from './field-error.ts';
import { graphInputs, type Binding } from './graph.ts';
import { readReferences, type ReferenceScope } from './reference-reads.ts';
import type { SourceDefinition, SourceInput } from './source.ts';

export type GraphReads = {
  ids: number;
  operations: number;
  signal: AbortSignal;
};

const invalid = () => new Error('fate: Invalid graph response.');

export function graphHeaders(hops: number) {
  if (!Number.isSafeInteger(hops) || hops < 0 || hops >= 8) {
    throw new FateRequestError('BAD_REQUEST', 'Graph hop limit exceeded.');
  }
  return { 'x-fate-hops': String(hops + 1) };
}
export function graphTransport(binding: Binding, ctx: unknown, hops: number, live: boolean) {
  return createHTTPTransport({
    fetch: (url, init) => binding.fetch(new Request(url, init), ctx),
    headers: graphHeaders(hops),
    live,
    streaming: true,
    url: 'https://fate.invalid/fate',
  });
}

function transport(scope: ReferenceScope, binding: Binding, count: number) {
  const request = scope.graphRequest;
  const hops = request?.hops ?? 0;
  const reads: GraphReads = request?.reads ?? {
    ids: 0,
    operations: 0,
    signal: request
      ? AbortSignal.any([request.signal, AbortSignal.timeout(30_000)])
      : AbortSignal.timeout(30_000),
  };
  if (request) {
    request.reads = reads;
  }
  reads.ids += count;
  if (reads.ids > binding.maxIds || ++reads.operations > binding.maxOperations) {
    throw new FateRequestError('BAD_REQUEST', 'Graph read limit exceeded.');
  }
  // Share limits across the HTTP batch, but never a transaction's viewer or rows.
  const clients = (scope.graphTransports ??= new Map<Binding, ReturnType<typeof graphTransport>>());
  let client = clients.get(binding);
  if (!client) {
    client = graphTransport(binding, scope.ctx, hops, false);
    clients.set(binding, client);
  }
  return { client, signal: reads.signal };
}

// Plan from the published schema, independently of local columns and resolvers.
export function graphSelection(
  view: DataView<AnyRecord>,
  select: Iterable<string>,
  args?: SelectionArgs,
  maxPageSize?: number,
) {
  const tree = compileSelectionTree(select);
  let normalized: SelectionArgs | undefined;
  function include(path: string) {
    if (args && Object.hasOwn(args, path)) {
      (normalized ??= Object.create(null))[path] = args[path];
    }
  }
  function visit(node: DataView<AnyRecord>, fields: SelectionTree, prefix: string) {
    if (!fields.has('id')) {
      fields.set('id', new Map());
    }
    for (const [name, children] of fields) {
      if (name === '__typename' && !children.size) {
        continue;
      }
      const field = node.fields[name];
      const path = prefix + name;
      if (!Object.hasOwn(node.fields, name) || !field || (field === true && children.size)) {
        throw new FateRequestError('BAD_REQUEST', `Unknown graph selection '${path}'.`);
      }
      if (args) {
        include(path);
        const inputs = graphInputs(node, name);
        if (inputs) {
          for (const key of inputs) {
            include(prefix + key);
          }
        }
      }
      if (field === true) {
        continue;
      }
      if (!('fields' in field)) {
        throw invalid();
      }
      if (field.kind === 'list') {
        const window = nestedWindow(args?.[path], maxPageSize);
        if (window) {
          const page = pageArgs(args?.[path], window);
          if (page !== args?.[path]) {
            (normalized ??= Object.create(null))[path] = page;
          }
        }
      }
      visit(field, children, path + '.');
    }
  }
  visit(view, tree, '');
  return { selectionArgs: normalized, tree };
}

// A remote response is a finished selection. Never consume fields the host did
// not ask for, or apply the local resolver and page pipeline a second time.
export function projectGraphRow(
  row: unknown,
  tree: SelectionTree,
  view: DataView<AnyRecord>,
  write = false,
): AnyRecord {
  if (!isRecord(row) || (typeof row.id !== 'string' && typeof row.id !== 'number')) {
    throw invalid();
  }
  const record: AnyRecord = {};
  if (write && Object.hasOwn(row, '__typename')) {
    record.__typename = view.typeName;
  }
  for (const [key, fields] of tree) {
    if (key === '__typename') {
      record.__typename = view.typeName;
      continue;
    }
    if (!Object.hasOwn(row, key)) {
      continue;
    }
    const value = row[key];
    const field = view.fields[key];
    if (value == null || !fields.size || typeof value === 'symbol') {
      setRecordValue(record, key, value);
    } else if (!field || field === true || !('fields' in field)) {
      throw invalid();
    } else if (field.kind === 'list') {
      // Writes may return complete optimistic lists. Reads always have cursors.
      if (write && Array.isArray(value)) {
        setRecordValue(
          record,
          key,
          value.map((node) => projectGraphRow(node, fields, field, write)),
        );
        continue;
      }
      if (!isConnectionResult(value)) {
        throw invalid();
      }
      const { hasNext, hasPrevious, nextCursor, previousCursor } = value.pagination;
      if (
        (nextCursor != null && typeof nextCursor !== 'string') ||
        (previousCursor != null && typeof previousCursor !== 'string')
      ) {
        throw invalid();
      }
      setRecordValue(record, key, {
        items: value.items.map(({ cursor, node }) => {
          if (typeof cursor !== 'string') {
            throw invalid();
          }
          return { cursor, node: projectGraphRow(node, fields, field, write) };
        }),
        pagination: { hasNext, hasPrevious, nextCursor, previousCursor },
      });
    } else {
      setRecordValue(record, key, projectGraphRow(value, fields, field, write));
    }
  }
  const snapshot = readOptimisticSnapshot(row);
  return snapshot ? withOptimisticSnapshot(record, snapshot) : record;
}

const failures = Symbol('fate.graph.errors');
type Result = AnyRecord & { [failures]?: Array<FieldError> };

async function fetchRows(
  scope: ReferenceScope,
  binding: Binding,
  source: SourceDefinition,
  ids: Array<string>,
  select: Set<string>,
  args?: SelectionArgs,
) {
  const { client, signal } = transport(scope, binding, ids.length);
  let data: unknown;
  let errors: ReadonlyArray<FieldError> | undefined;
  try {
    data = await client.fetchById(source.view.typeName, ids, select, args, {
      signal,
    });
  } catch (error) {
    const partial = getPartial(error);
    if (!partial) {
      throw error;
    }
    ({ data, errors } = partial);
  }
  if (!Array.isArray(data)) {
    throw invalid();
  }
  const expected = new Set(ids);
  const rows: Array<Result> = [];
  for (const item of data) {
    if (!isRecord(item) || !expected.delete(String(item.id))) {
      throw invalid();
    }
    rows.push(item);
  }
  if (errors) {
    for (const error of errors) {
      if (!isFieldError(error)) {
        throw invalid();
      }
      const [i] = error.path;
      if (typeof i !== 'number' || !rows[i]) {
        throw invalid();
      }
      (rows[i][failures] ??= []).push(error);
    }
  }
  return rows;
}

// Mark a fresh projection for each caller. One row may have several owners
// and the final response indices are known only after local pagination.
function placeError(row: AnyRecord, error: FieldError, input: SourceInput) {
  const path = error.path;
  const fields = [];
  let parent = row;
  for (let i = 1; i < path.length; i++) {
    const key = path[i];
    if (typeof key !== 'string' || !Object.hasOwn(parent, key)) {
      throw invalid();
    }
    fields.push(key);
    if (i === path.length - 1) {
      const cause = new FateFieldError(error.code ?? 'INTERNAL_ERROR', error.message);
      if (!input.fieldFailure) {
        throw cause;
      }
      parent[key] = input.fieldFailure(cause, fields.join('.'));
      return;
    }
    const child = parent[key];
    if (isConnectionResult(child)) {
      const index = path[i + 2];
      if (path[i + 1] !== 'items' || typeof index !== 'number' || path[i + 3] !== 'node') {
        throw invalid();
      }
      parent = child.items[index]?.node as AnyRecord;
      i += 3;
    } else {
      parent = child as AnyRecord;
    }
    if (!isRecord(parent)) {
      throw invalid();
    }
  }
  throw invalid();
}

export async function readGraph(
  binding: Binding,
  scope: ReferenceScope,
  source: SourceDefinition,
  ids: Array<string>,
  input: SourceInput,
  onError?: (error: unknown, ids: Array<string>) => void,
) {
  const select = new Set(input.select);
  select.add('id');
  const { selectionArgs, tree } = graphSelection(
    source.view,
    select,
    input.selectionArgs,
    input.maxPageSize,
  );
  if (!ids.length) {
    return [];
  }
  const rows = await readReferences(
    scope,
    source,
    { select, selectionArgs },
    ids,
    (keys) => fetchRows(scope, binding, source, keys, select, selectionArgs),
    onError,
  );
  const results = [];
  for (const row of rows as Array<Result>) {
    try {
      const value = projectGraphRow(row, tree, source.view);
      if (row[failures]) {
        for (const error of row[failures]) {
          placeError(value, error, input);
        }
      }
      results.push(value);
    } catch (error) {
      if (!onError) {
        throw error;
      }
      onError(error, [String(row.id)]);
    }
  }
  return results;
}

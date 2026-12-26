import { hashArgs } from '../args.ts';
import { keyPart, keyParts } from '../key.ts';
import type { AnyRecord } from '../types.ts';
import type { GraphReads, graphTransport } from './graph-read.ts';
import type { Binding } from './graph.ts';
import type { SourceDefinition, SourceInput } from './source.ts';

// Forwarded with SourceInput, never attached to an application's context or registry.
export const referenceScope = Symbol('fate.referenceScope');

type Read = Promise<Map<string, AnyRecord>>;

type Batch = {
  ids: Array<string>;
  ready: Read;
};

type Group = {
  pending?: Batch;
  reads: Map<string, Read>;
};

export type ReferenceScope = {
  ctx: unknown;
  graphRequest?: {
    hops: number;
    original: unknown;
    reads?: GraphReads;
    signal: AbortSignal;
  };
  graphTransports?: Map<Binding, ReturnType<typeof graphTransport>>;
  groups?: Map<SourceDefinition, Map<string, Group>>;
  registry: unknown;
  writeResult?: true;
};

type ReferenceInput = SourceInput & { prepared?: ReadonlySet<string>; projection?: string | null };

type FetchRows = (ids: Array<string>) => Promise<Array<AnyRecord>>;

function schedule(group: Group, fetch: FetchRows): Batch {
  const ids: Array<string> = [];
  const ready: Read = Promise.resolve().then(async () => {
    group.pending = undefined;
    try {
      const rows = new Map<string, AnyRecord>();
      for (const row of await fetch(ids)) {
        const { id } = row;
        if (id instanceof Error) {
          throw id;
        }
        if (typeof id === 'string' || typeof id === 'number') {
          rows.set(String(id), row);
        }
      }
      return rows;
    } catch (error) {
      // A source is free to mutate the IDs it was given.
      for (const [id, read] of group.reads) {
        if (read === ready) {
          group.reads.delete(id);
        }
      }
      throw error;
    }
  });
  return { ids, ready };
}

function groupFor(
  scope: ReferenceScope,
  source: SourceDefinition,
  { args, maxPageSize, prepared, projection, select, selectionArgs }: ReferenceInput,
): Group {
  if (projection === null) {
    return { reads: new Map() };
  }
  const groups = (scope.groups ??= new Map());
  let bySelection = groups.get(source);
  if (!bySelection) {
    groups.set(source, (bySelection = new Map()));
  }
  // A visible read can omit columns already resolved for its cursor.
  // Keep sharing reads among callers with the same remaining projection.
  const key =
    (prepared ? 'c' + keyParts([...prepared].sort()) + '|' : '') +
    keyPart(projection) +
    keyPart(maxPageSize?.toString()) +
    keyPart(args && hashArgs(args)) +
    keyPart(selectionArgs && hashArgs(selectionArgs)) +
    keyParts([...select].sort());
  let group = bySelection.get(key);
  if (!group) {
    group = { reads: new Map() };
    bySelection.set(key, group);
  }
  return group;
}

// Only share source rows. Each caller still runs its own field checks, projection
// and error collection. A batch closes as soon as the current callers yield.
export async function readReferences(
  scope: ReferenceScope,
  source: SourceDefinition,
  input: ReferenceInput,
  ids: ReadonlyArray<string>,
  fetch: FetchRows,
  onError?: (error: unknown, ids: Array<string>) => void,
) {
  const group = groupFor(scope, source, input);
  // A request can straddle earlier reads and the current batch. Restore the
  // caller's order even when those reads finish in a different order.
  const batches = Map.groupBy(ids.keys(), (index) => {
    const id = ids[index];
    const existing = group.reads.get(id);
    if (existing) {
      return existing;
    }
    const batch = (group.pending ??= schedule(group, fetch));
    batch.ids.push(id);
    group.reads.set(id, batch.ready);
    return batch.ready;
  });
  const result: Array<AnyRecord> = [];
  let count = 0;
  await Promise.all(
    [...batches].map(async ([read, requested]) => {
      try {
        const rows = await read;
        for (const index of requested) {
          const row = rows.get(ids[index]);
          if (row) {
            result[index] = row;
            count++;
          }
        }
      } catch (error) {
        if (!onError) {
          throw error;
        }
        onError(
          error,
          requested.map((index) => ids[index]),
        );
      }
    }),
  );
  return count === ids.length ? result : result.filter(Boolean);
}

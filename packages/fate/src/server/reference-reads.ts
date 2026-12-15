import { hashArgs } from '../args.ts';
import { keyPart, keyParts } from '../key.ts';
import type { AnyRecord } from '../types.ts';
import type { SourceDefinition } from './source.ts';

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
  groups?: Map<SourceDefinition, Map<string, Group>>;
  registry: unknown;
};

type FetchRows = (ids: Array<string>) => Promise<Array<AnyRecord>>;

function schedule(group: Group, fetch: FetchRows): Batch {
  const ids: Array<string> = [];
  const ready: Read = Promise.resolve().then(async () => {
    group.pending = undefined;
    try {
      const rows = new Map<string, AnyRecord>();
      for (const row of await fetch(ids)) {
        if (typeof row.id === 'string' || typeof row.id === 'number') {
          rows.set(String(row.id), row);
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

// Only share source rows. Each caller still runs its own field checks, projection
// and error collection. A batch closes as soon as the current callers yield.
export async function readReferences(
  scope: ReferenceScope,
  source: SourceDefinition,
  select: Set<string>,
  args: AnyRecord | undefined,
  ids: Iterable<string>,
  fetch: FetchRows,
  onError: (error: unknown, ids: Array<string>) => void,
) {
  const groups = (scope.groups ??= new Map());
  let bySelection = groups.get(source);
  if (!bySelection) {
    groups.set(source, (bySelection = new Map()));
  }
  const key = keyPart(args && hashArgs(args)) + keyParts([...select].sort());
  let group = bySelection.get(key);
  if (!group) {
    group = { reads: new Map() };
    bySelection.set(key, group);
  }
  const batches = Map.groupBy(ids, (id) => {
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
  await Promise.all(
    [...batches].map(async ([read, requested]) => {
      try {
        const rows = await read;
        for (const id of requested) {
          const row = rows.get(id);
          if (row) {
            result.push(row);
          }
        }
      } catch (error) {
        onError(error, requested);
      }
    }),
  );
  return result;
}

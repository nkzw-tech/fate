import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';
import { arrayToConnection, isConnectionResult, nestedWindow } from './connection.ts';
import { isDataView, getBaseDataView, type DataView, type ViewPlanNode } from './dataView.ts';
import type { SourceRegistry } from './executor.ts';
import { resolveListPages } from './polymorphicList.ts';
import { getScopedArgs } from './queryArgs.ts';
import { referenceScope } from './reference-reads.ts';
import type { SourceDefinition, SourceInput } from './source.ts';

export function ownersAt(
  rows: Array<AnyRecord>,
  path: Array<string>,
  source?: SourceDefinition,
  args?: AnyRecord,
  maxPageSize?: number,
) {
  let view = source?.view;
  for (const part of path) {
    const field = view?.fields[part];
    view = isDataView(field) ? field : undefined;
    args = getScopedArgs(args, part);
    const window = view?.kind === 'list' ? nestedWindow(args, maxPageSize) : undefined;
    const next: Array<AnyRecord> = [];
    for (const row of rows) {
      const raw = row[part];
      const value =
        window && Array.isArray(raw)
          ? arrayToConnection(raw, {
              cursorApplied: source?.nestedCursorApplied,
              window,
            })
          : raw;
      if (isConnectionResult(value)) {
        for (const { node } of value.items) {
          if (isRecord(node)) {
            next.push(node);
          }
        }
      } else if (Array.isArray(value)) {
        for (const item of value) {
          if (isRecord(item)) {
            next.push(item);
          }
        }
      } else if (isRecord(value)) {
        next.push(value);
      }
    }
    rows = next;
  }
  return rows;
}

export function sourceForView<Context>(
  registry: SourceRegistry<Context>,
  view: DataView<AnyRecord>,
) {
  const member = getBaseDataView(view);
  let source;
  for (const candidate of registry.keys()) {
    if (getBaseDataView(candidate.view) === member) {
      if (source) {
        throw new Error(`Multiple sources registered for '${view.typeName}'.`);
      }
      source = candidate;
    }
  }
  if (!source) {
    throw new Error(`No source registered for '${view.typeName}'.`);
  }
  return source;
}

export async function resolveOwnerLists<Context>(
  ctx: Context,
  input: SourceInput,
  registry: SourceRegistry<Context>,
  lists: NonNullable<ViewPlanNode['ownerLists']>,
  rows: Array<AnyRecord>,
) {
  const sources = {
    getSource: (view: DataView<AnyRecord>) => sourceForView(registry, view),
    registry,
  };
  await Promise.all(
    [...lists].map(async ([path, { list, select }]) => {
      const parts = path.split('.');
      const field = parts.pop()!;
      const owners = ownersAt(rows, parts);
      if (!owners.length) {
        return;
      }
      const ids = new Map<string, number>();
      for (const owner of owners) {
        if (typeof owner.id !== 'string' && typeof owner.id !== 'number') {
          throw new Error(`fate: '${path}' requires an owner ID.`);
        }
        const id = String(owner.id);
        if (!ids.has(id)) {
          ids.set(id, ids.size);
        }
      }
      const ownerIds = [...ids.keys()];
      const args = getScopedArgs(input.args, path);
      const { fieldFailure } = input;
      const pages = await resolveListPages(
        {
          ctx,
          input: {
            args,
            fieldFailure: fieldFailure && ((error, key) => fieldFailure(error, path + '.' + key)),
            maxPageSize: input.maxPageSize,
            [referenceScope]: input[referenceScope],
            select,
          },
          list,
          sources,
        },
        async (window) => {
          const pages = await list.queryByOwner({ args, ctx, ownerIds, ...window });
          return ownerIds.map((id) => pages.get(id) ?? []);
        },
      );
      for (const owner of owners) {
        owner[field] = pages[ids.get(String(owner.id))!];
      }
    }),
  );
}

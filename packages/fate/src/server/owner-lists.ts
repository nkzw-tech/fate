import { FateRequestError } from '../protocol.ts';
import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';
import { isConnectionResult } from './connection.ts';
import { getBaseDataView, type DataView, type ViewPlanNode } from './dataView.ts';
import type { SourceRegistry } from './executor.ts';
import { resolveListPages } from './polymorphicList.ts';
import { getScopedArgs, nestedArgs } from './queryArgs.ts';
import { referenceScope } from './reference-reads.ts';
import { aliasBudget } from './selection-limits.ts';
import type { SourceInput } from './source.ts';

export const liveRow = Symbol('fate.liveRow');

export function appendOwners(next: Array<AnyRecord>, value: unknown) {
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
      let owners = rows;
      for (const part of parts) {
        const next: Array<AnyRecord> = [];
        for (const owner of owners) {
          appendOwners(next, owner[part]);
        }
        owners = next;
      }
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
      const args = getScopedArgs(input.selectionArgs, path);
      const { fieldFailure } = input;
      // Only the owner query is a field resolver. Member validation and authorization
      // still fail the entire read, even when field errors are enabled.
      let queryingOwners = false;
      let pages;
      try {
        pages = await resolveListPages(
          {
            ctx,
            input: {
              [aliasBudget]: input[aliasBudget],
              args,
              fieldFailure: fieldFailure && ((error, key) => fieldFailure(error, path + '.' + key)),
              maxPageSize: input.maxPageSize,
              [referenceScope]: input[referenceScope],
              select,
              selectionArgs: nestedArgs(input.selectionArgs, path),
            },
            list,
            sources,
          },
          async (window) => {
            const row = input[liveRow];
            if (row && row.field === path) {
              if (
                !list.lookup ||
                ownerIds.length !== 1 ||
                !Object.hasOwn(list.views, row.nodeType)
              ) {
                return [[]];
              }
              const { changed, id, nodeType } = row;
              queryingOwners = true;
              const cursor = await list.lookup({
                args: window.args,
                changed,
                ctx,
                id,
                nodeType,
                ownerId: ownerIds[0],
              });
              queryingOwners = false;
              return [cursor ? [{ __typename: nodeType, cursor, id }] : []];
            }
            queryingOwners = true;
            const pages = await list.queryByOwner({ ctx, ownerIds, ...window });
            queryingOwners = false;
            return ownerIds.map((id) => pages.get(id) ?? []);
          },
        );
      } catch (error) {
        if (
          !fieldFailure ||
          (!input[referenceScope]?.writeResult &&
            (!queryingOwners || error instanceof FateRequestError))
        ) {
          throw error;
        }
        const failure = fieldFailure(error, path);
        for (const owner of owners) {
          owner[field] = failure;
        }
        return;
      }
      for (const owner of owners) {
        owner[field] = pages[ids.get(String(owner.id))!];
      }
    }),
  );
}

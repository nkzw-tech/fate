import { prepareMemberRead, type MemberPath } from '../alias-transport.ts';
import { schemaField, typeCondition } from '../alias.ts';
import { keyPart } from '../key.ts';
import { FateRequestError } from '../protocol.ts';
import type { AnyRecord } from '../types.ts';
import { memoInputs } from './complexity.ts';
import { connectionWindow, fromWindow, pageArgs, type ConnectionResult } from './connection.ts';
import { isReference, isOwnerList, isDataView, isComputedField } from './dataView.ts';
import type {
  DataView,
  DataViewResult,
  ListEntry,
  ListViews,
  PolymorphicList,
} from './dataView.ts';
import { resolveReadByIds, type SourceRegistry } from './executor.ts';
import { graphInputs } from './graph.ts';
import {
  aliasBudget,
  createAliasBudget,
  maxPathDepth,
  maxSelectionSegments,
} from './selection-limits.ts';
import type { SourceDefinition, SourceInput } from './source.ts';

type ViewName<Views extends ListViews> = Extract<keyof Views, string>;

export type PolymorphicListResult<Views extends ListViews> = ConnectionResult<
  {
    [Name in ViewName<Views>]: DataViewResult<Views[Name]> & {
      __typename: Name;
      id: string | number;
    };
  }[ViewName<Views>]
>;

type ListOptions<Context, Views extends ListViews> = {
  ctx: Context;
  input: SourceInput;
  list: Pick<PolymorphicList<Views, Context>, 'typeName' | 'views'>;
  sources: {
    getSource: (view: DataView<AnyRecord>) => SourceDefinition<AnyRecord>;
    registry: SourceRegistry<Context>;
  };
};

// A nested mixed list handles its own aliases. Ignore unknown fields just
// like ordinary source reads, before they can create any alias groups.
function memberStart(
  view: DataView<AnyRecord>,
  parts: Array<string>,
  withArgs: boolean,
): MemberPath | undefined {
  for (let i = 0; i < parts.length; i++) {
    if (i && typeCondition(parts[i])) {
      return;
    }
    const key = schemaField(parts[i]);
    if (!Object.hasOwn(view.fields, key)) {
      return;
    }
    if (i === parts.length - 1) {
      if (withArgs && isComputedField(view.fields[key])) {
        return () => memoInputs(view, key);
      }
      const deps = withArgs && graphInputs(view, key);
      if (deps) {
        return () => new Set(deps);
      }
      return -1;
    }
    const field = view.fields[key];
    if (isOwnerList(field)) {
      const type = typeCondition(parts[i + 1]);
      if (!type || Object.hasOwn(field.views, type)) {
        return i + 1;
      }
      return;
    }
    if (isReference(field)) {
      view = field.view;
    } else if (isDataView(field)) {
      view = field;
    } else {
      return;
    }
  }
}

/** Resolve the identities of all pages in one read per member type. */
export async function resolveListPages<Context, Views extends ListViews>(
  { ctx, input, list, sources }: ListOptions<Context, Views>,
  query: (
    page: ReturnType<typeof connectionWindow> & { args: SourceInput['args'] },
  ) => Promise<ReadonlyArray<ReadonlyArray<ListEntry<ViewName<Views>>>>>,
): Promise<Array<PolymorphicListResult<Views>>> {
  const branches = new Map<string, Map<string, MemberPath>>();
  const members = Object.keys(list.views);
  const add = (name: string, path: string, parts: Array<string>) => {
    const start = memberStart(list.views[name], parts, !!input.selectionArgs);
    if (start === undefined) {
      return false;
    }
    let branch = branches.get(name);
    if (!branch) {
      branch = new Map();
      branches.set(name, branch);
    }
    branch.set(path, start);
    return true;
  };
  let segments = 0;
  for (const path of input.select) {
    const parts = path.split('.', maxPathDepth + 1);
    segments += parts.length;
    if (parts.length > maxPathDepth || segments > maxSelectionSegments) {
      throw new FateRequestError('BAD_REQUEST', 'Invalid fate request.');
    }
    const field = parts[0];
    const type = typeCondition(field);
    if (type && !Object.hasOwn(list.views, type)) {
      throw new FateRequestError('VALIDATION_ERROR', `Invalid list type selection '${path}'.`);
    }
    if (
      parts.length === 1 &&
      (schemaField(field) === 'id' || schemaField(field) === '__typename')
    ) {
      continue;
    }
    let valid = false;
    if (type) {
      valid = add(type, path, parts);
    } else {
      for (const name of members) {
        if (add(name, path, parts)) {
          valid = true;
        }
      }
    }
    if (!valid && parts.some((part, index) => index && typeCondition(part))) {
      throw new FateRequestError('VALIDATION_ERROR', `Invalid list type selection '${path}'.`);
    }
  }

  const window = connectionWindow(input.args, 20, input.maxPageSize);
  // Only read entry points supply an operation budget. A standalone plan
  // can run after a write, so retain its existing per-member ceiling.
  const budget = input[aliasBudget];
  const reads = new Map<string, ReturnType<typeof prepareMemberRead>>();
  for (const [type, branch] of branches) {
    reads.set(type, prepareMemberRead(branch, input.selectionArgs, budget ?? createAliasBudget()));
  }
  const args = input.maxPageSize === undefined ? input.args : pageArgs(input.args, window);
  const entriesByPage = await query({ args, ...window });
  const idsByType = new Map<string, Set<string>>();
  const pages = entriesByPage.map((entries) => {
    const identities = new Set<string>();
    const cursors = new Set<string>();
    for (const entry of entries) {
      if (!Object.hasOwn(list.views, entry.__typename)) {
        throw new Error(
          `fate: Unregistered member '${entry.__typename}' returned by '${list.typeName}'.`,
        );
      }
      const identity = keyPart(entry.__typename) + entry.id;
      if (identities.has(identity) || !entry.cursor || cursors.has(entry.cursor)) {
        throw new FateRequestError(
          'INTERNAL_ERROR',
          `fate: Mixed list '${list.typeName}' returned a repeated member or an invalid cursor.`,
        );
      }
      identities.add(identity);
      cursors.add(entry.cursor);
    }
    const page = fromWindow(entries, window, 'positioned', (entry) => entry.cursor);
    for (const { node } of page.items) {
      const { __typename: type, id } = node;
      let ids = idsByType.get(type);
      if (!ids) {
        ids = new Set();
        idsByType.set(type, ids);
      }
      ids.add(id);
    }

    return page;
  });
  const { fieldFailure } = input;
  const rowsByType = new Map(
    await Promise.all(
      [...idsByType].map(async ([type, ids]) => {
        const source = sources.getSource(list.views[type]);
        const { groups, read } =
          reads.get(type) ??
          prepareMemberRead(new Map(), input.selectionArgs, budget ?? createAliasBudget());
        const memberIds = [...ids];
        const scope = groups > 1 ? { ctx, registry: sources.registry } : undefined;
        const rows = (await read((select, selectionArgs, aliases) =>
          resolveReadByIds(
            {
              ctx,
              ids: memberIds,
              input: {
                ...input,
                fieldFailure:
                  fieldFailure && aliases
                    ? (error, path) => fieldFailure(error, aliases.get(path) ?? path)
                    : fieldFailure,
                select,
                selectionArgs,
              },
              registry: sources.registry,
              source,
            },
            scope,
          ),
        )) as Array<AnyRecord>;
        return [type, new Map(rows.map((row) => [String(row.id), row]))] as const;
      }),
    ),
  );

  // Keep the page's cursors even if a source row disappears after membership was queried.
  return pages.map(
    (page) =>
      ({
        items: page.items.flatMap(({ cursor, node: { __typename, id } }) => {
          const row = rowsByType.get(__typename)?.get(id);
          return row ? [{ cursor, node: { ...row, __typename } }] : [];
        }),
        pagination: page.pagination,
      }) as PolymorphicListResult<Views>,
  );
}

export async function resolvePolymorphicList<Context, const Views extends ListViews>(
  options: ListOptions<Context, Views> & { list: PolymorphicList<Views, Context> },
): Promise<PolymorphicListResult<Views>> {
  const { ctx, input, list } = options;
  const [page] = await resolveListPages(
    input[aliasBudget]
      ? options
      : { ...options, input: { ...input, [aliasBudget]: createAliasBudget() } },
    async (window) => [await list.query({ ctx, ...window })],
  );
  return page;
}

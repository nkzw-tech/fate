import { readAliases } from '../alias-transport.ts';
import { schemaField, typeCondition } from '../alias.ts';
import { keyPart } from '../key.ts';
import { FateRequestError } from '../protocol.ts';
import type { AnyRecord } from '../types.ts';
import {
  connectionPage,
  connectionWindow,
  limitPage,
  type ConnectionResult,
} from './connection.ts';
import { isReference, isOwnerList, isDataView } from './dataView.ts';
import type {
  DataView,
  DataViewResult,
  ListEntry,
  ListViews,
  PolymorphicList,
} from './dataView.ts';
import { resolveSourceByIds, type SourceRegistry } from './executor.ts';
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

// A new type branch is valid only after entering another mixed list.
function memberStart(view: DataView<AnyRecord>, parts: Array<string>) {
  for (let i = 0; i < parts.length - 1; i++) {
    if (i && typeCondition(parts[i])) {
      break;
    }
    const field = view.fields[schemaField(parts[i])];
    if (isOwnerList(field)) {
      const type = typeCondition(parts[i + 1]);
      if (type && !Object.hasOwn(field.views, type)) {
        throw new FateRequestError(
          'VALIDATION_ERROR',
          `Invalid list type selection '${parts.join('.')}'.`,
        );
      }
      return i + 1;
    }
    if (isReference(field)) {
      view = field.view;
      continue;
    }
    if (!isDataView(field)) {
      break;
    }
    view = field;
  }
  return -1;
}

/** Resolve the identities of all pages in one read per member type. */
export async function resolveListPages<Context, Views extends ListViews>(
  { ctx, input, list, sources }: ListOptions<Context, Views>,
  query: (
    page: ReturnType<typeof connectionWindow>,
  ) => Promise<ReadonlyArray<ReadonlyArray<ListEntry<ViewName<Views>>>>>,
): Promise<Array<PolymorphicListResult<Views>>> {
  const shared = new Set<string>();
  const branches = new Map<string, Set<string>>();
  for (const path of input.select) {
    const parts = path.split('.');
    const [field, ...nested] = parts;
    const type = typeCondition(field);
    if (
      (type && !Object.hasOwn(list.views, type)) ||
      (nested.some(typeCondition) &&
        !(type ? [list.views[type]] : Object.values(list.views)).some(
          (view) => memberStart(view, parts) > 0,
        ))
    ) {
      throw new FateRequestError('VALIDATION_ERROR', `Invalid list type selection '${path}'.`);
    }
    // Identity is always included. Keeping its canonical key also lets us join rows to cursors.
    if (!nested.length && (schemaField(field) === 'id' || schemaField(field) === '__typename')) {
      continue;
    }
    if (!type) {
      shared.add(path);
      continue;
    }
    let selected = branches.get(type);
    if (!selected) {
      selected = new Set();
      branches.set(type, selected);
    }
    selected.add(path);
  }

  const window = connectionWindow(input.args, 20, input.maxPageSize);
  const entriesByPage = await query(window);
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
    const page = connectionPage(
      limitPage(entries, window),
      (entry) => entry.cursor,
      window,
      entries.length,
    );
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
        const select = new Set([...shared, ...(branches.get(type) ?? [])]);
        const rows = (await readAliases(
          select,
          input.selectionArgs,
          (select, selectionArgs, aliases) =>
            resolveSourceByIds({
              ctx,
              ids: [...ids],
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
            }),
          (parts) => memberStart(source.view, parts),
          true,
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
  const [page] = await resolveListPages(options, async (window) => [
    await list.query({ args: input.args, ctx, ...window }),
  ]);
  return page;
}

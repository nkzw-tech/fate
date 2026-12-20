import { schemaField, typeCondition } from './alias.ts';
import type { FieldError } from './error-boundary.ts';
import { getPartial, partialError } from './field-errors.ts';
import { FateRequestError } from './protocol.ts';
import { isRecord } from './record.ts';
import { addSelectionPath, projectChildren, type SelectionTree } from './selection-tree.ts';
import { LiveAliasPaths, type ReadContext, type Transport } from './transport.ts';
import type { SelectionArgs, AnyRecord, MutationShape, TypeConfig, FateRoots } from './types.ts';

export class UnsupportedSelectionError extends Error {}

export const hasAliases = (paths: Iterable<string>) => {
  for (const path of paths) {
    if (path.includes(':')) {
      return true;
    }
  }
  return false;
};

type Group = {
  errors?: ReadonlyArray<FieldError>;
  paths: Set<string>;
  sources: Map<string, string>;
  tree: SelectionTree;
};

// The list executor handles aliases and type branches inside a mixed list.
export type MemberPath = number | (() => Set<string>);
type MemberStart = (parts: Array<string>) => number;
const groupsFor = (
  select: Iterable<string>,
  memberStart?: MemberStart,
  branch?: ReadonlyMap<string, MemberPath>,
  budget?: { remaining: number },
): Array<Group> => {
  const groups: Array<Group> = [];
  for (const path of select) {
    const parts = path.split('.');
    const start = branch?.get(path) ?? memberStart?.(parts) ?? -1;
    const suffix = typeof start === 'number' && start >= 0 ? parts.splice(start) : undefined;
    if (!branch && parts.some(typeCondition)) {
      throw new UnsupportedSelectionError(
        'fate: viewFor requires a GraphQL selection or a list with multiple types.',
      );
    }
    const sources: Array<[string, string]> = [];
    let lowered = '';
    let original = '';
    for (const part of parts) {
      const field = schemaField(part);
      lowered = lowered ? lowered + '.' + field : field;
      original = original ? original + '.' + part : part;
      sources.push([lowered, original]);
    }
    // A memo's inputs must keep their own arguments, even if another
    // selection aliases one of them. Reserve them without projecting them.
    if (typeof start === 'function') {
      const parent = lowered.slice(0, lowered.lastIndexOf('.') + 1);
      const source = original.slice(0, original.lastIndexOf('.') + 1);
      for (const input of start()) {
        sources.push([parent + input, source + input]);
      }
    }
    let group = groups.find(({ sources: current }) =>
      sources.every(([key, value]) => !current.has(key) || current.get(key) === value),
    );
    if (!group) {
      // Only mixed-list reads group aliases on the server.
      if (budget && budget.remaining-- <= 0) {
        throw new FateRequestError('BAD_REQUEST', 'Invalid fate request.');
      }
      group = { paths: new Set(), sources: new Map(), tree: new Map() };
      groups.push(group);
    }
    for (const [key, value] of sources) {
      group.sources.set(key, value);
    }
    if (suffix) {
      for (const part of suffix) {
        lowered += '.' + part;
        original += '.' + part;
        group.sources.set(lowered, original);
      }
    }
    group.paths.add(lowered);
    addSelectionPath(group.tree, parts);
  }
  return groups;
};

const project = (value: unknown, tree: SelectionTree): unknown =>
  projectChildren(value, tree, project, schemaField);

const originalPaths = (group: Group, paths: Iterable<string>, requested?: ReadonlySet<string>) => {
  const mapped: Array<string> = [];
  for (const path of paths) {
    const original = group.sources.get(path);
    if (original && (!requested || requested.has(original))) {
      mapped.push(original);
    }
  }
  return mapped;
};

function scopedContext(context: ReadContext, selectionArgs?: SelectionArgs) {
  return selectionArgs === context.selectionArgs ? context : { ...context, selectionArgs };
}

const scopedArgs = (args: SelectionArgs | undefined, group: Group): SelectionArgs | undefined => {
  if (!args) {
    return undefined;
  }
  let result: SelectionArgs | undefined;
  for (const [field, source] of group.sources) {
    if (Object.hasOwn(args, source)) {
      (result ??= Object.create(null))[field] = args[source];
    }
  }
  return result;
};

type MergedIndexes = Map<Array<unknown>, Array<number>>;

const merge = (left: unknown, right: unknown, indexes?: MergedIndexes): unknown => {
  if (Array.isArray(left) && Array.isArray(right)) {
    const rightById = new Map<unknown, number>();
    for (let i = 0; i < right.length; i++) {
      const entry = right[i];
      if (isRecord(entry) && entry.id !== undefined && !rightById.has(entry.id)) {
        rightById.set(entry.id, i);
      }
    }
    const positions: Array<number> | undefined = indexes && [];
    if (positions) {
      indexes?.set(right, positions);
    }
    return left.map((item, index) => {
      const match = isRecord(item) && item.id !== undefined ? rightById.get(item.id) : index;
      if (match === undefined || right[match] === undefined) {
        return item;
      }
      if (positions) {
        positions[match] = index;
      }
      return merge(item, right[match], indexes);
    });
  }
  if (isRecord(left) && isRecord(right)) {
    const result: AnyRecord = { __proto__: null, ...left };
    for (const [key, value] of Object.entries(right)) {
      result[key] = Object.hasOwn(left, key) ? merge(left[key], value, indexes) : value;
    }
    // oxlint-disable-next-line quality/no-known-value-widening -- Alias projection also passes through arbitrary transport values.
    return result;
  }
  return right;
};

const projectErrors = (
  errors: ReadonlyArray<FieldError>,
  group: Group,
  source?: unknown,
  indexes?: MergedIndexes,
) =>
  errors.map((error) => {
    let tree = group.tree;
    let value = source;
    const path = error.path.map((key) => {
      if (typeof key === 'number') {
        if (Array.isArray(value)) {
          const positions = indexes?.get(value);
          value = value[key];
          if (positions) {
            return positions[key];
          }
        }
        return key;
      }
      let projected = key;
      for (const [field, child] of tree) {
        if (schemaField(field) === key) {
          tree = child;
          projected = field;
          break;
        }
      }
      value = isRecord(value) ? value[projected] : undefined;
      return projected;
    });
    return { ...error, path };
  });

// Keep all successful alias groups when a sibling returns a partial response.
async function projectGroups(groups: Array<Group>, fetch: (group: Group) => Promise<unknown>) {
  let failure: Error | undefined;
  const values = await Promise.all(
    groups.map(async (group) => {
      let value;
      try {
        value = await fetch(group);
      } catch (error) {
        const partial = getPartial(error);
        if (!partial || !(error instanceof Error)) {
          throw error;
        }
        failure ??= error;
        group.errors = partial.errors;
        value = partial.data;
      }
      return project(value, group.tree);
    }),
  );
  const errors: Array<FieldError> = [];
  let data = values[0];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    // Remember how the merge reordered each array only for partial alias groups.
    const indexes: MergedIndexes | undefined = i && group.errors ? new Map() : undefined;
    if (i) {
      data = merge(data, values[i], indexes);
    }
    if (group.errors) {
      errors.push(...projectErrors(group.errors, group, indexes && values[i], indexes));
    }
  }
  if (failure) {
    throw partialError(failure, { committed: getPartial(failure)?.committed, data, errors });
  }
  return data;
}

type FetchGroup = (
  select: Set<string>,
  args?: SelectionArgs,
  sources?: ReadonlyMap<string, string>,
) => Promise<unknown>;

const readGroups = (groups: Array<Group>, args: SelectionArgs | undefined, fetch: FetchGroup) =>
  projectGroups(groups, (group) => fetch(group.paths, scopedArgs(args, group), group.sources));

// Finish planning each member before querying membership or reading any rows.
export const prepareMemberRead = (
  branch: ReadonlyMap<string, MemberPath>,
  args: SelectionArgs | undefined,
  budget: { remaining: number },
) => {
  if (!hasAliases(branch.keys())) {
    return { groups: 0, read: (fetch: FetchGroup) => fetch(new Set(branch.keys()), args) };
  }
  const groups = groupsFor(branch.keys(), undefined, branch, budget);
  // Memo inputs have arguments but no output path. Use the group's own
  // mapping so aliases below the next mixed list stay intact for that list.
  if (args) {
    const inputs = Map.groupBy(Object.keys(args), (path) => {
      const colon = path.lastIndexOf(':');
      const end = colon < 0 ? 0 : path.indexOf('.', colon);
      return end < 0 || branch.has(path) ? undefined : path.slice(0, end);
    });
    inputs.delete(undefined);
    if (inputs.size) {
      for (const { sources } of groups) {
        const include = (field: string, source: string) => {
          const paths = inputs.get(source);
          if (paths) {
            for (const path of paths) {
              const key = field + path.slice(source.length);
              if (!sources.has(key)) {
                sources.set(key, path);
              }
            }
          }
        };
        sources.forEach((source, field) => include(field, source));
        include('', '');
      }
    }
  }
  return { groups: groups.length, read: (fetch: FetchGroup) => readGroups(groups, args, fetch) };
};

const readAliases = (
  select: Iterable<string>,
  args: SelectionArgs | undefined,
  fetch: FetchGroup,
  memberStart?: MemberStart,
) => {
  const paths = new Set(select);
  return hasAliases(paths)
    ? readGroups(groupsFor(paths, memberStart), args, fetch)
    : fetch(paths, args);
};

/** Lower read aliases for existing native/custom transports without changing their protocol. */
export const withAliasSupport = <M extends Record<string, MutationShape>>(
  transport: Transport<M>,
  schema?: {
    mutations: ReadonlyMap<string, string>;
    roots: FateRoots;
    types: ReadonlyMap<string, TypeConfig>;
  },
  dispatch: () => Transport<M> = () => transport,
): Transport<M> & {
  validateMutationSelection?: (name: string, select: Iterable<string>) => void;
} => {
  if (transport.supportsAliases) {
    return transport;
  }
  const nested = transport.mixedLists?.some((procedure) => procedure.includes('.'));
  const members = (type?: string): MemberStart | undefined =>
    !nested || !schema || !type
      ? undefined
      : (parts) => {
          let current = type;
          for (let i = 0; i < parts.length - 1; i++) {
            const name = schemaField(parts[i]);
            const field = schema.types.get(current)?.fields?.[name];
            if (!field || field === 'scalar') {
              break;
            }
            if (
              'listOf' in field &&
              field.possibleTypes &&
              transport.mixedLists?.includes(`${current}.${name}`)
            ) {
              return i + 1;
            }
            current =
              'type' in field ? field.type : 'listOf' in field ? field.listOf : field.embedded;
          }
          return -1;
        };
  const mutationGroups = (name: string, select: Iterable<string>) => {
    const groups = groupsFor(select, members(schema?.mutations.get(name)));
    if (groups.length > 1) {
      throw new UnsupportedSelectionError(
        'fate: This mutation selection requires a transport with native alias support.',
      );
    }
    return groups;
  };
  const mutation = async (
    name: string,
    select: ReadonlySet<string>,
    input: unknown,
    selectionArgs: SelectionArgs | undefined,
    execute: (
      select: ReadonlySet<string>,
      input: unknown,
      selectionArgs?: SelectionArgs,
    ) => Promise<unknown>,
  ) => {
    if (!hasAliases(select)) {
      return execute(select, input, selectionArgs);
    }
    const groups = mutationGroups(name, select);
    const group = groups[0];
    return projectGroups(groups, () =>
      execute(group.paths, input, scopedArgs(selectionArgs, group)),
    );
  };
  return {
    ...transport,
    fetchById: (type, ids, select, args, context) =>
      readAliases(
        select,
        args,
        (fields, scoped) =>
          context
            ? dispatch().fetchById(type, ids, fields, scoped, context)
            : dispatch().fetchById(type, ids, fields, scoped),
        members(type),
      ) as ReturnType<Transport<M>['fetchById']>,
    fetchList: transport.fetchList
      ? (name, select, args, context) => {
          if (transport.mixedLists?.includes(name)) {
            return context
              ? dispatch().fetchList!(name, select, args, context)
              : dispatch().fetchList!(name, select, args);
          }
          return readAliases(
            select,
            context?.selectionArgs,
            (fields, scoped) =>
              context
                ? dispatch().fetchList!(name, fields, args, scopedContext(context, scoped))
                : dispatch().fetchList!(name, fields, args),
            members(schema?.roots[name]?.type),
          ) as ReturnType<NonNullable<Transport<M>['fetchList']>>;
        }
      : undefined,
    fetchQuery: transport.fetchQuery
      ? (name, select, args, context) =>
          readAliases(
            select,
            context?.selectionArgs,
            (fields, scoped) =>
              context
                ? dispatch().fetchQuery!(name, fields, args, scopedContext(context, scoped))
                : dispatch().fetchQuery!(name, fields, args),
            members(schema?.roots[name]?.type),
          )
      : undefined,
    mutate: transport.mutate
      ? (name, input, select, selectionArgs, context) =>
          mutation(name, select, input, selectionArgs, (fields, nextInput, nextSelectionArgs) =>
            context
              ? dispatch().mutate!(name, nextInput as never, fields, nextSelectionArgs, context)
              : nextSelectionArgs
                ? dispatch().mutate!(name, nextInput as never, fields, nextSelectionArgs)
                : dispatch().mutate!(name, nextInput as never, fields),
          ) as never
      : undefined,
    mutateDurably: transport.mutateDurably
      ? (name, input, select, identity, selectionArgs) =>
          mutation(name, select, input, selectionArgs, (fields, nextInput, nextSelectionArgs) =>
            nextSelectionArgs
              ? dispatch().mutateDurably!(
                  name,
                  nextInput as never,
                  fields,
                  identity,
                  nextSelectionArgs,
                )
              : dispatch().mutateDurably!(name, nextInput as never, fields, identity),
          ) as never
      : undefined,
    subscribeById: transport.subscribeById
      ? (type, id, select, args, handlers) => {
          const paths = new Set(select);
          if (!hasAliases(paths)) {
            return dispatch().subscribeById!(type, id, paths, args, handlers);
          }
          const groups = groupsFor(paths, members(type));
          const disposers = groups.map((group) => {
            const full =
              groups.length > 1
                ? originalPaths(group, group.paths, handlers[LiveAliasPaths])
                : undefined;
            return dispatch().subscribeById!(type, id, group.paths, scopedArgs(args, group), {
              ...handlers,
              onData: (record, selected, errors) =>
                handlers.onData(
                  project(record, group.tree),
                  // A full update only carries this group's fields.
                  selected ? originalPaths(group, selected) : full,
                  ...(errors ? [projectErrors(errors, group)] : []),
                ),
            });
          });
          return () => disposers.forEach((dispose) => dispose());
        }
      : undefined,
    subscribeConnection: transport.subscribeConnection
      ? (procedure, type, args, select, selectionArgs, handlers) => {
          const paths = new Set(select);
          if (transport.mixedLists?.includes(procedure) || !hasAliases(paths)) {
            return dispatch().subscribeConnection!(
              procedure,
              type,
              args,
              paths,
              selectionArgs,
              handlers,
            );
          }
          const groups = groupsFor(paths, members(type));
          const disposers = groups.map((group) => {
            const scope =
              groups.length > 1
                ? {
                    [LiveAliasPaths]: new Set(
                      originalPaths(group, group.paths, handlers[LiveAliasPaths]),
                    ),
                  }
                : undefined;
            return dispatch().subscribeConnection!(
              procedure,
              type,
              args,
              group.paths,
              scopedArgs(selectionArgs, group),
              {
                ...handlers,
                onEvent: (event) => {
                  if (!('edge' in event)) {
                    return handlers.onEvent(event);
                  }
                  handlers.onEvent({
                    ...event,
                    ...scope,
                    ...(event.fieldErrors && {
                      fieldErrors: projectErrors(event.fieldErrors, group),
                    }),
                    edge: { ...event.edge, node: project(event.edge.node, group.tree) },
                  });
                },
              },
            );
          });
          return () => disposers.forEach((dispose) => dispose());
        }
      : undefined,
    validateMutationSelection: mutationGroups,
  };
};

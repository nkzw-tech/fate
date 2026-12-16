import { schemaField, typeCondition } from './alias.ts';
import { isArgumentRecord } from './args.ts';
import type { FieldError } from './error-boundary.ts';
import { getPartial, partialError } from './field-errors.ts';
import { isRecord } from './record.ts';
import { addSelectionPath, projectChildren, type SelectionTree } from './selection-tree.ts';
import type { Transport } from './transport.ts';
import type { AnyRecord, MutationShape, TypeConfig, FateRoots } from './types.ts';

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
type MemberStart = (parts: Array<string>) => number;
const groupsFor = (
  select: Iterable<string>,
  memberStart?: MemberStart,
  allowTypeConditions = false,
): Array<Group> => {
  const groups: Array<Group> = [];
  for (const path of select) {
    const parts = path.split('.');
    const start = memberStart?.(parts) ?? -1;
    const suffix = start < 0 ? '' : '.' + parts.splice(start).join('.');
    if (!allowTypeConditions && parts.some(typeCondition)) {
      throw new UnsupportedSelectionError(
        'fate: viewFor requires a GraphQL selection or a list with multiple types.',
      );
    }
    const sources = parts.map(
      (_, index) =>
        [
          parts
            .slice(0, index + 1)
            .map(schemaField)
            .join('.'),
          parts.slice(0, index + 1).join('.'),
        ] as const,
    );
    let group = groups.find(({ sources: current }) =>
      sources.every(([key, value]) => !current.has(key) || current.get(key) === value),
    );
    if (!group) {
      group = { paths: new Set(), sources: new Map(), tree: new Map() };
      groups.push(group);
    }
    for (const [key, value] of sources) {
      group.sources.set(key, value);
    }
    const lowered = parts.map(schemaField).join('.') + suffix;
    group.paths.add(lowered);
    if (suffix) {
      group.sources.set(lowered, path);
    }
    addSelectionPath(group.tree, parts);
  }
  return groups;
};

const project = (value: unknown, tree: SelectionTree): unknown =>
  projectChildren(value, tree, project, schemaField);

const scopedArgs = (args: AnyRecord | undefined, group: Group): AnyRecord | undefined => {
  if (!args) {
    return undefined;
  }
  const walk = (value: AnyRecord, prefix: string, tree: SelectionTree): AnyRecord =>
    Object.fromEntries(
      Object.entries(value).flatMap(([key, child]) => {
        const sourcePath = prefix ? `${prefix}.${schemaField(key)}` : schemaField(key);
        const selected = group.sources.get(sourcePath);
        if ((selected || key.includes(':')) && selected?.split('.').at(-1) !== key) {
          return [];
        }
        const subtree = tree.get(key);
        return [
          [
            schemaField(key),
            subtree?.size && isArgumentRecord(child) ? walk(child, sourcePath, subtree) : child,
          ],
        ];
      }),
    );
  return walk(args, '', group.tree);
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

export const readAliases = (
  select: Iterable<string>,
  args: AnyRecord | undefined,
  fetch: (
    select: Set<string>,
    args?: AnyRecord,
    sources?: ReadonlyMap<string, string>,
  ) => Promise<unknown>,
  memberStart?: MemberStart,
  allowTypeConditions = false,
) => {
  const paths = new Set(select);
  if (!hasAliases(paths)) {
    return fetch(paths, args);
  }
  const groups = groupsFor(paths, memberStart, allowTypeConditions);
  return projectGroups(groups, (group) =>
    fetch(group.paths, scopedArgs(args, group), group.sources),
  );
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
    selectionArgs: AnyRecord | undefined,
    execute: (
      select: ReadonlySet<string>,
      input: unknown,
      selectionArgs?: AnyRecord,
    ) => Promise<unknown>,
  ) => {
    if (!hasAliases(select)) {
      return execute(select, input, selectionArgs);
    }
    const groups = mutationGroups(name, select);
    const group = groups[0];
    const nextInput =
      !transport.separateMutationSelectionArgs && isRecord(input) && isRecord(input.args)
        ? { ...input, args: scopedArgs(input.args, group) }
        : input;
    return projectGroups(groups, () =>
      execute(
        group.paths,
        nextInput,
        transport.separateMutationSelectionArgs ? scopedArgs(selectionArgs, group) : selectionArgs,
      ),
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
            args,
            (fields, scoped) =>
              context
                ? dispatch().fetchList!(name, fields, scoped, context)
                : dispatch().fetchList!(name, fields, scoped),
            members(schema?.roots[name]?.type),
          ) as ReturnType<NonNullable<Transport<M>['fetchList']>>;
        }
      : undefined,
    fetchQuery: transport.fetchQuery
      ? (name, select, args, context) =>
          readAliases(
            select,
            args,
            (fields, scoped) =>
              context
                ? dispatch().fetchQuery!(name, fields, scoped, context)
                : dispatch().fetchQuery!(name, fields, scoped),
            members(schema?.roots[name]?.type),
          )
      : undefined,
    mutate: transport.mutate
      ? (name, input, select, selectionArgs, context) =>
          mutation(name, select, input, selectionArgs, (fields, nextInput, nextSelectionArgs) =>
            context
              ? dispatch().mutate!(
                  name,
                  nextInput as never,
                  fields,
                  transport.separateMutationSelectionArgs ? nextSelectionArgs : undefined,
                  context,
                )
              : transport.separateMutationSelectionArgs
                ? dispatch().mutate!(name, nextInput as never, fields, nextSelectionArgs)
                : dispatch().mutate!(name, nextInput as never, fields),
          ) as never
      : undefined,
    mutateDurably: transport.mutateDurably
      ? (name, input, select, identity, selectionArgs) =>
          mutation(name, select, input, selectionArgs, (fields, nextInput, nextSelectionArgs) =>
            transport.separateMutationSelectionArgs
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
          const disposers = groupsFor(paths, members(type)).map((group) =>
            dispatch().subscribeById!(type, id, group.paths, scopedArgs(args, group), {
              ...handlers,
              onData: (record, selected, errors) =>
                handlers.onData(
                  project(record, group.tree),
                  selected?.flatMap((path) => {
                    const original = group.sources.get(path);
                    return original ? [original] : [];
                  }),
                  ...(errors ? [projectErrors(errors, group)] : []),
                ),
            }),
          );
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
          const disposers = groupsFor(paths, members(type)).map((group) =>
            dispatch().subscribeConnection!(
              procedure,
              type,
              args,
              group.paths,
              scopedArgs(selectionArgs, group),
              {
                ...handlers,
                onEvent: (event) =>
                  handlers.onEvent(
                    'edge' in event
                      ? {
                          ...event,
                          ...(event.fieldErrors && {
                            fieldErrors: projectErrors(event.fieldErrors, group),
                          }),
                          edge: { ...event.edge, node: project(event.edge.node, group.tree) },
                        }
                      : event,
                  ),
              },
            ),
          );
          return () => disposers.forEach((dispose) => dispose());
        }
      : undefined,
    validateMutationSelection: mutationGroups,
  };
};

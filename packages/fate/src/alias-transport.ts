import { schemaField, typeCondition } from './alias.ts';
import { isArgumentRecord } from './args.ts';
import type { FieldError } from './error-boundary.ts';
import { getPartial, partialError } from './field-errors.ts';
import { isRecord } from './record.ts';
import { addSelectionPath, projectChildren, type SelectionTree } from './selection-tree.ts';
import type { Transport } from './transport.ts';
import type { AnyRecord, MutationShape } from './types.ts';

type Group = {
  errors?: ReadonlyArray<FieldError>;
  paths: Set<string>;
  sources: Map<string, string>;
  tree: SelectionTree;
};

const groupsFor = (select: Iterable<string>, allowTypeConditions = false): Array<Group> => {
  const groups: Array<Group> = [];
  for (const path of select) {
    const parts = path.split('.');
    if (!allowTypeConditions && parts.some(typeCondition)) {
      throw new Error('fate: viewFor requires a GraphQL selection or a list with multiple types.');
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
    group.paths.add(parts.map(schemaField).join('.'));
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
  const walk = (value: AnyRecord, prefix: string): AnyRecord =>
    Object.fromEntries(
      Object.entries(value).flatMap(([key, child]) => {
        const sourcePath = prefix ? `${prefix}.${schemaField(key)}` : schemaField(key);
        const selected = group.sources.get(sourcePath);
        if ((selected || key.includes(':')) && selected?.split('.').at(-1) !== key) {
          return [];
        }
        return [
          [schemaField(key), selected && isArgumentRecord(child) ? walk(child, sourcePath) : child],
        ];
      }),
    );
  return walk(args, '');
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
  allowTypeConditions = false,
) => {
  const paths = new Set(select);
  if (![...paths].some((path) => path.includes(':'))) {
    return fetch(paths, args);
  }
  const groups = groupsFor(paths, allowTypeConditions);
  return projectGroups(groups, (group) =>
    fetch(group.paths, scopedArgs(args, group), group.sources),
  );
};

/** Lower read aliases for existing native/custom transports without changing their protocol. */
export const withAliasSupport = <M extends Record<string, MutationShape>>(
  transport: Transport<M>,
): Transport<M> => {
  if (transport.supportsAliases) {
    return transport;
  }
  const mutation = (
    select: ReadonlySet<string>,
    input: unknown,
    selectionArgs: AnyRecord | undefined,
    execute: (
      select: ReadonlySet<string>,
      input: unknown,
      selectionArgs?: AnyRecord,
    ) => Promise<unknown>,
  ) => {
    if (![...select].some((path) => path.includes(':'))) {
      return execute(select, input, selectionArgs);
    }
    const groups = groupsFor(select);
    if (groups.length > 1) {
      return Promise.reject(
        new Error('fate: This mutation selection requires a transport with native alias support.'),
      );
    }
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
      readAliases(select, args, (fields, scoped) =>
        context
          ? transport.fetchById(type, ids, fields, scoped, context)
          : transport.fetchById(type, ids, fields, scoped),
      ) as ReturnType<Transport<M>['fetchById']>,
    fetchList: transport.fetchList
      ? (name, select, args, context) => {
          if (transport.mixedLists?.includes(name)) {
            return context
              ? transport.fetchList!(name, select, args, context)
              : transport.fetchList!(name, select, args);
          }
          return readAliases(select, args, (fields, scoped) =>
            context
              ? transport.fetchList!(name, fields, scoped, context)
              : transport.fetchList!(name, fields, scoped),
          ) as ReturnType<NonNullable<Transport<M>['fetchList']>>;
        }
      : undefined,
    fetchQuery: transport.fetchQuery
      ? (name, select, args, context) =>
          readAliases(select, args, (fields, scoped) =>
            context
              ? transport.fetchQuery!(name, fields, scoped, context)
              : transport.fetchQuery!(name, fields, scoped),
          )
      : undefined,
    mutate: transport.mutate
      ? (name, input, select, selectionArgs, context) =>
          mutation(select, input, selectionArgs, (fields, nextInput, nextSelectionArgs) =>
            context
              ? transport.mutate!(
                  name,
                  nextInput as never,
                  fields,
                  transport.separateMutationSelectionArgs ? nextSelectionArgs : undefined,
                  context,
                )
              : transport.separateMutationSelectionArgs
                ? transport.mutate!(name, nextInput as never, fields, nextSelectionArgs)
                : transport.mutate!(name, nextInput as never, fields),
          ) as never
      : undefined,
    mutateDurably: transport.mutateDurably
      ? (name, input, select, identity, selectionArgs) =>
          mutation(select, input, selectionArgs, (fields, nextInput, nextSelectionArgs) =>
            transport.separateMutationSelectionArgs
              ? transport.mutateDurably!(
                  name,
                  nextInput as never,
                  fields,
                  identity,
                  nextSelectionArgs,
                )
              : transport.mutateDurably!(name, nextInput as never, fields, identity),
          ) as never
      : undefined,
    subscribeById: transport.subscribeById
      ? (type, id, select, args, handlers) => {
          const paths = new Set(select);
          if (![...paths].some((path) => path.includes(':'))) {
            return transport.subscribeById!(type, id, paths, args, handlers);
          }
          const disposers = groupsFor(paths).map((group) =>
            transport.subscribeById!(type, id, group.paths, scopedArgs(args, group), {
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
          if (
            transport.mixedLists?.includes(procedure) ||
            ![...paths].some((path) => path.includes(':'))
          ) {
            return transport.subscribeConnection!(
              procedure,
              type,
              args,
              paths,
              selectionArgs,
              handlers,
            );
          }
          const disposers = groupsFor(paths).map((group) =>
            transport.subscribeConnection!(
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
  };
};

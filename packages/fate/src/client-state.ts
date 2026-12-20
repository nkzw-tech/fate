import { responseField, schemaField, typeBranchField, typeCondition } from './alias.ts';
import { cloneArgs, hashArgs } from './args.ts';
import type ViewDataCache from './cache.ts';
import type { ViewDependencies } from './cache.ts';
import type { ClientStateReference } from './client-persistence.ts';
import type {
  ClientMutationDefinition,
  ClientRoot,
  ClientSchema,
  ClientTypeDefinition,
} from './client-schema.ts';
import type { FateClient } from './client.ts';
import {
  memoInputs,
  type MemoProjection,
  type FieldSelection,
  type MemoField,
  type MemoSelection,
} from './data-view.ts';
import { isFieldFailure } from './field-errors.ts';
import { getFieldKey } from './field-key.ts';
import type { MutationOptions } from './mutation.ts';
import { createNodeRef, getNodeRefId, isNodeRef } from './node-ref.ts';
import { normalizationInput } from './normalization-input.ts';
import { isOptimisticFieldKey, optimisticSnapshotKey } from './optimistic-snapshot.ts';
import { isDate, isRecord, setRecordValue } from './record.ts';
import { parseEntityId, toEntityId } from './ref.ts';
import type { SelectionPlan } from './selection.ts';
import type {
  SelectionArgs,
  AnyRecord,
  EntityId,
  RelationDescriptor,
  TypeConfig,
} from './types.ts';
import {
  addViewCoverage,
  mergeViewCoverage,
  ViewCoverageBuilder,
  type ViewCoverage,
} from './view-coverage.ts';

type WriteKind = 'create' | 'update' | 'nested' | 'remote';
export type ClientStateWrite = { id: EntityId } & (
  | { append: { field: string; members: ReadonlySet<EntityId> } }
  | { remove: { field: string; members: ReadonlySet<EntityId> } }
  | { data: AnyRecord | null; kind?: WriteKind; plan?: SelectionPlan; prefix?: string }
);

export const recordPaths = (
  record: AnyRecord,
  prefix = '',
  paths = new Set<string>(),
): Set<string> => {
  for (const key of Object.keys(record)) {
    if (key === optimisticSnapshotKey || isOptimisticFieldKey(key)) {
      continue;
    }
    const value = record[key];
    const path = `${prefix}${key}`;
    paths.add(path);
    if (isRecord(value) && !isNodeRef(value)) {
      recordPaths(value, `${path}.`, paths);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (isRecord(item) && !isNodeRef(item)) {
          recordPaths(item, `${path}.`, paths);
        }
      }
    }
  }
  return paths;
};

const relationType = (field?: RelationDescriptor) =>
  !field || field === 'scalar'
    ? undefined
    : 'type' in field
      ? field.type
      : 'listOf' in field
        ? field.listOf
        : undefined;

const isComputed = (field: unknown): field is MemoField<any, any, any, any> =>
  isRecord(field) && field.kind === 'computed';

// Dynamic arguments are evaluated when reading the memo, never while
// describing the client schema for hydration.
export function memoScope(select: Record<string, MemoSelection> = {}): AnyRecord {
  return Object.fromEntries(
    Object.entries(select).map(([name, input]) => [
      name,
      input.kind === 'count'
        ? input
        : input.children
          ? { ...input, children: memoScope(input.children) }
          : typeof input.args === 'function'
            ? { ...input, args: 'dynamic' }
            : input,
    ]),
  );
}

const dependencyPlan = (
  dependency: MemoSelection,
  args?: AnyRecord,
  resolveArgs = true,
): SelectionPlan => {
  const path = dependency.kind === 'field' ? dependency.path : `${dependency.relation}.id`;
  const plan: SelectionPlan = { args: new Map(), live: new Map(), paths: new Set([path]) };
  if (resolveArgs && dependency.kind === 'field' && dependency.args) {
    const value = cloneArgs(
      typeof dependency.args === 'function' ? dependency.args(args ?? {}) : dependency.args,
      path,
    );
    plan.args.set(path, { hash: hashArgs(value), value });
  }
  return plan;
};

const dependencyPath = (
  path: string,
  plan: SelectionPlan | undefined,
  prefix: string,
  dependencies: SelectionPlan,
  condition?: string,
): string => {
  let dependencyPrefix = '';
  return path
    .split('.')
    .map((field, index) => {
      dependencyPrefix = dependencyPrefix ? `${dependencyPrefix}.${field}` : field;
      const args = dependencies.args.get(dependencyPrefix);
      if (condition && index === 0) {
        field = typeBranchField(condition, field);
      }
      const hash = args?.hash ?? 'object:{}';
      const parent = prefix ? `${prefix}.` : '';
      if (plan) {
        const occupied = (candidate: string) =>
          plan.args.has(`${parent}${candidate}`) ||
          [...plan.paths].some(
            (path) => path === `${parent}${candidate}` || path.startsWith(`${parent}${candidate}.`),
          );
        const selected = occupied(field);
        if (selected && (plan.args.get(`${parent}${field}`)?.hash ?? 'object:{}') !== hash) {
          const names = new Set(
            Array.from(plan.paths).flatMap((path) =>
              path.startsWith(parent)
                ? [responseField(path.slice(parent.length).split('.')[0])]
                : [],
            ),
          );
          const base = `fate_dependency_${responseField(field)}`;
          let name = base;
          let index = 0;
          const condition = typeCondition(field);
          const alias = (name: string) =>
            `${name}:${schemaField(field)}${condition ? `:${condition}` : ''}`;
          while (
            names.has(name) ||
            (occupied(alias(name)) && plan.args.get(`${parent}${alias(name)}`)?.hash !== hash)
          ) {
            name = `${base}_${++index}`;
          }
          field = alias(name);
        }
        // Reserve default arguments too. Another memo may need this hidden
        // field with explicit arguments before its path is added to the plan.
        if (args || field.includes(':') || !selected) {
          plan.args.set(`${parent}${field}`, args ?? { hash, value: {} });
        }
      }
      prefix = `${parent}${field}`;
      return field;
    })
    .join('.');
};

// Collect the inputs for the existing memo cache as we build the result.
// A missing relationship must differ from an object whose only field is null.
function projectMemo(
  value: unknown,
  fields: Record<string, FieldSelection>,
  values: Array<unknown>,
  read: (owner: EntityId, field: FieldSelection) => unknown,
): MemoProjection {
  if (isFieldFailure(value)) {
    throw value;
  }
  if (value == null) {
    values.push(value);
    return value;
  }
  if (Array.isArray(value)) {
    values.push(value.length);
    return value.map((row) => projectMemo(row, fields, values, read));
  }
  values.push(fields);
  const result: AnyRecord = {};
  const owner = isNodeRef(value) ? getNodeRefId(value) : undefined;
  for (const name in fields) {
    const field = fields[name];
    let child = owner ? read(owner, field) : isRecord(value) ? value[field.path] : undefined;
    if (field.children) {
      child = projectMemo(child, field.children, values, read);
    } else {
      if (isFieldFailure(child)) {
        throw child;
      }
      values.push(child);
    }
    setRecordValue(result, name, child);
  }
  return result;
}

type ComputedValue = {
  changes: number;
  coverage?: ViewCoverage;
  dependencies?: ViewDependencies;
  key: string;
  result: unknown;
  values: Array<unknown>;
};

export default class ClientState {
  readonly initialRecords = new WeakSet<AnyRecord>();
  readonly initialIds = new Set<EntityId>();
  maxAges?: Map<string, number>;
  expiringDefaults?: Map<EntityId, AnyRecord>;
  readonly definitions = new Map<string, ClientTypeDefinition>();
  readonly localTypes = new Set<string>();
  readonly roots = new Map<string, ClientRoot>();
  readonly mutations = new Map<string, ClientMutationDefinition>();
  savedRecords: ReadonlyMap<EntityId, AnyRecord | null> = new Map();
  savedReferences: ReadonlyMap<EntityId, ClientStateReference | null> = new Map();
  // Most entities have one cached computation. Allocate a field map only when
  // another field or argument variant is actually read. Collection is O(1).
  private readonly computedCache = new Map<EntityId, ComputedValue | Map<string, ComputedValue>>();

  constructor(
    private readonly client: FateClient<any, any, any>,
    private readonly viewCache: ViewDataCache,
  ) {}

  copyReadDefinitionsFrom(source: ClientState) {
    for (const [name, definition] of source.definitions) {
      this.definitions.set(name, definition);
    }
    for (const name of source.localTypes) {
      this.localTypes.add(name);
    }
    for (const [name, root] of source.roots) {
      this.roots.set(name, root);
    }
  }

  install(schema: ClientSchema, types: Map<string, TypeConfig>) {
    for (const [name, definition] of Object.entries({
      ...schema.types,
      ...schema.typeExtensions,
    })) {
      if (this.definitions.has(name)) {
        throw new Error(`fate: Client type '${name}' is already registered.`);
      }
      if (definition.view.typeName !== name) {
        throw new Error(`fate: Client type '${name}' must use a matching data view.`);
      }
      const existing = types.get(name);
      if (schema.types?.[name] && existing) {
        throw new Error(`fate: Type '${name}' already exists. Use 'typeExtensions'.`);
      }
      if (schema.typeExtensions?.[name] && !existing) {
        throw new Error(`fate: Cannot extend unknown type '${name}'.`);
      }
      const { maxAge } = definition;
      if (maxAge !== undefined) {
        if (schema.typeExtensions?.[name]) {
          throw new Error(`fate: Only client-owned types can expire ('${name}').`);
        }
        if (!Number.isSafeInteger(maxAge) || maxAge < 0) {
          throw new Error(
            `fate: Client type '${name}' maxAge must be a non-negative safe integer.`,
          );
        }
        (this.maxAges ??= new Map()).set(name, maxAge);
      }
      if (schema.types?.[name]) {
        this.localTypes.add(name);
      }
      const fields = { ...existing?.fields };
      for (const [key, field] of Object.entries(definition.view.fields)) {
        if (
          schema.typeExtensions?.[name] &&
          (key === 'id' || key === '__typename' || existing?.fields?.[key])
        ) {
          throw new Error(`fate: Client field '${name}.${key}' conflicts with a server field.`);
        }
        if (isComputed(field) && field.args !== undefined) {
          throw new Error(
            `fate: Client memo field '${name}.${key}' cannot use server argument schemas.`,
          );
        }
        if (isComputed(field) && field.authorize) {
          throw new Error(
            `fate: Client memo field '${name}.${key}' cannot use server authorization.`,
          );
        }
        if (field === true || isComputed(field)) {
          fields[key] = 'scalar';
        } else if (isRecord(field) && 'typeName' in field) {
          fields[key] =
            field.kind === 'list'
              ? { array: true, listOf: String(field.typeName) }
              : { type: String(field.typeName) };
        } else {
          throw new Error(
            `fate: Client field '${name}.${key}' must be stored data, a relationship, or a synchronous memo field.`,
          );
        }
      }
      types.set(name, {
        getId: (value) => (value as { id: string | number }).id,
        ...existing,
        fields,
        type: name,
      });
      this.definitions.set(name, definition);
    }
    for (const [name, root] of Object.entries(schema.roots ?? {})) {
      if (!this.localTypes.has(root.type)) {
        throw new Error(`fate: Local root '${name}' must refer to a client type.`);
      }
      this.roots.set(name, root);
    }
    // Validate computation graphs before any component reads them.
    for (const [type, definition] of this.definitions) {
      this.expand(type, Object.keys(definition.view.fields));
    }
  }

  isComputed(type: string, field: string) {
    return isComputed(this.definitions.get(type)?.view.fields[field]);
  }

  isLocalField(type: string, field: string): boolean {
    return this.localTypes.has(type) || Boolean(this.definitions.get(type)?.view.fields[field]);
  }

  initial(type: string, id: string | number): AnyRecord {
    const definition = this.definitions.get(type)!;
    const initial = definition.defaults(id);
    for (const key of Object.keys(initial)) {
      if (
        key !== 'id' &&
        key !== '__typename' &&
        (!definition.view.fields[key] || this.isComputed(type, key))
      ) {
        throw new Error(`fate: Initializer '${type}.${key}' is not a stored client field.`);
      }
    }
    return initial;
  }

  defaults(type: string, id: string | number, incoming: AnyRecord): AnyRecord | undefined {
    const definition = this.definitions.get(type);
    if (!definition) {
      return;
    }
    const entityId = toEntityId(type, id);
    const existing = this.client.store.read(entityId);
    const saved = this.savedRecords.get(entityId);
    let initial: AnyRecord | undefined;
    let result: AnyRecord | undefined;
    for (const key of Object.keys(definition.view.fields)) {
      if (
        isComputed(definition.view.fields[key]) ||
        Object.hasOwn(incoming, key) ||
        (existing && Object.hasOwn(existing, key))
      ) {
        continue;
      }
      result ??= {};
      if (saved && Object.hasOwn(saved, key)) {
        setRecordValue(result, key, saved[key]);
        continue;
      }
      initial ??= this.initial(type, id);
      if (!Object.hasOwn(initial, key)) {
        throw new Error(`fate: Missing initializer for client field '${type}.${key}'.`);
      }
      setRecordValue(result, key, initial[key]);
    }
    return result;
  }

  expand(
    type: string,
    paths: Iterable<string>,
    remote = false,
    plan?: SelectionPlan,
    prefix = '',
    visiting = new Set<string>(),
  ): Set<string> {
    const result = new Set<string>();
    for (const path of paths) {
      const [segment, ...tail] = path.split('.');
      const condition = typeCondition(segment);
      const current = condition ?? type;
      const name = schemaField(segment);
      const definition = this.definitions.get(current)?.view.fields[name];
      if (isComputed(definition)) {
        const key = `${current}.${name}`;
        if (visiting.has(key)) {
          throw new Error(`fate: Cyclic client computation at '${key}'.`);
        }
        const next = new Set(visiting).add(key);
        for (const dependency of memoInputs(definition)) {
          if (dependency.kind === 'field') {
            let owner = current;
            const segments = dependency.path.split('.');
            for (const [index, segment] of segments.entries()) {
              const descriptor = this.client.getTypeConfig(owner).fields?.[segment];
              if (descriptor && descriptor !== 'scalar') {
                if (index === segments.length - 1) {
                  throw new Error(
                    `fate: Dependency '${dependency.path}' on '${key}' must select a field of the relationship.`,
                  );
                }
                const child = relationType(descriptor);
                if (child) {
                  owner = child;
                  continue;
                }
              }
              break;
            }
          } else if (dependency.where) {
            throw new Error(`fate: Unsupported client dependency on '${key}'.`);
          }
          const dependencies = dependencyPlan(
            dependency,
            plan?.args.get(prefix ? `${prefix}.${segment}` : segment)?.value,
            Boolean(plan),
          );
          for (const dependency of this.expand(
            current,
            dependencies.paths,
            remote,
            plan ? dependencies : undefined,
            '',
            next,
          )) {
            result.add(dependencyPath(dependency, plan, prefix, dependencies, condition));
          }
        }
        continue;
      }
      if (remote && this.isLocalField(current, name)) {
        continue;
      }
      const child = relationType(this.client.getTypeConfig(current).fields?.[name]);
      if (tail.length && child) {
        const nested = this.expand(
          child,
          [tail.join('.')],
          remote,
          plan,
          prefix ? `${prefix}.${segment}` : segment,
          visiting,
        );
        for (const field of nested) {
          result.add(`${segment}.${field}`);
        }
        if (remote && nested.size === 0) {
          result.add(`${segment}.id`);
        }
      } else {
        result.add(path);
      }
    }
    return result;
  }

  // Recovery and projection must both follow the dependencies of masked computations.
  fieldErrorPlan(type: string, plan: SelectionPlan, remote = false): SelectionPlan {
    if (!this.definitions.size || type === '__value__') {
      return plan;
    }
    const expanded = { ...plan, args: new Map(plan.args) };
    if (!plan.boundaries) {
      return { ...expanded, paths: this.expand(type, plan.paths, remote, expanded) };
    }
    const paths = new Set<string>();
    const boundaries = new Map(plan.boundaries);
    for (const path of plan.paths) {
      const mode = plan.boundaries.get(path);
      for (const dependency of this.expand(type, [path], remote, expanded)) {
        // A shared dependency needs a boundary for every use, regardless of selection order.
        if (dependency !== path) {
          if (!mode) {
            boundaries.delete(dependency);
          } else if (!paths.has(dependency) && !plan.paths.has(dependency)) {
            boundaries.set(dependency, mode);
          }
        }
        paths.add(dependency);
      }
    }
    return { ...expanded, boundaries, paths };
  }

  remoteSelection(type: string, paths: Iterable<string>, plan?: SelectionPlan): Iterable<string> {
    if (!this.definitions.size || type === '__value__') {
      return paths;
    }
    const result = this.expand(type, paths, true, plan);
    if (!result.size && !this.localTypes.has(type)) {
      result.add('id');
    }
    return result;
  }

  remoteArgs(type: string, args?: SelectionArgs, plan?: SelectionPlan): SelectionArgs | undefined {
    if (!args || !this.definitions.size || type === '__value__') {
      return args;
    }
    let result: SelectionArgs | undefined;
    paths: for (const [path, value] of Object.entries(args)) {
      if (plan?.args.get(path)?.hash === 'object:{}' && !Object.keys(value).length) {
        continue;
      }
      let current = type;
      for (const segment of path.split('.')) {
        current = typeCondition(segment) ?? current;
        const name = schemaField(segment);
        if (this.isLocalField(current, name)) {
          continue paths;
        }
        const child = relationType(this.client.getTypeConfig(current).fields?.[name]);
        if (!child) {
          break;
        }
        current = child;
      }
      (result ??= Object.create(null))[path] = value;
    }
    return result;
  }

  sanitize(type: string, value: unknown): any {
    if (!this.definitions.size || !isRecord(value) || isNodeRef(value) || isFieldFailure(value)) {
      return value;
    }
    const input = normalizationInput(value);
    if (input) {
      value = input.materialize(value);
    }
    const record = value as AnyRecord;
    type = typeof record.__typename === 'string' ? record.__typename : type;
    if (type === '__value__') {
      return record;
    }
    const result: AnyRecord = {};
    for (const [key, entry] of Object.entries(record)) {
      if (key === optimisticSnapshotKey) {
        result[key] = entry;
        continue;
      }
      const name = schemaField(key);
      if (this.isLocalField(type, name) && name !== 'id' && name !== '__typename') {
        continue;
      }
      const child = relationType(this.client.getTypeConfig(type).fields?.[name]);
      result[key] = child
        ? Array.isArray(entry)
          ? entry.map((item) => this.sanitize(child, item))
          : isRecord(entry) && Array.isArray(entry.items)
            ? {
                ...entry,
                items: entry.items.map((item: any) => ({
                  ...item,
                  node: this.sanitize(child, item.node),
                })),
              }
            : this.sanitize(child, entry)
        : entry;
    }
    return result;
  }

  readField(
    id: EntityId,
    field: string,
    plan: SelectionPlan,
    path: string,
    coverage: ViewCoverageBuilder,
    stack = new Set<string>(),
  ): unknown {
    const { type } = parseEntityId(id);
    const key = getFieldKey(path, plan);
    addViewCoverage(coverage, id, key);
    const definition = this.definitions.get(type)?.view.fields[field];
    if (!isComputed(definition)) {
      return this.client.store.read(id)?.[key];
    }
    const cacheKey = `${id}:${key}`;
    if (stack.has(cacheKey)) {
      throw new Error(`fate: Cyclic client computation at '${type}.${field}'.`);
    }
    const cached = this.computedCache.get(id);
    const previous =
      cached && !('key' in cached) ? cached.get(key) : cached?.key === key ? cached : undefined;
    if (previous && this.viewCache.isCurrent(previous.dependencies)) {
      mergeViewCoverage(coverage, previous.coverage!);
      return previous.result;
    }
    const track = !previous || previous.changes < 2;
    const computedCoverage = track
      ? new ViewCoverageBuilder([[id, new Set([key])]], previous?.coverage)
      : coverage;
    stack = new Set(stack).add(cacheKey);
    const values: Array<unknown> = [];
    const args = plan.args.get(path)?.value;
    let dependencies: SelectionPlan;
    const read = (owner: EntityId, segments: Array<string>, index = 0): unknown => {
      const name = segments[index];
      const value = this.readField(
        owner,
        name,
        dependencies,
        segments.slice(0, index + 1).join('.'),
        computedCoverage,
        stack,
      );
      return readValue(value, segments, index + 1);
    };
    const readValue = (value: unknown, segments: Array<string>, index: number): unknown => {
      if (isFieldFailure(value)) {
        throw value;
      }
      if (index === segments.length || value == null) {
        return value;
      }
      if (isNodeRef(value)) {
        return read(getNodeRefId(value), segments, index);
      }
      if (Array.isArray(value)) {
        return value.map((item) => readValue(item, segments, index));
      }
      return isRecord(value) ? readValue(value[segments[index]], segments, index + 1) : undefined;
    };
    const deps: AnyRecord = {};
    try {
      for (const [name, dependency] of Object.entries(definition.select ?? {}) as Array<
        [string, MemoSelection]
      >) {
        dependencies = dependencyPlan(dependency, args);
        const value = read(
          id,
          (dependency.kind === 'field' ? dependency.path : dependency.relation).split('.'),
        );
        if (dependency.kind === 'field' && dependency.children) {
          let plans: Map<FieldSelection, SelectionPlan> | undefined;
          const projected = projectMemo(value, dependency.children, values, (owner, field) => {
            let plan = dependencies;
            if (field.args) {
              plans ??= new Map();
              const existing = plans.get(field);
              if (existing) {
                plan = existing;
              } else {
                plan = dependencyPlan(field, args);
                plans.set(field, plan);
              }
            }
            return this.readField(owner, field.path, plan, field.path, computedCoverage, stack);
          });
          setRecordValue(deps, name, projected);
          continue;
        }
        deps[name] =
          dependency.kind === 'count' ? (Array.isArray(value) ? value.length : 0) : value;
        if (Array.isArray(deps[name])) {
          values.push(deps[name].length);
          for (const value of deps[name]) {
            values.push(value);
          }
        } else {
          values.push(deps[name]);
        }
      }
    } finally {
      // A boundary that caught a failed dependency must also observe its recovery.
      if (track) {
        mergeViewCoverage(coverage, computedCoverage);
      }
    }
    if (
      previous &&
      previous.values.length === values.length &&
      values.every((value, index) => Object.is(value, previous.values[index]))
    ) {
      previous.changes = 0;
      previous.coverage = track ? computedCoverage : undefined;
      previous.dependencies = track
        ? this.viewCache.capture(computedCoverage, previous.dependencies)
        : undefined;
      return previous.result;
    }
    const result = definition.resolve(
      Object.freeze({ ...deps }),
      Object.freeze(deps),
      undefined,
      args,
    );
    if (result && typeof result === 'object' && 'then' in result) {
      throw new Error(`fate: Client memo field '${type}.${field}' must be synchronous.`);
    }
    // A computation whose inputs change on every read cannot benefit from a
    // revision shortcut. Stop rebuilding that index after repeated misses;
    // stable reads above enable it again. The hot fallback writes dependency
    // coverage straight into its caller, as an uncached computation would.
    const changes = previous ? Math.min(2, previous.changes + 1) : 0;
    const next = {
      changes,
      coverage: track ? computedCoverage : undefined,
      dependencies:
        changes < 2 ? this.viewCache.capture(computedCoverage, previous?.dependencies) : undefined,
      key,
      result,
      values,
    };
    if (cached && !('key' in cached)) {
      cached.set(key, next);
    } else {
      this.computedCache.set(
        id,
        cached && cached.key !== key
          ? new Map([
              [cached.key, cached],
              [key, next],
            ])
          : next,
      );
    }
    return result;
  }

  collect(id: EntityId) {
    this.computedCache.delete(id);
  }

  prepare(
    key: string,
    input: unknown,
    executeRemoteMutation: (
      key: string,
      input: unknown,
      options?: Pick<MutationOptions<any>, 'select' | 'view'>,
    ) => Promise<{ plan?: SelectionPlan; result: unknown }>,
  ) {
    const definition = this.mutations.get(key);
    if (!definition) {
      return;
    }
    const patches = new Map<EntityId, { data: AnyRecord | null }>();
    // Track identities on materialized references: a custom getId can depend on
    // server fields that are absent after restoring a persisted relationship.
    const materializedIds = new WeakMap<AnyRecord, string | number>();
    const writes: Array<ClientStateWrite> = [];
    let active = true;
    const assertActive = () => {
      if (!active) {
        throw new Error('fate: Client mutation context has already settled.');
      }
    };
    // Keep a normalized overlay so a write through one relationship is immediately
    // visible through every other relationship, without publishing partial changes.
    const stage = (
      type: string,
      id: string | number,
      value: AnyRecord,
      kind: WriteKind,
      visiting = new WeakSet<AnyRecord>(),
      plan?: SelectionPlan,
      prefix?: string,
    ) => {
      const entityId = toEntityId(type, id);
      const ref = createNodeRef(entityId);
      if (visiting.has(value)) {
        return ref;
      }
      visiting.add(value);
      const remote = kind === 'remote';
      const previous = patches.get(entityId);
      const existing = this.client.store.confirmedRecord(entityId);
      // A relationship replacement can create or update client records too.
      // Capture that intent before another tab changes the target during mutateRemote.
      if (kind === 'nested' && this.localTypes.has(type)) {
        kind = (previous ? previous.data : existing) ? 'update' : 'create';
      }
      const initial =
        !previous?.data && !existing && this.definitions.has(type)
          ? { ...this.initial(type, id), ...this.savedRecords.get(entityId) }
          : undefined;
      const storedId =
        (remote ? value.id : undefined) ??
        previous?.data?.id ??
        existing?.id ??
        (!previous?.data && !existing ? value.id : undefined) ??
        id;
      const data = { ...previous?.data, __typename: type, id: storedId } as AnyRecord;
      patches.set(entityId, { data });
      // Preserve each write's selection while the overlay uses normalized field keys.
      const write: AnyRecord = { __typename: type, id: storedId };
      writes.push({ data: write, id: entityId, kind, plan, prefix });
      const config = this.client.getTypeConfig(type);
      const fields = initial ? { ...initial, ...value } : value;
      for (const key of Object.keys(fields)) {
        const entry = fields[key];
        const name = schemaField(key);
        const path = prefix ? `${prefix}.${key}` : key;
        if (
          key === '__typename' ||
          key === 'id' ||
          (!remote && (!this.isLocalField(type, name) || this.isComputed(type, name)))
        ) {
          continue;
        }
        const descriptor = config.fields?.[name];
        const child =
          descriptor && descriptor !== 'scalar'
            ? 'type' in descriptor
              ? descriptor.type
              : 'listOf' in descriptor
                ? descriptor.listOf
                : undefined
            : undefined;
        const normalize = (node: unknown): unknown => {
          if (!isRecord(node) || isNodeRef(node)) {
            return node;
          }
          const concrete = typeof node.__typename === 'string' ? node.__typename : child!;
          const childId =
            materializedIds.get(node) ?? this.client.getTypeConfig(concrete).getId(node) ?? node.id;
          if (typeof childId !== 'string' && typeof childId !== 'number') {
            throw new Error(`fate: A related '${concrete}' record needs an id.`);
          }
          return stage(concrete, childId, node, remote ? 'remote' : 'nested', visiting, plan, path);
        };
        const connection =
          descriptor &&
          descriptor !== 'scalar' &&
          'listOf' in descriptor &&
          isRecord(entry) &&
          Array.isArray(entry.items)
            ? {
                ...entry,
                items: entry.items.map((item: any) => ({ ...item, node: normalize(item.node) })),
              }
            : undefined;
        const normalized = connection
          ? connection.items.map(({ node }) => node)
          : child
            ? Array.isArray(entry)
              ? entry.map(normalize)
              : normalize(entry)
            : entry;
        // Commit needs the page metadata; reads see the normalized list of nodes.
        write[key] = connection ?? normalized;
        data[getFieldKey(path, plan)] = normalized;
      }
      visiting.delete(value);
      return ref;
    };
    const copyRecord = (record: AnyRecord | undefined, seen: Set<string>, result: AnyRecord) => {
      if (record) {
        for (const key of Object.keys(record)) {
          if (!isFieldFailure(record[key])) {
            setRecordValue(result, key, materialize(record[key], seen));
          }
        }
      }
      return result;
    };
    const materialize = (value: unknown, seen = new Set<string>()): any => {
      if (value === null || typeof value !== 'object') {
        return value;
      }
      if (isNodeRef(value)) {
        const id = getNodeRefId(value);
        const staged = patches.get(id);
        if (staged?.data === null) {
          return null;
        }
        const { id: rawId, type } = parseEntityId(id);
        const saved = this.savedReferences.get(id);
        const existing = this.client.store.confirmedRecord(id);
        const record =
          saved?.record || staged?.data
            ? { ...saved?.record, ...existing, ...staged?.data }
            : existing;
        const result: AnyRecord = { __typename: type, id: saved?.id ?? rawId };
        if (seen.has(id)) {
          if (record && Object.hasOwn(record, 'id')) {
            result.id = record.id;
          }
        } else {
          seen.add(id);
          copyRecord(record, seen, result);
          seen.delete(id);
        }
        // Client-owned identities always use `id`. Only server references need
        // a side table for custom identities or partially restored records.
        if (!this.localTypes.has(type)) {
          materializedIds.set(result, saved?.id ?? rawId);
        }
        return result;
      }
      if (Array.isArray(value)) {
        const result: Array<unknown> = [];
        for (let index = 0; index < value.length; index++) {
          if (!(index in value)) {
            continue;
          }
          const entry = value[index];
          if (!isNodeRef(entry) || patches.get(getNodeRefId(entry))?.data !== null) {
            result.push(materialize(entry, seen));
          }
        }
        return result;
      }
      if (isDate(value)) {
        return new Date(value.getTime());
      }
      return copyRecord(value as AnyRecord, seen, {});
    };
    // Existence checks must not materialize an entity's entire related graph.
    const has = (type: string, id: string | number) => {
      assertActive();
      const entityId = toEntityId(type, id);
      const staged = patches.get(entityId);
      return staged ? staged.data !== null : Boolean(this.client.store.confirmedRecord(entityId));
    };
    const get = (type: string, id: string | number, fields?: ReadonlyArray<string>) => {
      assertActive();
      const entityId = toEntityId(type, id);
      const staged = patches.get(entityId);
      if (staged?.data === null) {
        return undefined;
      }
      const existing = this.client.store.confirmedRecord(entityId);
      if (!existing && !staged) {
        return undefined;
      }
      const record: AnyRecord = { id, ...existing, ...staged?.data, __typename: type };
      if (!fields) {
        return materialize(record);
      }
      const selected: AnyRecord = {};
      for (const field of fields) {
        if (Object.hasOwn(record, field)) {
          setRecordValue(selected, field, record[field]);
        }
      }
      return materialize(selected);
    };
    const update = (
      type: string,
      id: string | number,
      data: AnyRecord,
      create = false,
      snapshot = true,
    ) => {
      assertActive();
      if (!create && !has(type, id)) {
        throw new Error(`fate: Cannot update missing client record '${type}:${id}'.`);
      }
      for (const name of Object.keys(data)) {
        if (name === 'id' || name === '__typename') {
          continue;
        }
        if (
          !this.definitions.get(type)?.view.fields[name] ||
          isComputed(this.definitions.get(type)?.view.fields[name])
        ) {
          throw new Error(`fate: '${type}.${name}' is not a stored client field.`);
        }
      }
      stage(type, id, data, create ? 'create' : 'update');
      return snapshot ? get(type, id) : undefined;
    };
    const changeList = (
      operation: 'append' | 'remove',
      type: string,
      id: string | number,
      field: string,
      ...ids: Array<string | number>
    ) => {
      if (!has(type, id)) {
        throw new Error(`fate: Cannot update missing client record '${type}:${id}'.`);
      }
      const descriptor = this.client.getTypeConfig(type).fields?.[field];
      if (
        !this.definitions.get(type)?.view.fields[field] ||
        !descriptor ||
        descriptor === 'scalar' ||
        !('listOf' in descriptor)
      ) {
        throw new Error(`fate: '${type}.${field}' is not a stored client list.`);
      }
      if (!ids.length) {
        return;
      }
      const owner = toEntityId(type, id);
      const staged = patches.get(owner)?.data;
      const previous =
        staged && Object.hasOwn(staged, field)
          ? staged[field]
          : this.client.store.confirmedRecord(owner)?.[field];
      let members = Array.isArray(previous)
        ? previous.filter((ref) => isNodeRef(ref) && patches.get(getNodeRefId(ref))?.data !== null)
        : [];
      const size = members.length;
      const changed = new Set(ids.map((id) => toEntityId(descriptor.listOf, id)));
      if (operation === 'remove') {
        members = members.filter((ref) => !changed.has(getNodeRefId(ref)));
      } else {
        const seen = new Set(members.map(getNodeRefId));
        for (const memberId of ids) {
          const member = toEntityId(descriptor.listOf, memberId);
          if (!seen.has(member)) {
            if (!has(descriptor.listOf, memberId)) {
              throw new Error(
                `fate: Cannot append missing record '${member}' to '${type}.${field}'.`,
              );
            }
            members.push(createNodeRef(member));
            seen.add(member);
          }
        }
      }
      if (members.length !== size) {
        patches.set(owner, { data: { ...staged, [field]: members } });
      }
      writes.push(
        operation === 'append'
          ? { append: { field, members: changed }, id: owner }
          : { id: owner, remove: { field, members: changed } },
      );
    };
    const execute = (onRemote?: () => void) =>
      definition.resolve({
        input: definition.input ? definition.input.parse(input) : input,
        mutateRemote: async (name, remoteInput, options) => {
          assertActive();
          onRemote?.();
          const { plan, result } = await executeRemoteMutation(name, remoteInput, options);
          assertActive();
          const type = this.client.getMutationEntity(name);
          if (type && type !== '__value__' && isRecord(result)) {
            const concrete = this.client.resolveEntityType(type, result);
            const id = this.client.getTypeConfig(concrete).getId(result);
            stage(concrete, id, result, 'remote', undefined, plan);
          }
          return result as any;
        },
        store: {
          append: (type, id, field, ...ids) => changeList('append', type, id, field, ...ids),
          create: (type, data) => {
            if (!this.localTypes.has(type)) {
              throw new Error(`fate: Cannot create server type '${type}' locally.`);
            }
            const id = (data as AnyRecord).id as string | number;
            if (typeof id !== 'string' && typeof id !== 'number') {
              throw new Error('fate: A client record needs an id.');
            }
            if (has(type, id)) {
              throw new Error(`fate: Client record '${type}:${id}' already exists.`);
            }
            return update(type, id, { ...this.initial(type, id), ...(data as AnyRecord) }, true);
          },
          delete: (type, id) => {
            assertActive();
            if (!this.localTypes.has(type)) {
              throw new Error(`fate: Cannot delete server type '${type}' locally.`);
            }
            const entityId = toEntityId(type, id);
            patches.set(entityId, { data: null });
            writes.push({ data: null, id: entityId });
          },
          get,
          has,
          patch: (type, id, data) => {
            update(type, id, data, false, false);
          },
          remove: (type, id, field, ...ids) => changeList('remove', type, id, field, ...ids),
          update,
        },
      });
    return {
      commit: () => {
        active = false;
        this.client.writeClientRecords(writes);
        if (this.client.store.isPreviewing) {
          for (const [id, { data }] of patches) {
            if (data) {
              this.client.store.capturePreviewAssignment(id, data);
            }
          }
        } else {
          patches.clear();
          writes.length = 0;
        }
      },
      execute,
      rollback: () => {
        active = false;
        patches.clear();
        writes.length = 0;
      },
    };
  }
}

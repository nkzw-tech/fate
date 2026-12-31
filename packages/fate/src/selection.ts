import {
  aliasedField,
  fragmentField,
  isAliasedSelection,
  isAliasedView,
  responseField,
  typeBranchField,
} from './alias.ts';
import { cloneArgs, getConnectionWindowIgnoreKeys, hashArgs, hashConnectionArgs } from './args.ts';
import { getDeferredSelection, isDeferredSelection } from './defer.ts';
import { boundaryMode, isBoundary, type BoundaryMode } from './error-boundary.ts';
import { keyPart } from './key.ts';
import { isRecord } from './record.ts';
import {
  AnyRecord,
  isViewTag,
  ViewRef,
  ViewsTag,
  type ConnectionLivePolicy,
  type Entity,
  type Selection,
  type View,
} from './types.ts';
import { getViewPayloadEntries, resolveView } from './view.ts';
import { isTypeBranch } from './viewFor.ts';
import { resolveConditionalSelection } from './when.ts';

type WalkContext = 'default' | 'connection';

export type DeferredRetention = Readonly<
  { ownerPath: string } & (
    | { field: string; key?: string; selection: unknown }
    | { plan: SelectionPlan }
  )
>;

export const deferredRetentionKey = (viewTag: string, path: string, field: string) =>
  keyPart(viewTag) + keyPart(path) + field;

/**
 * Representation of a composed selection including hashed args and the
 * flat set of field paths to read or fetch.
 * Shared plan contents are readonly; each caller owns its args map.
 */
export type SelectionPlan = {
  readonly args: Map<
    string,
    Readonly<{ hash: string; ignoreKeys?: ReadonlySet<string>; value: Readonly<AnyRecord> }>
  >;
  readonly boundaries?: ReadonlyMap<string, BoundaryMode>;
  readonly deferred?: ReadonlyArray<DeferredRetention>;
  readonly hasTypeBranches?: true;
  readonly live: ReadonlyMap<string, ConnectionLivePolicy>;
  readonly paths: ReadonlySet<string>;
};

const isConnectionSelection = (value: AnyRecord): boolean =>
  isRecord(value.items) && 'node' in value.items;

/**
 * Flattens a view into a `SelectionPlan`, expanding composed views and
 * partitioning nested args so the client can fetch exactly what is declared.
 */
type CachedPlan = Readonly<{
  plan: SelectionPlan;
  probes: ReadonlyArray<readonly [string, boolean]>;
}>;

const plans = new WeakMap<object, Array<CachedPlan>>();
const nestedPlans = new WeakMap<object, Array<CachedPlan>>();
const eagerPlans = new WeakMap<object, Array<CachedPlan>>();
const cachedArgs = new WeakMap<
  ReadonlySet<string>,
  { args: SelectionPlan['args']; used: boolean }
>();

// Callers can add dependencies to their copy of the argument map.
export function isCachedSelection({ args, paths }: SelectionPlan) {
  const original = cachedArgs.get(paths);
  if (original?.args.size !== args.size) {
    return false;
  }
  for (const [path, entry] of args) {
    if (original.args.get(path) !== entry) {
      return false;
    }
  }
  // Only retain compiled metadata for views that actually receive another response.
  if (!original.used) {
    original.used = true;
    return false;
  }
  return true;
}

type PlanOptions = { deferred?: 'include'; includeNestedViews?: boolean };

/** Gets the field paths and dependencies required to read a view. */
export const getSelectionPlan = <T extends Entity, S extends Selection<T>, V extends View<T, S>>(
  viewComposition: V,
  ref: ViewRef<T['__typename']> | null,
  options?: PlanOptions,
): SelectionPlan => {
  const names = ref?.[ViewsTag];
  const hasView = (tag: string) => !ref || Boolean(names?.has(tag));
  if (typeof viewComposition !== 'object' || viewComposition === null) {
    return createSelectionPlan(viewComposition, ref, hasView, options);
  }
  const cache =
    options?.deferred === 'include'
      ? eagerPlans
      : options?.includeNestedViews
        ? nestedPlans
        : plans;
  let entries = cache.get(viewComposition);
  let cached = entries?.find(({ probes }) =>
    probes.every(([tag, included]) => hasView(tag) === included),
  );
  if (!cached) {
    const probes: Array<readonly [string, boolean]> = [];
    const plan = createSelectionPlan(
      viewComposition,
      ref,
      (tag) => {
        const included = hasView(tag);
        probes.push([tag, included]);
        return included;
      },
      options,
    );
    cached = { plan, probes };
    cachedArgs.set(plan.paths, { args: plan.args, used: false });
    if (!entries) {
      entries = [];
      cache.set(viewComposition, entries);
    }
    entries.push(cached);
  }
  return { ...cached.plan, args: new Map(cached.plan.args) };
};

const createSelectionPlan = <T extends Entity, S extends Selection<T>, V extends View<T, S>>(
  viewComposition: V,
  ref: ViewRef<T['__typename']> | null,
  hasView: (tag: string) => boolean,
  options?: PlanOptions,
): SelectionPlan => {
  const args = new Map<
    string,
    { hash: string; ignoreKeys?: ReadonlySet<string>; value: AnyRecord }
  >();
  let boundaries: Map<string, BoundaryMode> | undefined;
  const live = new Map<string, ConnectionLivePolicy>();
  const deferred: Array<DeferredRetention> = [];
  const paths = new Set<string>();
  const responsePaths = new Map<string, string>();
  let hasTypeBranches: true | undefined;

  const assignArgs = (path: string, value: AnyRecord, ignoreKeys?: ReadonlySet<string>) => {
    const previous = args.get(path);
    if (previous && hashArgs(previous.value) !== hashArgs(value)) {
      throw new Error(`fate: Conflicting arguments for '${path}'. Use distinct aliases.`);
    }
    const hash = ignoreKeys ? hashConnectionArgs(value, ignoreKeys) : hashArgs(value);
    args.set(path, { hash, ignoreKeys, value });
  };

  const walk = (
    selection: AnyRecord,
    prefix: string | null,
    context: WalkContext = 'default',
    namespace: ReadonlyArray<string> = [],
    type?: string,
    viewTag?: string,
    viewPath = '',
    responsePrefix = prefix,
  ) => {
    if (prefix === null && context !== 'connection' && isConnectionSelection(selection)) {
      if (selection.live && isRecord(selection.live)) {
        live.set('', {
          append: selection.live.append === 'visible' ? 'visible' : 'edge',
          prepend: selection.live.prepend === 'visible' ? 'visible' : 'edge',
        });
      }
      if (selection.args && isRecord(selection.args)) {
        const clonedArgs = cloneArgs(selection.args, 'args');
        const ignoreKeys =
          isRecord(selection.items) && isRecord(selection.items.node)
            ? getConnectionWindowIgnoreKeys(clonedArgs)
            : undefined;
        assignArgs('', clonedArgs, ignoreKeys);
      }

      const { args: _args, live: _live, ...withoutArgs } = selection;
      walk(withoutArgs, prefix, 'connection', namespace, type, viewTag, viewPath, responsePrefix);
      return;
    }

    for (const [key, conditionalValue] of Object.entries(selection)) {
      const rawValue = resolveConditionalSelection(conditionalValue);
      if (rawValue === undefined) {
        continue;
      }
      if (isTypeBranch(rawValue)) {
        hasTypeBranches = true;
        // Identity is enough when the concrete view has only deferred fields.
        paths.add(prefix ? `${prefix}.__typename` : '__typename');
        walk(
          rawValue.view,
          prefix,
          context,
          namespace,
          rawValue.type,
          viewTag,
          viewPath,
          responsePrefix,
        );
        continue;
      }
      if (isAliasedView(rawValue)) {
        aliasedField(key, key);
        for (const [tag, payload] of getViewPayloadEntries(rawValue.view)) {
          walk(payload.select, prefix, context, [...namespace, key], type, tag, '', responsePrefix);
        }
        continue;
      }
      const selectionValue = isAliasedSelection(rawValue) ? rawValue.selection : rawValue;
      const selected =
        options?.deferred === 'include' && isDeferredSelection(selectionValue)
          ? getDeferredSelection(selectionValue)
          : selectionValue;
      const boundary = isBoundary(selected) ? selected : undefined;
      const value = boundary ? boundary.selection : selected;
      const sourceField = isAliasedSelection(rawValue) ? rawValue.field : key;
      const resultField = isAliasedSelection(rawValue) ? aliasedField(key, sourceField) : key;
      // Alias the first schema field of each named fragment. Its children share the
      // usual normalized schema-field/argument keys when the response is written.
      let field =
        namespace.length && !isViewTag(key)
          ? fragmentField(namespace, key, sourceField)
          : resultField;
      if (type && !isViewTag(key)) {
        field = typeBranchField(type, field);
      }
      const valueType = typeof value;
      if (valueType === 'function') {
        throw new Error('fate: Bind the view parameters before using a view in a selection.');
      }
      const path = prefix ? `${prefix}.${field}` : field;
      const localPath = viewPath ? `${viewPath}.${key}` : key;

      if (boundary) {
        (boundaries ??= new Map()).set(path, boundaryMode(boundary));
      }
      if (context === 'connection') {
        if (key === 'args' || key === 'live' || key === 'pagination') {
          continue;
        }

        if (key === 'items' && isRecord(value)) {
          if (isRecord(value.node)) {
            const node = value.node;
            if (isBoundary(node)) {
              (boundaries ??= new Map()).set(prefix ? prefix + '.*' : '*', boundaryMode(node));
            }
            walk(
              (isBoundary(node) ? node.selection : node) as AnyRecord,
              prefix,
              'default',
              [],
              undefined,
              viewTag,
              viewPath,
              responsePrefix,
            );
          }
          continue;
        }
      }

      const aliased = path.includes(':');
      const responsePath = !aliased
        ? path
        : responsePrefix
          ? `${responsePrefix}.${responseField(field)}`
          : responseField(field);
      if (!isViewTag(key) && !isDeferredSelection(value)) {
        const previous = responsePaths.get(responsePath);
        if (previous && previous !== path) {
          throw new Error(`fate: Conflicting alias selections for '${responsePath}'.`);
        }
        if (
          previous &&
          options?.deferred === 'include' &&
          args.has(path) !== (isRecord(value) && isRecord(value.args))
        ) {
          throw new Error(`fate: Conflicting arguments for '${path}'. Use distinct aliases.`);
        }
        responsePaths.set(responsePath, path);
      }

      if (valueType === 'boolean') {
        if (value) {
          paths.add(path);
        }
        continue;
      }

      if (isDeferredSelection(value)) {
        // A deferred read starts a new plan at this entity. Its arguments
        // participate in retention but must stay out of the eager request.
        deferred.push({
          field: sourceField,
          key: viewTag ? deferredRetentionKey(viewTag, localPath, sourceField) : undefined,
          ownerPath: prefix ?? '',
          selection: getDeferredSelection(value),
        });
        continue;
      }

      if (isViewTag(key)) {
        if (type || options?.includeNestedViews || hasView(key)) {
          walk(
            (value as { select: AnyRecord }).select,
            prefix,
            context,
            namespace,
            type,
            key,
            '',
            responsePrefix,
          );
        }
        continue;
      }

      if (isRecord(value)) {
        const selectionObject = value;

        if (isConnectionSelection(selectionObject)) {
          if (selectionObject.live && isRecord(selectionObject.live)) {
            live.set(path, {
              append: selectionObject.live.append === 'visible' ? 'visible' : 'edge',
              prepend: selectionObject.live.prepend === 'visible' ? 'visible' : 'edge',
            });
          }
          if (selectionObject.args && isRecord(selectionObject.args)) {
            const clonedArgs = cloneArgs(selectionObject.args, path);
            const ignoreKeys =
              isRecord(selectionObject.items) && isRecord(selectionObject.items.node)
                ? getConnectionWindowIgnoreKeys(clonedArgs)
                : undefined;
            assignArgs(path, clonedArgs, ignoreKeys);
          }

          const { args: _ignored, live: _live, ...withoutArgs } = selectionObject;
          walk(withoutArgs, path, 'connection', [], undefined, viewTag, localPath, responsePath);
          continue;
        }

        const hasArgs = selectionObject.args && isRecord(selectionObject.args);
        let selectionWithoutArgs = selectionObject;
        if (hasArgs) {
          const clonedArgs = cloneArgs(selectionObject.args as AnyRecord, path);
          const ignoreKeys =
            isRecord(selectionObject.items) && isRecord(selectionObject.items?.node)
              ? getConnectionWindowIgnoreKeys(clonedArgs)
              : undefined;
          assignArgs(path, clonedArgs, ignoreKeys);
          const { args: _args, ...rest } = selectionObject;
          selectionWithoutArgs = rest;
        }

        const hasEntries = Object.keys(selectionWithoutArgs).length > 0;
        if (hasEntries) {
          walk(
            selectionWithoutArgs,
            path,
            'default',
            [],
            undefined,
            viewTag,
            localPath,
            responsePath,
          );
        } else if (hasArgs) {
          paths.add(path);
        }
      }
    }
  };

  const payloads = getViewPayloadEntries(resolveView(viewComposition, ref)).filter(([tag]) =>
    hasView(tag),
  );
  if (payloads.length === 0 && isRecord(viewComposition)) {
    walk(viewComposition, null);
  } else {
    for (const [tag, payload] of payloads) {
      walk(payload.select, null, 'default', [], undefined, tag);
    }
  }

  return {
    args,
    ...(boundaries && { boundaries }),
    ...(deferred.length ? { deferred } : null),
    ...(hasTypeBranches ? { hasTypeBranches } : null),
    live,
    paths,
  };
};

export const getDeferredSelectionPlan = (field: string, selection: unknown): SelectionPlan => {
  const syntheticView = { [field]: selection } as View<any, any>;
  return getSelectionPlan(syntheticView, null);
};

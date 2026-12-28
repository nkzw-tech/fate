import { FieldFailure, isFieldFailure, isFieldError, publicFieldError } from './field-errors.ts';
import { decodedMasks, emptyMask, fromPaths, maskChild, type FieldMask } from './mask.ts';
import { createNodeRef, getNodeRefId, isNodeRef } from './node-ref.ts';
import {
  isOptimisticFieldKey,
  isOptimisticSnapshot,
  optimisticFieldKey,
  optimisticFieldPath,
  type OptimisticSnapshot,
} from './optimistic-snapshot.ts';
import type { List, StoreHydrationState } from './store.ts';
import type { AnyRecord } from './types.ts';

/** JSON-safe opaque value contained in a dehydrated fate snapshot. */
type FateSerializedValue =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<FateSerializedValue>
  | Readonly<{ [key: string]: FateSerializedValue }>;

/** Versioned, JSON-safe durable cache snapshot produced by `FateClient.dehydrate()`. */
declare const hydrationScopeBrand: unique symbol;

export type FateDehydratedState<Scope extends string = string> = Readonly<{
  data: FateSerializedValue;
  readonly [hydrationScopeBrand]?: Scope;
  scope: Scope;
  version: 1;
}>;

/** Controls how `FateClient.hydrate()` reconciles a snapshot with browser cache state. */
export type HydrateOptions = Readonly<{
  /**
   * `preserve-existing` can run while requests are in flight. It keeps browser
   * values and list windows except for data restored from disk, which yields
   * to the snapshot. `replace` treats the snapshot as authoritative and throws
   * while requests are pending.
   *
   * @defaultValue 'preserve-existing'
   */
  merge?: 'preserve-existing' | 'replace' | undefined;
}>;

/** Resource limits applied while encoding and decoding hydration snapshots. */
export type HydrationLimits = Readonly<{
  /** Maximum number of entries in any encoded array or object. */
  maxCollectionLength: number;
  /** Maximum number of encoded values in a hydration snapshot. */
  maxNodes: number;
  /** Maximum length of an encoded string, object key, or bigint payload. */
  maxStringLength: number;
}>;

export type HydrationLimitOptions = {
  readonly [K in keyof HydrationLimits]?: number | undefined;
};

export type ClientHydrationState = Readonly<{
  hasFieldFailures?: true;
  missingIds?: ReadonlyArray<readonly [string, string | number]>;
  rootLists: ReadonlyArray<readonly [string, ReadonlyArray<string>]>;
  rootRequests: ReadonlyArray<readonly [string, string | null]>;
  rootValues?: ReadonlyArray<readonly [string, unknown]>;
  store: StoreHydrationState;
}>;

type EncodedValue = ReadonlyArray<FateSerializedValue>;

const maxDepth = 64;
const packedOptimisticFields = '\0fate:optimistic-fields';

export const resolveHydrationLimits = ({
  maxCollectionLength = 100_000,
  maxNodes = 250_000,
  maxStringLength = 1_000_000,
}: HydrationLimitOptions = {}): HydrationLimits => {
  const result = { maxCollectionLength, maxNodes, maxStringLength };
  for (const [key, value] of Object.entries(result)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`fate: Hydration limit '${key}' must be a positive integer.`);
    }
  }
  return result;
};

// Stored string values are already budgeted in bytes. Keep structural limits
// (including keys and bigint payloads) identical to hydration.
type CodecLimits = HydrationLimitOptions | 'persistence';
const storageLimits = resolveHydrationLimits();

export class HydrationEncodingError extends Error {}

const error = (path: string, message: string): Error =>
  new HydrationEncodingError(`fate: Cannot serialize hydration value at '${path}': ${message}`);

const isPlainObject = (value: object): value is AnyRecord => {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isDenseArray = (value: ReadonlyArray<unknown>): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      return false;
    }
  }
  return true;
};

const isDate = (value: object): value is Date =>
  Object.prototype.toString.call(value) === '[object Date]' &&
  typeof (value as Date).getTime === 'function' &&
  typeof (value as Date).toISOString === 'function';

const packOptimisticFields = (entries: Array<[string, unknown]>) => {
  let groups: Map<OptimisticSnapshot, Array<string>> | undefined;
  for (const [key, value] of entries) {
    if (key === packedOptimisticFields) {
      return entries;
    }
    if (isOptimisticFieldKey(key) && isOptimisticSnapshot(value)) {
      groups ??= new Map();
      let fields = groups.get(value);
      if (!fields) {
        fields = [];
        groups.set(value, fields);
      }
      fields.push(key);
    }
  }
  if (!groups) {
    return entries;
  }
  const shared = [...groups].filter(([, fields]) => fields.length > 1);
  if (shared.length === 0) {
    return entries;
  }
  const packedKeys = new Set(shared.flatMap(([, fields]) => fields));
  return [
    ...entries.filter(([key]) => !packedKeys.has(key)),
    [
      packedOptimisticFields,
      shared.map(([stamp, fields]) => [stamp, fields.map(optimisticFieldPath)]),
    ],
  ] satisfies Array<[string, unknown]>;
};

// A path tree lists field names. An array after a name holds that field's children.
const pathTrees = new WeakMap<object, ReadonlyArray<FateSerializedValue>>();

const encodePathTree = (paths: ReadonlyArray<string>): Array<FateSerializedValue> | undefined => {
  const root: Array<FateSerializedValue> = [];
  const levels = [root];
  // The prefix of each open parent, including its trailing separator.
  const prefixes: Array<string> = [];
  for (const path of paths) {
    let depth = 0;
    while (depth < prefixes.length && path.startsWith(prefixes[depth])) {
      depth++;
    }
    if (depth < prefixes.length) {
      prefixes.length = depth;
      levels.length = depth + 1;
    }
    let start = depth ? prefixes[depth - 1].length : 0;
    for (let end = path.indexOf('.', start); end !== -1; end = path.indexOf('.', start)) {
      if (end === start || depth === maxDepth - 1) {
        return;
      }
      const children: Array<FateSerializedValue> = [];
      levels[depth++].push(path.slice(start, end), children);
      start = end + 1;
      prefixes.push(path.slice(0, start));
      levels.push(children);
    }
    if (start === path.length) {
      return;
    }
    levels[depth].push(start ? path.slice(start) : path);
  }
  return root;
};

export const encodeHydrationValue = (
  value: unknown,
  limits?: CodecLimits,
  compactOptimisticFields = false,
): FateSerializedValue => {
  const resolvedLimits = limits === 'persistence' ? storageLimits : resolveHydrationLimits(limits);
  const seen = new Set<object>();
  let nodes = 0;

  const encode = (entry: unknown, path: string, depth: number): EncodedValue => {
    nodes += 1;
    if (nodes > resolvedLimits.maxNodes) {
      throw error(path, `Maximum node count of ${String(resolvedLimits.maxNodes)} exceeded.`);
    }
    if (depth > maxDepth) {
      throw error(path, `Maximum depth of ${String(maxDepth)} exceeded.`);
    }

    if (entry === null) {
      return ['null'];
    }

    const type = typeof entry;
    if (typeof entry === 'string' || typeof entry === 'boolean') {
      if (
        typeof entry === 'string' &&
        limits !== 'persistence' &&
        entry.length > resolvedLimits.maxStringLength
      ) {
        throw error(
          path,
          `Maximum string length of ${String(resolvedLimits.maxStringLength)} exceeded.`,
        );
      }
      return [typeof entry, entry];
    }

    if (type === 'number') {
      if (Number.isNaN(entry)) {
        return ['number', 'NaN'];
      }
      if (entry === Infinity) {
        return ['number', 'Infinity'];
      }
      if (entry === -Infinity) {
        return ['number', '-Infinity'];
      }
      if (Object.is(entry, -0)) {
        return ['number', '-0'];
      }
      return ['number', entry as number];
    }

    if (type === 'undefined') {
      return ['undefined'];
    }

    if (type === 'bigint') {
      const bigint = String(entry);
      if (bigint.length > resolvedLimits.maxStringLength) {
        throw error(
          path,
          `Maximum string length of ${String(resolvedLimits.maxStringLength)} exceeded.`,
        );
      }
      return ['bigint', bigint];
    }

    if (type === 'function' || type === 'symbol') {
      throw error(path, `Received unsupported '${type}' value.`);
    }

    if (!entry || typeof entry !== 'object') {
      throw error(path, `Received unsupported '${type}' value.`);
    }

    const tree = pathTrees.get(entry);
    if (tree) {
      const paths = entry as ReadonlyArray<string>;
      if (paths.length > resolvedLimits.maxCollectionLength) {
        throw error(
          path,
          `Maximum collection length of ${String(resolvedLimits.maxCollectionLength)} exceeded.`,
        );
      }
      nodes += paths.length;
      if (nodes > resolvedLimits.maxNodes) {
        throw error(path, `Maximum node count of ${String(resolvedLimits.maxNodes)} exceeded.`);
      }
      for (const field of paths) {
        if (field.length > resolvedLimits.maxStringLength) {
          throw error(
            path,
            `Maximum string length of ${String(resolvedLimits.maxStringLength)} exceeded.`,
          );
        }
      }
      return ['paths', tree];
    }
    if (isFieldFailure(entry)) {
      return ['failure', encode(entry.errors, path, depth + 1)];
    }
    if (isNodeRef(entry)) {
      const id = getNodeRefId(entry);
      if (id.length > resolvedLimits.maxStringLength) {
        throw error(
          path,
          `Maximum string length of ${String(resolvedLimits.maxStringLength)} exceeded.`,
        );
      }
      return ['ref', id];
    }

    if (isDate(entry)) {
      if (Number.isNaN(entry.getTime())) {
        throw error(path, `Received an invalid Date.`);
      }
      return ['date', entry.toISOString()];
    }

    if (seen.has(entry)) {
      throw error(path, `Circular references are not supported.`);
    }

    seen.add(entry);
    try {
      if (Array.isArray(entry)) {
        if (!isDenseArray(entry)) {
          throw error(path, `Sparse arrays are not supported.`);
        }
        if (entry.length > resolvedLimits.maxCollectionLength) {
          throw error(
            path,
            `Maximum collection length of ${String(resolvedLimits.maxCollectionLength)} exceeded.`,
          );
        }
        return [
          'array',
          entry.map((item, index) => encode(item, `${path}[${String(index)}]`, depth + 1)),
        ];
      }

      if (!isPlainObject(entry)) {
        throw error(path, `Received unsupported '${entry.constructor?.name ?? 'object'}' value.`);
      }

      if (Object.getOwnPropertySymbols(entry).length > 0) {
        throw error(path, `Received an unsupported symbol-keyed property.`);
      }

      const entries = Object.entries(entry);
      if (entries.length > resolvedLimits.maxCollectionLength) {
        throw error(
          path,
          `Maximum collection length of ${String(resolvedLimits.maxCollectionLength)} exceeded.`,
        );
      }
      return [
        'object',
        (compactOptimisticFields ? packOptimisticFields(entries) : entries).map(([key, item]) => {
          if (key.length > resolvedLimits.maxStringLength) {
            throw error(
              path,
              `Maximum string length of ${String(resolvedLimits.maxStringLength)} exceeded.`,
            );
          }
          return [key, encode(item, `${path}.${key}`, depth + 1)];
        }),
      ];
    } finally {
      seen.delete(entry);
    }
  };

  return encode(value, 'data', 0);
};

const invalidPayload = (path: string): Error =>
  new Error(`fate: Invalid hydration payload at '${path}'.`);

const tagLengths = {
  array: 2,
  bigint: 2,
  boolean: 2,
  date: 2,
  failure: 2,
  null: 1,
  number: 2,
  object: 2,
  paths: 2,
  ref: 2,
  string: 2,
  undefined: 1,
};

export const decodeHydrationValue = (
  value: FateSerializedValue,
  limits?: CodecLimits,
  compactOptimisticFields = false,
  onFailure?: () => void,
): unknown => {
  const resolvedLimits = limits === 'persistence' ? storageLimits : resolveHydrationLimits(limits);
  let nodes = 0;
  // Locations only matter in errors, so a failed decode runs again to report one.
  let locate = false;

  type DecodedValue =
    | null
    | undefined
    | string
    | boolean
    | number
    | bigint
    | Date
    | FieldFailure
    | ReturnType<typeof createNodeRef>
    | Array<DecodedValue>
    | AnyRecord;
  const decode = (entry: FateSerializedValue, path: string, depth: number): DecodedValue => {
    nodes += 1;
    if (
      nodes > resolvedLimits.maxNodes ||
      depth > maxDepth ||
      !Array.isArray(entry) ||
      typeof entry[0] !== 'string'
    ) {
      throw invalidPayload(path);
    }

    const [tag, payload] = entry;
    if (
      !Object.hasOwn(tagLengths, tag) ||
      entry.length !== tagLengths[tag as keyof typeof tagLengths]
    ) {
      throw invalidPayload(path);
    }

    switch (tag) {
      case 'null':
        return null;
      case 'undefined':
        return undefined;
      case 'string':
        if (
          typeof payload !== 'string' ||
          (limits !== 'persistence' && payload.length > resolvedLimits.maxStringLength)
        ) {
          throw invalidPayload(path);
        }
        return payload;
      case 'boolean':
        if (typeof payload !== 'boolean') {
          throw invalidPayload(path);
        }
        return payload;
      case 'number':
        if (typeof payload === 'number') {
          if (!Number.isFinite(payload) || Object.is(payload, -0)) {
            throw invalidPayload(path);
          }
          return payload;
        }
        if (payload === 'NaN') {
          return Number.NaN;
        }
        if (payload === 'Infinity') {
          return Infinity;
        }
        if (payload === '-Infinity') {
          return -Infinity;
        }
        if (payload === '-0') {
          return -0;
        }
        throw invalidPayload(path);
      case 'bigint':
        if (typeof payload !== 'string' || payload.length > resolvedLimits.maxStringLength) {
          throw invalidPayload(path);
        }
        try {
          const bigint = BigInt(payload);
          if (String(bigint) !== payload) {
            throw invalidPayload(path);
          }
          return bigint;
        } catch {
          throw invalidPayload(path);
        }
      case 'date': {
        if (typeof payload !== 'string' || payload.length > resolvedLimits.maxStringLength) {
          throw invalidPayload(path);
        }
        const date = new Date(payload);
        if (Number.isNaN(date.getTime()) || date.toISOString() !== payload) {
          throw invalidPayload(path);
        }
        return date;
      }
      case 'failure': {
        const errors = decode(payload, path, depth + 1);
        if (!Array.isArray(errors) || !errors.length || !errors.every(isFieldError)) {
          throw invalidPayload(path);
        }
        onFailure?.();
        return new FieldFailure(errors.map(publicFieldError));
      }
      case 'paths': {
        const paths: Array<string> = [];
        let repeated = false;
        const expand = (
          level: FateSerializedValue,
          prefix: string,
          nesting: number,
          mask: FieldMask,
        ) => {
          if (
            !Array.isArray(level) ||
            !isDenseArray(level) ||
            level.length > resolvedLimits.maxCollectionLength * 2 ||
            nesting >= maxDepth
          ) {
            throw invalidPayload(path);
          }
          for (let i = 0; i < level.length; i++) {
            const name = level[i];
            if (typeof name !== 'string' || !name || name.includes('.')) {
              throw invalidPayload(path);
            }
            const field = prefix + name;
            if (field.length > resolvedLimits.maxStringLength) {
              throw invalidPayload(path);
            }
            let child = mask.children.get(name);
            if (child) {
              repeated = true;
            } else {
              child = maskChild(mask, name);
            }
            if (Array.isArray(level[i + 1])) {
              if (!(level[i + 1] as ReadonlyArray<unknown>).length) {
                throw invalidPayload(path);
              }
              expand(level[++i], field + '.', nesting + 1, child);
            } else {
              if (
                ++nodes > resolvedLimits.maxNodes ||
                paths.push(field) > resolvedLimits.maxCollectionLength
              ) {
                throw invalidPayload(path);
              }
              child.all = true;
            }
          }
        };
        const mask = emptyMask();
        expand(payload, '', 0, mask);
        if (repeated && hasDuplicates(paths)) {
          throw invalidPayload(path);
        }
        decodedMasks.set(paths, repeated ? fromPaths(paths) : mask);
        return paths;
      }
      case 'ref':
        if (typeof payload !== 'string' || payload.length > resolvedLimits.maxStringLength) {
          throw invalidPayload(path);
        }
        return createNodeRef(payload);
      case 'array':
        if (
          !Array.isArray(payload) ||
          !isDenseArray(payload) ||
          payload.length > resolvedLimits.maxCollectionLength
        ) {
          throw invalidPayload(path);
        }
        return payload.map((item, index) =>
          decode(item, locate ? `${path}[${String(index)}]` : path, depth + 1),
        );
      case 'object': {
        if (!Array.isArray(payload) || payload.length > resolvedLimits.maxCollectionLength) {
          throw invalidPayload(path);
        }
        const result: AnyRecord = Object.create(null);
        for (const item of payload) {
          if (
            !Array.isArray(item) ||
            item.length !== 2 ||
            typeof item[0] !== 'string' ||
            item[0].length > resolvedLimits.maxStringLength
          ) {
            throw invalidPayload(path);
          }
          if (item[0] in result) {
            throw invalidPayload(path);
          }
          result[item[0]] = decode(item[1], locate ? `${path}.${item[0]}` : path, depth + 1);
        }
        if (compactOptimisticFields && Object.hasOwn(result, packedOptimisticFields)) {
          const packed = result[packedOptimisticFields];
          if (!Array.isArray(packed)) {
            throw invalidPayload(path);
          }
          delete result[packedOptimisticFields];
          let size = payload.length - 1;
          for (const group of packed) {
            if (
              !Array.isArray(group) ||
              group.length !== 2 ||
              !isOptimisticSnapshot(group[0]) ||
              !isStringArray(group[1])
            ) {
              throw invalidPayload(path);
            }
            for (const field of group[1]) {
              const key = optimisticFieldKey(field);
              if (
                key.length > resolvedLimits.maxStringLength ||
                Object.hasOwn(result, key) ||
                ++size > resolvedLimits.maxCollectionLength
              ) {
                throw invalidPayload(path);
              }
              result[key] = group[0];
            }
          }
        }
        return result;
      }
      default:
        throw invalidPayload(path);
    }
  };

  try {
    return decode(value, 'data', 0);
  } catch {
    nodes = 0;
    locate = true;
    return decode(value, 'data', 0);
  }
};

const isRecord = (value: unknown): value is AnyRecord => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || isNodeRef(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isStringArray = (value: unknown): value is Array<string> =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

const hasDuplicates = (values: ReadonlyArray<string>): boolean =>
  new Set(values).size !== values.length;

const isUniqueStringArray = (value: unknown): value is Array<string> =>
  isStringArray(value) && !hasDuplicates(value);

const hasOnlyKeys = (value: AnyRecord, keys: ReadonlySet<string>): boolean =>
  Object.keys(value).every((key) => keys.has(key));

const listKeys = new Set([
  'acknowledgedInsertions',
  'afterCursor',
  'beforeCursor',
  'backwardPageLimit',
  'cursors',
  'forwardPageLimit',
  'initialPageSize',
  'repeats',
  'ids',
  'insertedAfterIds',
  'insertedBeforeIds',
  'liveAfterIds',
  'liveBeforeIds',
  'pagination',
  'pendingAfterIds',
  'pendingBeforeIds',
  'stale',
  'unloaded',
  'windows',
]);
const paginationKeys = new Set(['hasNext', 'hasPrevious', 'nextCursor', 'previousCursor']);
const clientStateKeys = new Set(['missingIds', 'rootLists', 'rootRequests', 'rootValues', 'store']);
const storeStateKeys = new Set(['coverage', 'lists', 'records', 'sharedCoverage', 'stale']);

const isEntry = (value: unknown): value is [string, unknown] =>
  Array.isArray(value) && value.length === 2 && typeof value[0] === 'string';

const isOptionalLimit = (value: unknown): value is number | undefined =>
  value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 0);

const isPagination = (value: unknown): value is List['pagination'] =>
  value === undefined ||
  (isRecord(value) &&
    hasOnlyKeys(value, paginationKeys) &&
    typeof value.hasNext === 'boolean' &&
    typeof value.hasPrevious === 'boolean' &&
    (value.nextCursor === undefined || typeof value.nextCursor === 'string') &&
    (value.previousCursor === undefined || typeof value.previousCursor === 'string'));

const windowKeys = new Set(['end', 'size', 'start']);
const repeatKeys = new Set(['after', 'cursor', 'id']);
const isWindow = (window: unknown) =>
  isRecord(window) &&
  hasOnlyKeys(window, windowKeys) &&
  typeof window.size === 'number' &&
  isOptionalLimit(window.size) &&
  (window.start === undefined || typeof window.start === 'string') &&
  (window.end === undefined || typeof window.end === 'string');

const isList = (value: unknown): value is List => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, listKeys) ||
    !isStringArray(value.ids) ||
    (value.cursors !== undefined &&
      (!Array.isArray(value.cursors) || value.cursors.length !== value.ids.length))
  ) {
    return false;
  }

  return (
    (value.acknowledgedInsertions === undefined ||
      isUniqueStringArray(value.acknowledgedInsertions)) &&
    (value.afterCursor === undefined || typeof value.afterCursor === 'string') &&
    (value.beforeCursor === undefined || typeof value.beforeCursor === 'string') &&
    (value.cursors === undefined ||
      (Array.isArray(value.cursors) &&
        value.cursors.every((entry) => entry === undefined || typeof entry === 'string'))) &&
    (value.insertedAfterIds === undefined || isUniqueStringArray(value.insertedAfterIds)) &&
    (value.insertedBeforeIds === undefined || isUniqueStringArray(value.insertedBeforeIds)) &&
    (value.liveAfterIds === undefined || isUniqueStringArray(value.liveAfterIds)) &&
    (value.liveBeforeIds === undefined || isUniqueStringArray(value.liveBeforeIds)) &&
    isOptionalLimit(value.backwardPageLimit) &&
    isOptionalLimit(value.forwardPageLimit) &&
    isOptionalLimit(value.initialPageSize) &&
    isPagination(value.pagination) &&
    (value.pendingAfterIds === undefined || isUniqueStringArray(value.pendingAfterIds)) &&
    (value.pendingBeforeIds === undefined || isUniqueStringArray(value.pendingBeforeIds)) &&
    (value.stale === undefined || value.stale === true) &&
    (value.unloaded === undefined || value.unloaded === true) &&
    (value.repeats === undefined ||
      (Array.isArray(value.repeats) &&
        value.repeats.every(
          (edge) =>
            isRecord(edge) &&
            hasOnlyKeys(edge, repeatKeys) &&
            typeof edge.id === 'string' &&
            typeof edge.after === 'string' &&
            (edge.cursor === undefined || typeof edge.cursor === 'string'),
        ))) &&
    (value.windows === undefined ||
      (isRecord(value.windows) && Object.values(value.windows).every(isWindow)))
  );
};

const isFieldPath = (value: string): boolean =>
  value.length > 0 && value.split('.').every((segment) => segment.length > 0);

const isFieldPathArray = (value: unknown): value is Array<string> =>
  isUniqueStringArray(value) && value.every(isFieldPath);

const hasDuplicateEntries = (entries: ReadonlyArray<unknown>): boolean =>
  hasDuplicates(entries.map((entry) => (entry as [string, unknown])[0]));

/** Encode coverage as trees and store identical lists once. */
export const encodeClientHydrationState = (
  state: ClientHydrationState,
  limits?: CodecLimits,
  compactOptimisticFields = false,
) => {
  const { coverage } = state.store;
  if (!coverage.length) {
    return encodeHydrationValue(state, limits, compactOptimisticFields);
  }
  const byList = new Map<ReadonlyArray<string>, number>();
  const byContent = new Map<string, number>();
  const sharedCoverage: Array<ReadonlyArray<string>> = [];
  const entries = coverage.map(([id, paths]) => {
    let index = byList.get(paths);
    if (index !== undefined) {
      return [id, index];
    }
    const key = `${paths.length}:${paths[0]}:${paths[paths.length >> 1]}:${paths.at(-1)}`;
    index = byContent.get(key);
    const known = index === undefined ? undefined : sharedCoverage[index];
    if (known && (known.length !== paths.length || known.some((path, i) => path !== paths[i]))) {
      index = undefined;
    }
    if (index === undefined) {
      const tree = encodePathTree(paths);
      if (tree) {
        pathTrees.set(paths, tree);
      }
      index = sharedCoverage.push(paths) - 1;
      byContent.set(key, index);
    }
    byList.set(paths, index);
    return [id, index];
  });
  return encodeHydrationValue(
    { ...state, store: { ...state.store, coverage: entries, sharedCoverage } },
    limits,
    compactOptimisticFields,
  );
};

export const decodeClientHydrationState = (
  value: FateSerializedValue,
  limits?: CodecLimits,
  compactOptimisticFields = false,
  isClientStateList?: (key: string) => boolean,
): ClientHydrationState => {
  let hasFailures = false;
  const decoded = decodeHydrationValue(value, limits, compactOptimisticFields, () => {
    hasFailures = true;
  });
  if (
    !isRecord(decoded) ||
    !hasOnlyKeys(decoded, clientStateKeys) ||
    (decoded.missingIds !== undefined &&
      (!Array.isArray(decoded.missingIds) ||
        decoded.missingIds.some(
          (entry) =>
            !isEntry(entry) || (typeof entry[1] !== 'string' && typeof entry[1] !== 'number'),
        ))) ||
    !Array.isArray(decoded.rootLists) ||
    !Array.isArray(decoded.rootRequests) ||
    (decoded.rootValues !== undefined && !Array.isArray(decoded.rootValues)) ||
    !isRecord(decoded.store) ||
    !hasOnlyKeys(decoded.store, storeStateKeys) ||
    !Array.isArray(decoded.store.coverage) ||
    !Array.isArray(decoded.store.lists) ||
    !Array.isArray(decoded.store.records) ||
    (decoded.store.stale !== undefined && !Array.isArray(decoded.store.stale))
  ) {
    throw invalidPayload('data');
  }

  const validated = new Set<unknown>();
  const isCoverage = (value: unknown) => {
    if (validated.has(value)) {
      return true;
    }
    if (!decodedMasks.has(value as Array<string>) && !isFieldPathArray(value)) {
      return false;
    }
    validated.add(value);
    return true;
  };
  const shared = decoded.store.sharedCoverage;
  if (shared !== undefined) {
    if (!Array.isArray(shared) || !shared.every(isCoverage)) {
      throw invalidPayload('data');
    }
    for (const entry of decoded.store.coverage) {
      if (!isEntry(entry) || !Number.isInteger(entry[1]) || !shared[entry[1] as number]) {
        throw invalidPayload('data');
      }
      entry[1] = shared[entry[1] as number];
    }
    delete decoded.store.sharedCoverage;
  }

  if (
    decoded.rootLists.some((entry) => !isEntry(entry) || !isStringArray(entry[1])) ||
    decoded.rootRequests.some(
      (entry) => !isEntry(entry) || (entry[1] !== null && typeof entry[1] !== 'string'),
    ) ||
    (decoded.rootValues as Array<unknown> | undefined)?.some((entry) => !isEntry(entry)) ||
    (decoded.store.stale as Array<unknown> | undefined)?.some(
      (entry) => !isEntry(entry) || !isFieldPathArray(entry[1]),
    ) ||
    decoded.store.coverage.some((entry) => !isEntry(entry) || !isCoverage(entry[1])) ||
    decoded.store.lists.some(
      (entry) =>
        !isEntry(entry) ||
        !isList(entry[1]) ||
        (limits !== 'persistence' && hasDuplicates(entry[1].ids) && !isClientStateList?.(entry[0])),
    ) ||
    decoded.store.records.some((entry) => !isEntry(entry) || !isRecord(entry[1]))
  ) {
    throw invalidPayload('data');
  }

  if (
    hasDuplicateEntries(decoded.rootLists) ||
    hasDuplicateEntries(decoded.rootRequests) ||
    (decoded.rootValues && hasDuplicateEntries(decoded.rootValues as Array<unknown>)) ||
    (decoded.store.stale && hasDuplicateEntries(decoded.store.stale as Array<unknown>)) ||
    hasDuplicateEntries(decoded.store.coverage) ||
    hasDuplicateEntries(decoded.store.lists) ||
    hasDuplicateEntries(decoded.store.records) ||
    decoded.rootLists.some(([, keys]) => hasDuplicates(keys))
  ) {
    throw invalidPayload('data');
  }

  if (hasFailures) {
    decoded.hasFieldFailures = true;
  }
  return decoded as ClientHydrationState;
};

import { getArgsAtPath } from '../args.ts';
import type { ReadSchema } from '../argument-schema.ts';
import type { DataView } from '../data-view.ts';
import type { AnyRecord, SelectionArgs } from '../types.ts';
import { isPromise, parseArgs } from './validation.ts';

// Keep the wire arguments intact for batching, alias remapping and durable retries.
// A path shared by multiple result types can have a different schema on each type.
const prepared = Symbol('fate.fieldArgs');
type Fields = DataView<AnyRecord>['fields'];
export type FieldSchemas = Map<Fields, ReadSchema>;
type PreparedArgs = AnyRecord & {
  [prepared]?: { missing: boolean; values: Map<Fields, AnyRecord> };
};

/** Looks up the arguments that apply to a particular selection path. */
export function getScopedArgs(
  selectionArgs: AnyRecord | undefined,
  path: string,
): AnyRecord | undefined {
  const args: PreparedArgs | undefined = getArgsAtPath(selectionArgs, path);
  return args?.[prepared]?.missing ? undefined : args;
}

export function fieldArgs(fields: Fields, schema: ReadSchema, args?: PreparedArgs) {
  const value = args?.[prepared]?.values.get(fields);
  if (value) {
    return value;
  }
  const result = parseArgs(schema, args);
  if (isPromise(result)) {
    // Standalone planners cannot await async schemas.
    void result.catch(() => {});
    throw new Error('fate: Async field arguments require a prepared server selection.');
  }
  return result;
}

export async function prepareFieldArgs(
  selectionArgs: SelectionArgs | undefined,
  fieldsByPath: Map<string, FieldSchemas>,
) {
  const result: SelectionArgs = Object.assign(Object.create(null), selectionArgs);
  for (const [path, schemas] of fieldsByPath) {
    const args = getArgsAtPath(selectionArgs, path);
    const values = new Map<Fields, AnyRecord>();
    for (const [fields, schema] of schemas) {
      const parsed = parseArgs(schema, args);
      values.set(fields, isPromise(parsed) ? await parsed : parsed);
    }
    result[path] = Object.defineProperty({ ...args }, prepared, {
      value: { missing: args === undefined, values },
    });
  }
  return result;
}

// A nested source starts its own selection at the reference or list.
export function nestedArgs(selectionArgs: SelectionArgs | undefined, path: string) {
  if (!selectionArgs) {
    return;
  }
  const prefix = path + '.';
  let result: SelectionArgs | undefined;
  for (const key of Object.keys(selectionArgs)) {
    if (key.startsWith(prefix)) {
      (result ??= Object.create(null))[key.slice(prefix.length)] = selectionArgs[key];
    }
  }
  return result;
}

import type { AnyRecord } from '../types.ts';
import { FateFieldError } from './field-error.ts';

const failures = Symbol('fate.rowFailures');
type Row = AnyRecord & { [failures]?: Record<string, FateFieldError> };

export const rowFailures = (item: Row) => item[failures];

function failedDependency(): never {
  throw new Error('fate: A loader dependency failed.');
}

/**
 * Return a source row with unavailable fields. Only selected failures expose
 * their code and message. Reading a failed input in a callback throws instead.
 */
export function partialRow<
  Data extends AnyRecord & { id: string | number },
  Key extends string = never,
  Item extends AnyRecord = Data & Record<Key, never>,
>(
  data: Data & NoInfer<Omit<Item, Key>>,
  errors: Record<Key, FateFieldError> &
    Partial<Record<Exclude<Key, keyof Item> | Extract<keyof Data, Key> | 'id', never>>,
): Item {
  if (typeof data.id !== 'number' && typeof data.id !== 'string') {
    throw new Error('fate: A partial row requires an ID.');
  }
  const entries = Object.entries<unknown>(errors);
  if (!entries.length) {
    return data as Item;
  }
  const fields: Record<string, FateFieldError> = Object.assign(
    Object.create(null),
    rowFailures(data),
  );
  const row = copyColumns(data, fields);
  for (const [key, error] of entries) {
    if (key === 'id' || Object.hasOwn(data, key) || !(error instanceof FateFieldError)) {
      throw new Error(`fate: Invalid partial row field '${key}'.`);
    }
    fields[key] = error;
    Object.defineProperty(row, key, {
      configurable: true,
      enumerable: true,
      get: failedDependency,
    });
  }
  return row as Item;
}

// Keep accessors lazy, including failed reads. Policy masking and later
// resolver batches must be able to remove or replace columns on a frozen row.
function copyColumns(item: AnyRecord, fields?: Record<string, FateFieldError>): AnyRecord {
  const columns: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(item);
  if (fields) {
    columns[failures] = { value: fields };
  }
  for (const descriptor of Object.values(columns)) {
    descriptor.configurable = true;
    if ('value' in descriptor) {
      descriptor.writable = true;
    }
  }
  return Object.defineProperties({}, columns);
}

export const copySource = (item: AnyRecord): AnyRecord =>
  rowFailures(item) ? copyColumns(item) : { ...item };

// Legacy authorization receives the entire record without declaring its inputs.
// Inspect data properties once, without evaluating unrelated application getters.
export function assertCompleteRow(value: unknown, seen = new Set<object>()) {
  if (value === null || typeof value !== 'object' || seen.has(value) || ArrayBuffer.isView(value)) {
    return;
  }
  if (value instanceof Error || rowFailures(value as AnyRecord)) {
    throw new Error('fate: Authorization requires a complete source row.');
  }
  seen.add(value);
  for (const key of Object.keys(value)) {
    assertCompleteRow(Object.getOwnPropertyDescriptor(value, key)?.value, seen);
  }
}

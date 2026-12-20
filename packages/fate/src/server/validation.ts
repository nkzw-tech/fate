import { filterConnectionArgs, paginationArgKeys } from '../args.ts';
import type { SchemaLike } from '../argument-schema.ts';
import { FateRequestError } from '../protocol.ts';
import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';
import { connectionWindow, pageArgs } from './connection.ts';

const validationError = (issues?: unknown) =>
  new FateRequestError('VALIDATION_ERROR', 'Validation failed.', { issues });

function invalidStandard(error: unknown): never {
  if (error instanceof FateRequestError) {
    throw error;
  }
  return invalidInput(error);
}

function invalidInput(error: unknown): never {
  throw validationError(isRecord(error) ? error.issues : undefined);
}

function standardValue(result: unknown) {
  if (result && typeof result === 'object' && 'issues' in result && Array.isArray(result.issues)) {
    // An issues array can itself be the failure object, complete with validator internals.
    throw validationError(Array.isArray(result) ? undefined : result.issues);
  }
  if (isRecord(result) && result.issues === undefined && 'value' in result) {
    return result.value;
  }
  throw new Error('fate: Invalid Standard Schema validation result.');
}

export const isPromise = (value: unknown): value is Promise<unknown> =>
  isRecord(value) && typeof value.then === 'function';

// Standalone planners are synchronous. Native operations can also await validators.
export function parseInput(schema: SchemaLike | undefined, value: unknown): unknown {
  if (schema === undefined) {
    return value;
  }
  const standard = schema['~standard'];
  if (standard === undefined && !schema.parse) {
    throw new Error('fate: Expected a schema with ~standard.validate or parse.');
  }
  const onError = standard === undefined ? invalidInput : invalidStandard;
  let result: unknown;
  try {
    result = standard !== undefined ? standard.validate(value) : schema.parse!(value);
  } catch (error) {
    return onError(error);
  }
  if (isPromise(result)) {
    return Promise.resolve(result).then(standard ? standardValue : undefined, onError);
  }
  return standard ? standardValue(result) : result;
}

function argumentObject(parsed: unknown) {
  if (isRecord(parsed)) {
    const prototype = Object.getPrototypeOf(parsed);
    if (prototype === Object.prototype || prototype === null) {
      return parsed;
    }
  }
  throw new Error('fate: An argument schema must return a plain object.');
}

export function parseArgs(schema: SchemaLike, args?: AnyRecord) {
  const result = parseInput(schema, args ?? {});
  return isPromise(result) ? result.then(argumentObject) : argumentObject(result);
}

export async function parseFilters(schema: SchemaLike, args?: AnyRecord) {
  const filters = await parseArgs(schema, filterConnectionArgs(args));
  for (const key of paginationArgKeys) {
    if (Object.hasOwn(filters, key)) {
      throw new Error(`fate: List argument schemas cannot supply '${key}'.`);
    }
  }
  return filters;
}

export async function parseListArgs(
  schema: SchemaLike,
  args: AnyRecord | undefined,
  defaultSize?: number,
  maxPageSize?: number,
) {
  if (args?.cursor !== undefined && typeof args.cursor !== 'string') {
    throw new FateRequestError('BAD_REQUEST', 'Invalid pagination arguments.');
  }
  const window = connectionWindow(args, defaultSize, maxPageSize);
  const filters = await parseFilters(schema, args);
  const page = maxPageSize === undefined ? args : pageArgs(args, window);
  if (!page) {
    return filters;
  }
  const result = { ...filters };
  for (const key of paginationArgKeys) {
    if (Object.hasOwn(page, key)) {
      result[key] = page[key];
    }
  }
  return result;
}

import { filterConnectionArgs, paginationArgKeys } from '../args.ts';
import { FateRequestError } from '../protocol.ts';
import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';
import { connectionWindow, pageArgs } from './connection.ts';

export type SchemaLike = {
  '~standard'?: {
    validate: (value: unknown) => unknown;
  };
  parse?: (value: unknown) => unknown;
};

const validationError = (issues?: unknown) =>
  new FateRequestError('VALIDATION_ERROR', 'Validation failed.', { issues });

export const parseInput = async (
  schema: SchemaLike | undefined,
  value: unknown,
): Promise<unknown> => {
  if (schema === undefined) {
    return value;
  }

  const standard = schema['~standard'];
  if (standard !== undefined) {
    let result: unknown;
    try {
      result = await standard.validate(value);
    } catch (error) {
      if (error instanceof FateRequestError) {
        throw error;
      }
      throw validationError(isRecord(error) ? error.issues : undefined);
    }
    if (
      result &&
      typeof result === 'object' &&
      'issues' in result &&
      Array.isArray(result.issues)
    ) {
      // An issues array can itself be the failure object, complete with validator internals.
      throw validationError(Array.isArray(result) ? undefined : result.issues);
    }
    if (isRecord(result) && result.issues === undefined && 'value' in result) {
      return result.value;
    }
    throw new Error('fate: Invalid Standard Schema validation result.');
  }

  if (schema.parse) {
    try {
      return await schema.parse(value);
    } catch (error) {
      throw validationError(isRecord(error) ? error.issues : undefined);
    }
  }

  throw new Error('fate: Expected a schema with ~standard.validate or parse.');
};

export async function parseArgs(schema: SchemaLike, args?: AnyRecord) {
  const parsed = await parseInput(schema, args ?? {});
  if (isRecord(parsed)) {
    const prototype = Object.getPrototypeOf(parsed);
    if (prototype === Object.prototype || prototype === null) {
      return parsed;
    }
  }
  throw new Error('fate: An argument schema must return a plain object.');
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

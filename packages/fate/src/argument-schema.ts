import type { AnyRecord } from './types.ts';

export type SchemaLike = {
  '~standard'?: {
    validate: (value: unknown) => unknown;
  };
  parse?: (value: unknown) => unknown;
};

/** A runtime schema that validates arguments before a read runs. */
export type ReadSchema =
  | { parse: NonNullable<SchemaLike['parse']> }
  | { '~standard': NonNullable<SchemaLike['~standard']> };

export type SchemaArgs<S, Side extends 'input' | 'output', Fallback = AnyRecord> = S extends {
  '~standard': { types?: { input: infer I; output: infer O } | undefined };
}
  ? Side extends 'input'
    ? I
    : O
  : Side extends 'output'
    ? S extends { parse: (value: unknown) => infer R }
      ? Awaited<R>
      : AnyRecord
    : Fallback;

export type FieldArgs<S> = undefined extends S ? AnyRecord | undefined : SchemaArgs<S, 'output'>;

export type FieldSelectionArgs<S> = undefined extends S
  ? { args?: AnyRecord }
  : { args: FieldArgs<S> };
export type FieldParameters<S> = undefined extends S ? [args?: AnyRecord] : [args: FieldArgs<S>];

export type FieldSchema<S> = undefined extends S ? { args?: S } : { args: S };

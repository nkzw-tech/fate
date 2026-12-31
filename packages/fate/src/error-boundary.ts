const Boundary = Symbol('fate.errorBoundary');

/** A field failure and the path to it, including list indices. */
export type FieldError = Readonly<{
  code?: string;
  message: string;
  path: ReadonlyArray<string | number>;
}>;

/** The selected value on success, or the field errors caught while reading it. */
export type FieldResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ errors: ReadonlyArray<FieldError>; ok: false }>;

export type BoundaryMode = 'result' | 'null';
export type BoundaryValue<T, M extends BoundaryMode> = M extends 'null' ? T | null : FieldResult<T>;
/** A selection that catches field errors and returns a result or null at the boundary. */
export type ErrorBoundary<S, M extends BoundaryMode = BoundaryMode> = Readonly<{
  [Boundary]: M;
  selection: S;
}>;

/** Handle field errors in this selection. A real null remains a successful result. */
export function errorBoundary<const S>(selection: S): ErrorBoundary<S, 'result'>;
export function errorBoundary<const S>(
  selection: S,
  options: { fallback: null },
): ErrorBoundary<S, 'null'>;
export function errorBoundary<const S>(
  selection: S,
  options?: { fallback: null },
): ErrorBoundary<S> {
  return Object.freeze({
    [Boundary]: options ? ('null' as const) : ('result' as const),
    selection,
  });
}
export const boundaryMode = (value: ErrorBoundary<unknown>) => value[Boundary];
export const isBoundary = (value: unknown): value is ErrorBoundary<unknown> =>
  !!value && typeof value === 'object' && Boundary in value;

import type { SelectedResult } from './selection-result.ts';
import type { SelectionOf, View } from './types.ts';

declare const SelectedResultKind: unique symbol;
export declare const MutationSelectionBrand: unique symbol;

/** Marks a schema output whose result depends on the requested selection. */
export type SelectedMutationResult<T, Objects extends boolean = true> = {
  readonly [SelectedResultKind]: [T, Objects];
};
export type GraphQLSelectedResult<T> = SelectedMutationResult<T, false>;

export type SelectedGraphQLResult<T, S> = SelectedResult<T, S, false>;

export type MutationCallResult<Identifier, Options, Fallback> = Identifier extends {
  readonly [MutationSelectionBrand]: [infer Result, infer Objects extends boolean];
}
  ? SelectedResult<
      Result,
      Options extends { view: infer V extends View<any, any> }
        ? SelectionOf<V>
        : Options extends { select: infer S extends object }
          ? S
          : Record<never, never>,
      Objects
    >
  : Fallback;

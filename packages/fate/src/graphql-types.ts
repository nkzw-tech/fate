import type { SelectedResult } from './selection-result.ts';
import type { Entity, Pagination, SelectionOf, View } from './types.ts';

export declare const GraphQLPageKind: unique symbol;
/** Fields of a GraphQL page that can be selected inline without creating entity refs. */
export type GraphQLPage<T> =
  T extends Array<infer Item>
    ? Array<GraphQLPage<Item>>
    : T extends Entity
      ? { readonly __typename?: T['__typename']; readonly [GraphQLPageKind]?: true } & {
          [
            K in keyof T as K extends '__typename'
              ? never
              : NonNullable<T[K]> extends { items: Array<unknown>; pagination: Pagination }
                ? never
                : K
          ]: GraphQLPage<T[K]>;
        }
      : T;

declare const SelectedResultKind: unique symbol;
export declare const MutationSelectionBrand: unique symbol;

/** Marks a schema output whose result depends on the requested selection. */
export type SelectedMutationResult<T, Objects extends boolean = true> = {
  readonly [SelectedResultKind]: { readonly objects: Objects; readonly result: T };
};
/** The GraphQL mutation result after applying the requested selection. */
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

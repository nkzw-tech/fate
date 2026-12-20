import {
  dataView,
  memo as defineMemo,
  type MemoField,
  resolver as defineResolver,
  type ResolverField,
  type MemoDeps,
  type MemoSelectInput,
  type NormalizeMemoSelect,
} from '../data-view.ts';
import type { Authorization } from '../field-authorization.ts';
import { FateRequestError } from '../protocol.ts';
import type { AnyRecord } from '../types.ts';
import { createFateServer, type ContextServer } from './http.ts';

function requireContext<Context>(context: Context | undefined): Context {
  if (context === undefined) {
    throw new FateRequestError('INTERNAL_ERROR', 'fate: This field requires a server context.');
  }
  return context;
}

export type BoundMemoConfig<
  Context,
  Item extends AnyRecord,
  Result = unknown,
  Select extends MemoSelectInput | undefined = MemoSelectInput,
  Key extends keyof NoInfer<Item> & string = never,
> = Authorization<Item, Context, Key> & {
  resolve: (
    item: Item,
    deps: MemoDeps<Item, NormalizeMemoSelect<Select>>,
    ctx: Context,
    args?: AnyRecord,
  ) => Result | Promise<Result>;
  select?: Select | undefined;
};

export type BoundResolverConfig<
  Context,
  Item extends AnyRecord,
  Result = unknown,
  Key extends keyof NoInfer<Item> & string = never,
> = Authorization<Item, Context, Key> & {
  resolve: (item: Item, ctx: Context, args?: AnyRecord) => Result | Promise<Result>;
  select?:
    | AnyRecord
    | ((options: { args?: AnyRecord; context: Context }) => AnyRecord | void)
    | undefined;
};

/** Bind one context type across server modules without global registration. */
export function createFateServerTypes<Context>() {
  const server: ContextServer<Context> = createFateServer;
  type Authorize<Item> = (item: Item, ctx: Context, args?: AnyRecord) => boolean | Promise<boolean>;
  const bind =
    <Item>(check: Authorize<Item>) =>
    (item: Item, ctx?: Context, args?: AnyRecord) =>
      check(item, requireContext(ctx), args);
  const authorizeWithContext = <Item extends AnyRecord, Key extends keyof Item & string>(
    authorize: Authorization<Item, Context, Key>['authorize'],
  ): Authorization<Item, Context | undefined, Key> =>
    typeof authorize === 'object'
      ? { authorize: { ...authorize, check: bind(authorize.check) } }
      : { authorize: authorize && bind(authorize) };

  function memo<
    Item extends AnyRecord,
    Result = unknown,
    const Select extends MemoSelectInput | undefined = MemoSelectInput,
    Key extends keyof NoInfer<Item> & string = never,
  >(
    config: BoundMemoConfig<Context, Item, Result, Select, Key> & { authorize: { check: unknown } },
  ): MemoField<Item, Result | null, Context, NormalizeMemoSelect<Select>>;
  function memo<
    Item extends AnyRecord,
    Result = unknown,
    const Select extends MemoSelectInput | undefined = MemoSelectInput,
    Key extends keyof NoInfer<Item> & string = never,
  >(
    config: BoundMemoConfig<Context, Item, Result, Select, Key>,
  ): MemoField<Item, Result, Context, NormalizeMemoSelect<Select>>;
  function memo<
    Item extends AnyRecord,
    Result = unknown,
    const Select extends MemoSelectInput | undefined = MemoSelectInput,
    Key extends keyof NoInfer<Item> & string = never,
  >({ authorize, resolve, select }: BoundMemoConfig<Context, Item, Result, Select, Key>) {
    return defineMemo<Item, Result, Context, Select, Key>({
      ...authorizeWithContext<Item, Key>(authorize),
      resolve: (item, deps, ctx, args) => resolve(item, deps, requireContext(ctx), args),
      select,
    });
  }
  function resolver<
    Item extends AnyRecord,
    Result = unknown,
    Key extends keyof NoInfer<Item> & string = never,
  >(
    config: BoundResolverConfig<Context, Item, Result, Key> & { authorize: { check: unknown } },
  ): ResolverField<Item, Result | null, Context>;
  function resolver<
    Item extends AnyRecord,
    Result = unknown,
    Key extends keyof NoInfer<Item> & string = never,
  >(config: BoundResolverConfig<Context, Item, Result, Key>): ResolverField<Item, Result, Context>;
  function resolver<
    Item extends AnyRecord,
    Result = unknown,
    Key extends keyof NoInfer<Item> & string = never,
  >({ authorize, resolve, select }: BoundResolverConfig<Context, Item, Result, Key>) {
    return defineResolver<Item, Result, Context, Key>({
      ...authorizeWithContext<Item, Key>(authorize),
      resolve: (item, ctx, args) => resolve(item, requireContext(ctx), args),
      select:
        typeof select === 'function'
          ? ({ args, context }) => select({ args, context: requireContext(context) })
          : select,
    });
  }

  return { createFateServer: server, dataView, memo, resolver };
}

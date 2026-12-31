import type {
  FieldSchema,
  ReadSchema,
  FieldSelectionArgs,
  FieldParameters,
} from '../argument-schema.ts';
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

/** Defines a computed field with access to the context type of its server. */
export type BoundMemoConfig<
  Context,
  Item extends AnyRecord,
  Result = unknown,
  Select extends MemoSelectInput | undefined = MemoSelectInput,
  Key extends keyof NoInfer<Item> & string = never,
  Schema extends ReadSchema | undefined = ReadSchema | undefined,
  Deps = MemoDeps<Item, NormalizeMemoSelect<Select>>,
> = Authorization<Item, Context, Key, Schema> &
  FieldSchema<Schema> & {
    resolve: (
      item: Item,
      deps: Deps,
      ctx: Context,
      ...args: FieldParameters<Schema>
    ) => Result | Promise<Result>;
    select?: Select | undefined;
  };

/** Defines a field resolver whose context type comes from the server. */
export type BoundResolverConfig<
  Context,
  Item extends AnyRecord,
  Result = unknown,
  Key extends keyof NoInfer<Item> & string = never,
  Schema extends ReadSchema | undefined = ReadSchema | undefined,
> = Authorization<Item, Context, Key, Schema> &
  FieldSchema<Schema> & {
    resolve: (
      item: Item,
      ctx: Context,
      ...args: FieldParameters<Schema>
    ) => Result | Promise<Result>;
    select?:
      | AnyRecord
      | ((options: FieldSelectionArgs<Schema> & { context: Context }) => AnyRecord | void)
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
    Schema extends ReadSchema | undefined = ReadSchema | undefined,
    Deps = MemoDeps<Item, NormalizeMemoSelect<Select>>,
  >(
    config: BoundMemoConfig<Context, Item, Result, Select, Key, Schema, Deps> & {
      authorize: object;
    },
  ): MemoField<Item, Result | null, Context, NormalizeMemoSelect<Select>, NoInfer<Deps>>;
  function memo<
    Item extends AnyRecord,
    Result = unknown,
    const Select extends MemoSelectInput | undefined = MemoSelectInput,
    Key extends keyof NoInfer<Item> & string = never,
    Schema extends ReadSchema | undefined = ReadSchema | undefined,
    Deps = MemoDeps<Item, NormalizeMemoSelect<Select>>,
  >(
    config: BoundMemoConfig<Context, Item, Result, Select, Key, Schema, Deps>,
  ): MemoField<Item, Result, Context, NormalizeMemoSelect<Select>, NoInfer<Deps>>;
  function memo<
    Item extends AnyRecord,
    Result = unknown,
    const Select extends MemoSelectInput | undefined = MemoSelectInput,
    Key extends keyof NoInfer<Item> & string = never,
  >({ args, authorize, resolve, select }: BoundMemoConfig<Context, Item, Result, Select, Key>) {
    return defineMemo<Item, Result, Context, Select, Key>({
      args,
      ...authorizeWithContext<Item, Key>(authorize),
      resolve: (item, deps, ctx, args) => resolve(item, deps, requireContext(ctx), args),
      select,
    });
  }
  function resolver<
    Item extends AnyRecord,
    Result = unknown,
    Key extends keyof NoInfer<Item> & string = never,
    Schema extends ReadSchema | undefined = ReadSchema | undefined,
  >(
    config: BoundResolverConfig<Context, Item, Result, Key, Schema> & {
      authorize: object;
    },
  ): ResolverField<Item, Result | null, Context>;
  function resolver<
    Item extends AnyRecord,
    Result = unknown,
    Key extends keyof NoInfer<Item> & string = never,
    Schema extends ReadSchema | undefined = ReadSchema | undefined,
  >(
    config: BoundResolverConfig<Context, Item, Result, Key, Schema>,
  ): ResolverField<Item, Result, Context>;
  function resolver<
    Item extends AnyRecord,
    Result = unknown,
    Key extends keyof NoInfer<Item> & string = never,
  >({ args, authorize, resolve, select }: BoundResolverConfig<Context, Item, Result, Key>) {
    return defineResolver<Item, Result, Context, Key>({
      args,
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

import {
  dataView,
  memo,
  resolver,
  type MemoDeps,
  type MemoSelectInput,
  type NormalizeMemoSelect,
} from '../data-view.ts';
import { FateRequestError } from '../protocol.ts';
import type { AnyRecord } from '../types.ts';
import { createFateServer, type ContextServer } from './http.ts';

function requireContext<Context>(context: Context | undefined): Context {
  if (context === undefined) {
    throw new FateRequestError('INTERNAL_ERROR', 'fate: This field requires a server context.');
  }
  return context;
}

/** Bind one context type across server modules without global registration. */
export function createFateServerTypes<Context>() {
  const server: ContextServer<Context> = createFateServer;
  type Authorize<Item> = (item: Item, ctx: Context, args?: AnyRecord) => boolean | Promise<boolean>;
  const authorizeWithContext = <Item>(authorize?: Authorize<Item>) =>
    authorize &&
    ((item: Item, ctx?: Context, args?: AnyRecord) => authorize(item, requireContext(ctx), args));

  return {
    createFateServer: server,
    dataView,
    memo<
      Item extends AnyRecord,
      Result = unknown,
      const Select extends MemoSelectInput | undefined = MemoSelectInput,
    >({
      authorize,
      resolve,
      select,
    }: {
      authorize?: Authorize<Item> | undefined;
      resolve: (
        item: Item,
        deps: MemoDeps<Item, NormalizeMemoSelect<Select>>,
        ctx: Context,
        args?: AnyRecord,
      ) => Result | Promise<Result>;
      select?: Select | undefined;
    }) {
      return memo<Item, Result, Context, Select>({
        authorize: authorizeWithContext(authorize),
        resolve: (item, deps, ctx, args) => resolve(item, deps, requireContext(ctx), args),
        select,
      });
    },
    resolver<Item extends AnyRecord, Result = unknown>({
      authorize,
      resolve,
      select,
    }: {
      authorize?: Authorize<Item> | undefined;
      resolve: (item: Item, ctx: Context, args?: AnyRecord) => Result | Promise<Result>;
      select?:
        | AnyRecord
        | ((options: { args?: AnyRecord; context: Context }) => AnyRecord | void)
        | undefined;
    }) {
      return resolver<Item, Result, Context>({
        authorize: authorizeWithContext(authorize),
        resolve: (item, ctx, args) => resolve(item, requireContext(ctx), args),
        select:
          typeof select === 'function'
            ? ({ args, context }) => select({ args, context: requireContext(context) })
            : select,
      });
    },
  };
}

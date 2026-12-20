import type { AnyTRPCProcedure } from '@trpc/server';
import type { AnyRecord } from '../types.ts';
import {
  connectionInput,
  sourcePage,
  type QueryOptions,
  rethrowProcedureError,
  type ConnectionInput,
  type ConnectionProcedure,
} from './connection.ts';
import type { DataView, ListViews, PolymorphicList } from './dataView.ts';
import type { SourceRegistry } from './executor.ts';
import { resolveSourceRows, resolveSourceByIds, resolveSourcePage } from './executor.ts';
import { byIdInput, createByIdInput, type ByIdInput } from './input.ts';
import { resolvePolymorphicList, type PolymorphicListResult } from './polymorphicList.ts';
import { aliasBudget, createAliasBudget } from './selection-limits.ts';
import { getDataViewSourceConfig, type SourceDefinition, type SourceOrder } from './source.ts';

type ProcedureLike = {
  input: (schema: any) => {
    query: (resolver: (options: any) => unknown) => AnyTRPCProcedure;
  };
};

type SourceQuery = QueryOptions<unknown, ConnectionInput>;
type ConnectionProcedureLike = (options: {
  defaultSize?: number;
  query: (options: SourceQuery) => Promise<Array<AnyRecord>>;
}) => AnyTRPCProcedure;

type ListConfig = {
  defaultSize?: number;
};

type SourceProcedureOptions<
  Context,
  Item extends AnyRecord,
  Procedure extends ProcedureLike = ProcedureLike,
  ConnectionProcedure extends ConnectionProcedureLike | undefined =
    | ConnectionProcedureLike
    | undefined,
> = {
  byId?: boolean;
  createConnectionProcedure?: ConnectionProcedure;
  list?: boolean | ListConfig;
  maxIds?: number | undefined;
  orderBy?: SourceOrder;
  procedure: Procedure;
  registry: SourceRegistry<Context>;
  source: SourceDefinition<Item, unknown>;
};

type SourceProcedureFactoryOptions<
  Item extends AnyRecord,
  ById extends boolean | undefined = boolean | undefined,
  List extends boolean | ListConfig | undefined = boolean | ListConfig | undefined,
> = {
  byId?: ById;
  list?: List;
  orderBy?: SourceOrder;
  source: SourceDefinition<Item, unknown>;
};

type SourceProcedureFactoryInput<
  Item extends AnyRecord,
  ById extends boolean | undefined = boolean | undefined,
  List extends boolean | ListConfig | undefined = boolean | ListConfig | undefined,
> = SourceDefinition<Item, unknown> | SourceProcedureFactoryOptions<Item, ById, List>;

type SourceProcedureFactoryDefaults<
  Context,
  Procedure extends ProcedureLike,
  ConnectionProcedure extends ConnectionProcedureLike | undefined,
> = {
  createConnectionProcedure?: ConnectionProcedure;
  maxIds?: number | undefined;
  procedure: Procedure;
  registry: SourceRegistry<Context>;
};

type ProcedureResult<Procedure extends ProcedureLike> = ReturnType<
  ReturnType<Procedure['input']>['query']
>;

type ConnectionProcedureResult<ConnectionProcedure extends ConnectionProcedureLike | undefined> =
  ConnectionProcedure extends ConnectionProcedureLike ? ReturnType<ConnectionProcedure> : never;

type SourceProcedureResult<
  ById extends boolean | undefined,
  List extends boolean | ListConfig | undefined,
  Procedure extends ProcedureLike,
  ConnectionProcedure extends ConnectionProcedureLike | undefined,
> = (ById extends false ? Record<never, never> : { byId: ProcedureResult<Procedure> }) &
  (List extends false
    ? Record<never, never>
    : { list: ConnectionProcedureResult<ConnectionProcedure> });

const normalizeSourceOptions = <
  Item extends AnyRecord,
  ById extends boolean | undefined,
  List extends boolean | ListConfig | undefined,
>(
  input: SourceProcedureFactoryInput<Item, ById, List>,
): SourceProcedureFactoryOptions<Item, ById, List> =>
  'source' in input ? input : { source: input };

/**
 * Creates standard `byId` and `list` procedures for a fate source.
 *
 * Use this when a router also has custom mutations or custom queries and you
 * want to spread the generated source procedures into that router.
 */
export function createSourceProcedures<
  Context,
  Item extends AnyRecord,
  Procedure extends ProcedureLike,
  ConnectionProcedure extends ConnectionProcedureLike | undefined =
    | ConnectionProcedureLike
    | undefined,
  ById extends boolean | undefined = undefined,
  List extends boolean | ListConfig | undefined = undefined,
>({
  byId,
  createConnectionProcedure,
  list,
  maxIds,
  orderBy,
  procedure,
  registry,
  source,
}: SourceProcedureOptions<Context, Item, Procedure, ConnectionProcedure> & {
  byId?: ById;
  list?: List;
}): SourceProcedureResult<ById, List, Procedure, ConnectionProcedure> {
  const procedures: Record<string, any> = {};

  if (byId !== false) {
    procedures.byId = procedure
      .input(maxIds === undefined ? byIdInput : createByIdInput(maxIds))
      .query(async ({ ctx, input }: { ctx: Context; input: ByIdInput }) =>
        resolveSourceByIds({
          ctx,
          ids: input.ids,
          input: { ...input, [aliasBudget]: createAliasBudget() },
          registry,
          source,
        }).catch(rethrowProcedureError),
      );
  }

  if (list !== false) {
    if (!createConnectionProcedure) {
      throw new Error(
        `Source ${source.view.typeName} requires createConnectionProcedure to build a list procedure.`,
      );
    }

    const listConfig = typeof list === 'object' ? list : undefined;
    const options = ({ ctx, input, ...window }: SourceQuery) => ({
      ...window,
      ctx: ctx as Context,
      input: { ...input, [aliasBudget]: createAliasBudget() },
      orderBy,
      registry,
      source,
    });
    // A custom procedure can wrap or replace the query and still receive
    // the full array. Only the original query can supply a pre-trimmed page.
    const query = Object.assign((args: SourceQuery) => resolveSourceRows(options(args)), {
      [sourcePage]: (args: SourceQuery) => resolveSourcePage(options(args)),
    });
    procedures.list = createConnectionProcedure({ defaultSize: listConfig?.defaultSize, query });
  }

  return procedures as SourceProcedureResult<ById, List, Procedure, ConnectionProcedure>;
}

/**
 * Binds the app-specific tRPC pieces once and returns a compact helper for
 * source procedures.
 */
export function bindSourceProcedures<
  Context,
  Procedure extends ProcedureLike,
  ConnectionProcedure extends ConnectionProcedureLike | undefined =
    | ConnectionProcedureLike
    | undefined,
>(defaults: SourceProcedureFactoryDefaults<Context, Procedure, ConnectionProcedure>) {
  return <
    Item extends AnyRecord,
    ById extends boolean | undefined = undefined,
    List extends boolean | ListConfig | undefined = undefined,
  >(
    input: SourceProcedureFactoryInput<Item, ById, List>,
  ) =>
    createSourceProcedures({
      ...defaults,
      ...normalizeSourceOptions(input),
    });
}

type ViewProcedureInput<
  Item extends AnyRecord,
  ById extends boolean | undefined,
  List extends boolean | ListConfig | undefined,
> = DataView<Item> | { byId?: ById; list?: List; view: DataView<Item> };

export function bindViewProcedures<
  Context,
  Procedure extends ProcedureLike,
  Connection extends ConnectionProcedureLike,
>(
  defaults: SourceProcedureFactoryDefaults<Context, Procedure, Connection> & {
    getSource: <Item extends AnyRecord>(view: DataView<Item>) => SourceDefinition<Item>;
    maxPageSize?: number;
  },
) {
  const procedures = bindSourceProcedures(defaults);

  function create<Views extends ListViews>(
    input: PolymorphicList<Views, Context> | { view: PolymorphicList<Views, Context> },
  ): { list: ConnectionProcedure<ConnectionInput, PolymorphicListResult<Views>> };
  function create<
    Item extends AnyRecord,
    ById extends boolean | undefined = undefined,
    List extends boolean | ListConfig | undefined = undefined,
  >(
    input: ViewProcedureInput<Item, ById, List>,
  ): SourceProcedureResult<ById, List, Procedure, Connection>;
  function create(
    input:
      | ViewProcedureInput<AnyRecord, boolean | undefined, boolean | ListConfig | undefined>
      | PolymorphicList<any, Context>
      | { view: PolymorphicList<any, Context> },
  ) {
    const { view, ...options } = 'view' in input ? input : { view: input };
    if ('views' in view) {
      return {
        list: defaults.procedure
          .input(connectionInput)
          .query(({ ctx, input }: { ctx: Context; input: ConnectionInput }) =>
            resolvePolymorphicList({
              ctx,
              input: { ...input, maxPageSize: defaults.maxPageSize },
              list: view,
              sources: defaults,
            }).catch(rethrowProcedureError),
          ),
      };
    }

    return procedures({
      ...options,
      orderBy: getDataViewSourceConfig(view).orderBy,
      source: defaults.getSource(view),
    });
  }

  return create;
}

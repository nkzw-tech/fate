import type {
  ClientDefinitionOf,
  ClientMutationBuilder,
  ClientSchema,
  FateClient,
  FateMutations,
  FateRoots,
} from '@nkzw/fate';
import type { createFateClient } from '@nkzw/fate/client';
import type { VoidClientOptions, VoidClientState } from '@nkzw/fate/codegen';

type BaseClient = ReturnType<typeof createFateClient>;
type Builder<S extends ClientSchema> =
  ClientDefinitionOf<BaseClient> extends {
    mutations: infer M extends FateMutations;
    roots: infer R extends FateRoots;
  }
    ? ClientMutationBuilder<R, M, S>
    : ClientMutationBuilder<Record<never, never>, Record<never, never>, S>;

export type ClientSchemaOptions<S extends ClientSchema> = VoidClientState extends {
  mutations: infer Mutations;
  schema: infer Schema;
}
  ? | { clientMutations?: undefined; clientSchema?: undefined }
    | ({ clientSchema: Schema } & (undefined extends Mutations
        ? { clientMutations?: Mutations }
        : { clientMutations: Mutations }))
  : {
      clientMutations?: ((builder: Builder<S>) => FateMutations) | undefined;
      /** Register before any reads. Use the same schema for the loader and the layout. */
      clientSchema?: S | undefined;
    };

export function createVoidFateClient<S extends ClientSchema>(
  factory: typeof createFateClient,
  options?: VoidClientOptions<string> & ClientSchemaOptions<S>,
) {
  if (options?.clientMutations && !options.clientSchema) {
    throw new Error('void-fate: clientMutations requires a clientSchema.');
  }
  // An explicit schema replaces the generated defaults as a unit.
  // oxlint-disable-next-line quality/no-chained-type-assertions -- Vite replaces the uncallable placeholder with the generated client factory.
  const create = (options?.clientSchema && 'withoutClientSchema' in factory
    ? factory.withoutClientSchema
    : factory) as unknown as (options?: VoidClientOptions<string>) => FateClient<any, any>;
  const client = create(options);
  if (options?.clientSchema) {
    client.registerClientSchema(options.clientSchema, options.clientMutations);
  }
  return client;
}

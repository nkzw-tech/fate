import { expect, expectTypeOf, test } from 'vite-plus/test';
import { z } from 'zod';
import { createFateServer, dataView, type InferFateAPI, type SourceInput } from '../../server.ts';
import { createSourceRegistry } from '../executor.ts';

type Post = { id: string; title: string };

const postView = dataView<Post>('Post')({ id: true, title: true });
const source = { id: 'id', view: postView } as const;
const RenameInput = z.object({ id: z.string(), title: z.string() });

const server = createFateServer({
  context: () => ({}),
  mutations: {
    noParams: { resolve: () => null, type: 'Post' },
    onlyContext: { resolve: ({ ctx }: { ctx: unknown }) => ctx, type: 'Post' },
    optionalInput: { resolve: ({ input }: { input?: Post }) => input, type: 'Post' },
    optionalOptions: { resolve: (options?: { input: Post }) => options?.input, type: 'Post' },
    parseOnly: {
      input: { parse: (value: unknown) => value as Post },
      resolve: ({ input }: { input: Post }) => input,
      type: 'Post',
    },
    rename: {
      input: RenameInput,
      resolve: async ({ input }) => input,
      type: 'Post',
    },
    renameSelecting: {
      input: RenameInput,
      resolve: async ({ input }: { input: Post; selection: SourceInput }) => input,
      type: 'Post',
    },
    renameWithoutSchema: {
      resolve: async ({ input }: { input: Post }) => input,
      type: 'Post',
    },
    transformed: {
      input: z.object({ id: z.string().transform(Number) }),
      resolve: ({ input }: { input: { id: number } }) => input,
      type: 'Post',
    },
  },
  roots: {},
  sources: {
    getSource: () => source,
    registry: createSourceRegistry([]),
  },
});

type Mutations = InferFateAPI<typeof server>['mutations'];

test('a mutation accepts the schema input before transforms', () => {
  expectTypeOf<Mutations['rename']['input']>().toEqualTypeOf<Post>();
  expectTypeOf<Mutations['renameSelecting']['input']>().toEqualTypeOf<Post>();
  expectTypeOf<Mutations['renameSelecting']['output']>().toEqualTypeOf<Post>();
  expectTypeOf<Mutations['transformed']['input']>().toEqualTypeOf<{ id: string }>();
  expectTypeOf<Mutations['transformed']['output']>().toEqualTypeOf<{ id: number }>();
  expect(server).toBeDefined();
});

test('without a typed schema the resolver can still specify the input', () => {
  expectTypeOf<Mutations['renameWithoutSchema']['input']>().toEqualTypeOf<Post>();
  expectTypeOf<Mutations['parseOnly']['input']>().toEqualTypeOf<Post>();
  expectTypeOf<Mutations['optionalInput']['input']>().toEqualTypeOf<Post | undefined>();
  expectTypeOf<Mutations['optionalOptions']['input']>().toEqualTypeOf<Post>();
  expectTypeOf<Mutations['noParams']['input']>().toBeUnknown();
  expectTypeOf<Mutations['onlyContext']['input']>().toBeUnknown();
});

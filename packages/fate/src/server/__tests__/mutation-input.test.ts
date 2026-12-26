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
      resolve: async ({ input }: { input: { id: string; title: string } }) => input,
      type: 'Post',
    },
  },
  roots: {},
  sources: {
    getSource: () => source,
    registry: createSourceRegistry([]),
  },
});

type API = InferFateAPI<typeof server>;

test('a mutation input schema determines the client input type', () => {
  expectTypeOf<API['mutations']['rename']['input']>().toEqualTypeOf<{
    id: string;
    title: string;
  }>();
  expectTypeOf<API['mutations']['renameSelecting']['input']>().toEqualTypeOf<{
    id: string;
    title: string;
  }>();
  expectTypeOf<API['mutations']['renameWithoutSchema']['input']>().toEqualTypeOf<{
    id: string;
    title: string;
  }>();
  expect(server).toBeDefined();
});

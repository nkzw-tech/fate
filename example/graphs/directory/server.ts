import { createFateServer, dataView, type Entity, FateRequestError, list } from '@nkzw/fate/server';
import { z } from 'zod';
import { memory } from '../memory.ts';

const users = [
  { id: 'ada', name: 'Ada Chen' },
  { id: 'kai', name: 'Kai Mori' },
];
const user = dataView<(typeof users)[number]>('User')({ id: true, name: true });
export type User = Entity<typeof user, 'User'>;
export const Root = { users: list(user) };
export const Graph = { User: user };

export const fate = createFateServer({
  context({ adapterContext, request }: { adapterContext?: string; request: Request }) {
    // The dev server issues one temporary session for Ada.
    if (!adapterContext || request.headers.get('authorization') !== 'Bearer ' + adapterContext) {
      throw new FateRequestError('UNAUTHORIZED', 'Sign in to Directory.');
    }
    return 'ada';
  },
  mutations: {
    'user.rename': {
      input: z.object({ name: z.string().trim().min(1).max(32) }),
      resolve({ ctx, input }: { ctx: string; input: { name: string } }) {
        const viewer = users.find(({ id }) => id === ctx)!;
        viewer.name = input.name;
        return viewer;
      },
      type: 'User',
    },
  },
  roots: Root,
  sources: memory(user, users),
});

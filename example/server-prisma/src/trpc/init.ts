import type { FateRecord } from '@nkzw/fate';
import { createFateServer, createLiveEventBus } from '@nkzw/fate/server';
import { createPrismaFate } from '@nkzw/fate/server/prisma';
import { initTRPC } from '@trpc/server';
import type { Context } from 'hono';
import type { AppContext } from './context.ts';
import { Root } from './views.ts';

const t = initTRPC.context<AppContext>().create({
  errorFormatter({ shape }) {
    return shape.data.httpStatus >= 500 ? { ...shape, message: 'Internal server error.' } : shape;
  },
  isDev: false,
});

export const router = t.router;
export const procedure = t.procedure;
export const middleware = t.middleware;
export const live = createLiveEventBus();

const maxPageSize = 120;
export const fate = createPrismaFate<AppContext, typeof procedure>({
  maxPageSize,
  procedure,
  views: Root,
});

export const fateServer = createFateServer({
  complexity: { breadth: 300, complexity: 20_000, depth: 20 },
  context: async ({ adapterContext }): Promise<AppContext> => {
    const { createContext } = await import('./context.ts');
    return createContext({ context: adapterContext as Context });
  },
  live,
  maxPageSize,
  queries: {
    viewer: {
      resolve: ({
        ctx,
        input,
        select,
      }: {
        ctx: AppContext;
        input: { args?: FateRecord };
        select: Array<string>;
      }) =>
        ctx.sessionUser
          ? fate.resolveById({
              ctx,
              id: ctx.sessionUser.id,
              input: { ...input, select },
              view: Root.viewer,
            })
          : null,
    },
  },
  roots: Root,
  sources: fate,
});

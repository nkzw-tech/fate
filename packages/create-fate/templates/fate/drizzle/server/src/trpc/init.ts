import type { FateRecord } from '@nkzw/fate';
import { createFateServer, createLiveEventBus } from '@nkzw/fate/server';
import { createDrizzleFate } from '@nkzw/fate/server/drizzle';
import { initTRPC } from '@trpc/server';
import type { Context } from 'hono';
import db from '../drizzle/db.ts';
import schema from '../drizzle/schema.ts';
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
export const fate = createDrizzleFate<AppContext, typeof procedure>({
  db,
  maxPageSize,
  procedure,
  schema,
  views: Root,
});

export const fateServer = createFateServer<AppContext>({
  complexity: { breadth: 300, complexity: 20_000, depth: 20 },
  context: async ({ adapterContext }) => {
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
      }: {
        ctx: AppContext;
        input: { args?: FateRecord; select: Array<string> };
      }) =>
        ctx.sessionUser
          ? fate.resolveById({
              ctx,
              id: ctx.sessionUser.id,
              input,
              view: Root.viewer,
            })
          : null,
    },
  },
  roots: Root,
  sources: fate,
});

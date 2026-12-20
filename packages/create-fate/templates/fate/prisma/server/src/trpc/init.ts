import { initTRPC } from '@trpc/server';
import type { AppContext } from './context.ts';

const t = initTRPC.context<AppContext>().create({
  errorFormatter({ shape }) {
    return shape.data.httpStatus >= 500 ? { ...shape, message: 'Internal server error.' } : shape;
  },
  isDev: false,
});

export const maxPageSize = 120;
export const router = t.router;
export const procedure = t.procedure;
export const middleware = t.middleware;

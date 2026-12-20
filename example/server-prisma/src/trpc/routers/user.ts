import { selectionArgs, toPrismaSelect } from '@nkzw/fate/server';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { auth } from '../../lib/auth.tsx';
import { displayName } from '../../lib/displayName.ts';
import type { UserFindUniqueArgs } from '../../prisma/prisma-client/models.ts';
import { fate, procedure, router } from '../init.ts';
import { User, userDataView } from '../views.ts';

export const userRouter = router({
  update: procedure
    .input(
      z.object({
        name: displayName,
        select: z.array(z.string()),
        selectionArgs,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.sessionUser) {
        throw new TRPCError({
          code: 'UNAUTHORIZED',
          message: 'You must be logged in to update your name.',
        });
      }

      const plan = fate.createPlan({
        ...input,
        ctx,
        view: userDataView,
      });
      const select = toPrismaSelect(plan);

      await auth.api.updateUser({
        body: { name: input.name },
        headers: ctx.headers,
      });

      return plan.resolve(
        await ctx.prisma.user.findUniqueOrThrow({
          select,
          where: { id: ctx.sessionUser.id },
        } as UserFindUniqueArgs),
      );
    }),
  viewer: procedure
    .input(
      z.object({
        select: z.array(z.string()),
        selectionArgs,
      }),
    )
    .query(async ({ ctx, input }) => {
      if (!ctx.sessionUser) {
        return null;
      }

      return (await fate.resolveById({
        ctx,
        id: ctx.sessionUser.id,
        input,
        view: userDataView,
      })) as User | null;
    }),
});

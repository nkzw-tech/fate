import { selectionArgs } from '@nkzw/fate/server';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { likePostRecord, unlikePostRecord } from '../../drizzle/queries.ts';
import { fate, live, procedure, router } from '../init.ts';
import { Post, postDataView } from '../views.ts';

export const postRouter = router({
  ...fate.procedures({
    view: postDataView,
  }),
  like: procedure
    .input(
      z.object({
        error: z.enum(['boundary', 'callSite']).optional(),
        id: z.string().min(1, 'Post id is required.'),
        select: z.array(z.string()),
        selectionArgs,
        slow: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.slow) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }

      if (input.error === 'boundary') {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Simulated error.',
        });
      } else if (input.error === 'callSite') {
        await new Promise((resolve) => setTimeout(resolve, 200));
        throw new TRPCError({
          code: 'PAYMENT_REQUIRED',
          message: 'Gotta pay up.',
        });
      }

      const plan = fate.createPlan({ ...input, ctx, view: postDataView });
      const updated = await likePostRecord(input.id);
      if (!updated) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Post not found.',
        });
      }

      const post = await fate.fetchById({ ctx, id: input.id, plan });
      if (!post) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Post not found.',
        });
      }

      const result = await plan.resolve(post);
      live.update('Post', input.id, { changed: ['likes'] });

      return result as Post;
    }),
  unlike: procedure
    .input(
      z.object({
        id: z.string().min(1, 'Post id is required.'),
        select: z.array(z.string()),
        selectionArgs,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const plan = fate.createPlan({ ...input, ctx, view: postDataView });
      const updated = await unlikePostRecord(input.id);
      if (!updated) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Post not found',
        });
      }

      const post = await fate.fetchById({ ctx, id: input.id, plan });
      if (!post) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Post not found',
        });
      }

      const result = await plan.resolve(post);
      live.update('Post', input.id, { changed: ['likes'] });

      return result as Post;
    }),
});

import { selectionArgs } from '@nkzw/fate/server';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { createPostRecord, likePostRecord, unlikePostRecord } from '../../drizzle/queries.ts';
import { fate, live, procedure, router } from '../init.ts';
import { Post, postDataView } from '../views.ts';

export const postRouter = router({
  ...fate.procedures({
    view: postDataView,
  }),
  add: procedure
    .input(
      z.object({
        content: z
          .string()
          .min(1, 'Content is required')
          .max(50_000, 'Post must be at most 50000 characters.'),
        select: z.array(z.string()),
        selectionArgs,
        title: z
          .string()
          .min(1, 'Title is required')
          .max(200, 'Title must be at most 200 characters.'),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.sessionUser) {
        throw new TRPCError({
          code: 'UNAUTHORIZED',
          message: 'You must be logged in to add a comment',
        });
      }

      const plan = fate.createPlan({ ...input, ctx, view: postDataView });
      const postId = await createPostRecord({
        authorId: ctx.sessionUser.id,
        content: input.content,
        title: input.title,
      });

      if (!postId) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to create post.',
        });
      }

      const post = await fate.fetchById({ ctx, id: postId, plan });
      if (!post) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Post not found.',
        });
      }

      return (await plan.resolve(post)) as Post;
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

      const existing = await fate.resolveById({
        ctx,
        id: input.id,
        input: { select: ['id'] },
        view: postDataView,
      });

      if (!existing) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Post not found.',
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

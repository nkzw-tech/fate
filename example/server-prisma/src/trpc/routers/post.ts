import { selectionArgs, toPrismaSelect } from '@nkzw/fate/server';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import type {
  PostFindUniqueArgs,
  PostSelect,
  PostUpdateArgs,
} from '../../prisma/prisma-client/models.ts';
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

      const plan = fate.createPlan({
        ...input,
        ctx,
        view: postDataView,
      });
      const select = toPrismaSelect(plan);

      return (await plan.resolve(
        await ctx.prisma.post.create({
          data: {
            authorId: ctx.sessionUser.id,
            content: input.content,
            title: input.title,
          },
          select: select as PostSelect,
        }),
      )) as Post;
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

      const existing = await ctx.prisma.post.findUnique({
        where: {
          id: input.id,
        },
      });

      if (!existing) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Post not found.',
        });
      }

      const plan = fate.createPlan({
        ...input,
        ctx,
        view: postDataView,
      });
      const select = toPrismaSelect(plan);

      const post = (await plan.resolve(
        await ctx.prisma.post.update({
          data: {
            likes: {
              increment: 1,
            },
          },
          select,
          where: { id: input.id },
        } as PostUpdateArgs),
      )) as Post;

      live.update('Post', input.id, { changed: ['likes'] });

      return post;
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
      const post = await ctx.prisma.$transaction(async (tx) => {
        const plan = fate.createPlan({
          ...input,
          ctx,
          view: postDataView,
        });
        const select = toPrismaSelect(plan);
        const existing = await tx.post.findUnique({
          select: {
            likes: true,
          },
          where: {
            id: input.id,
          },
        });

        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Post not found',
          });
        }

        if (existing.likes <= 0) {
          return (await plan.resolve(
            await tx.post.findUniqueOrThrow({
              select,
              where: { id: input.id },
            } as PostFindUniqueArgs),
          )) as Post;
        }

        return (await plan.resolve(
          await tx.post.update({
            data: {
              likes: {
                decrement: 1,
              },
            },
            select,
            where: { id: input.id },
          } as PostUpdateArgs),
        )) as Post;
      });

      live.update('Post', input.id, { changed: ['likes'] });

      return post;
    }),
});

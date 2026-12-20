import { byIdInput, createResolver, selectionArgs } from '@nkzw/fate/server';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import type { CommentFindManyArgs, CommentSelect } from '../../prisma/prisma-client/models.ts';
import { createConnectionProcedure } from '../connection.ts';
import { maxPageSize, procedure, router } from '../init.ts';
import type { CommentItem } from '../views.ts';
import { commentDataView } from '../views.ts';

const postSelection = {
  id: true,
  title: true,
};

const isDevelopment = process.env.NODE_ENV === 'development' || Boolean(process.env.DEV);

const getCommentSelection = (select: CommentSelect) => {
  return {
    ...select,
    post: {
      select: {
        ...postSelection,
        ...(typeof select.post === 'object' ? select.post.select : undefined),
      },
    },
  } as CommentSelect;
};

export const commentRouter = router({
  add: procedure
    .input(
      z.object({
        content: z
          .string()
          .min(1, 'Content is required')
          .max(5000, 'Comment must be at most 5000 characters.'),
        postId: z.string().min(1, 'Post id is required'),
        select: z.array(z.string()),
        selectionArgs,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.sessionUser) {
        throw new TRPCError({
          code: 'UNAUTHORIZED',
          message: 'You must be logged in to add a comment',
        });
      }

      const post = await ctx.prisma.post.findUnique({
        where: {
          id: input.postId,
        },
      });

      if (!post) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Post not found',
        });
      }

      const { resolve, select } = createResolver({
        ...input,
        ctx,
        maxPageSize,
        view: commentDataView,
      });

      return resolve(
        await ctx.prisma.comment.create({
          data: {
            authorId: ctx.sessionUser.id,
            content: input.content,
            postId: input.postId,
          },
          select: getCommentSelection(select),
        }),
      ) as Promise<CommentItem & { post?: { commentCount: number } }>;
    }),
  byId: procedure.input(byIdInput).query(async ({ ctx, input }) => {
    const { resolveMany, select } = createResolver({
      ...input,
      ctx,
      maxPageSize,
      view: commentDataView,
    });
    return await resolveMany(
      await ctx.prisma.comment.findMany({
        select,
        where: { id: { in: input.ids } },
      } as CommentFindManyArgs),
    );
  }),
  delete: procedure
    .input(
      z.object({
        id: z.string().min(1, 'Comment id is required'),
        select: z.array(z.string()).default([]),
        selectionArgs,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.sessionUser) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'You must be logged in.' });
      }
      const where = { authorId: ctx.sessionUser.id, id: input.id };
      const comment = await ctx.prisma.comment.findUnique({ select: { id: true }, where });

      if (!comment) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Comment not found',
        });
      }

      const { resolve, select } = createResolver({
        ...input,
        ctx,
        maxPageSize,
        view: commentDataView,
      });

      let result = (await ctx.prisma.comment.delete({
        select: getCommentSelection(select),
        where,
      })) as CommentItem & { post?: { _count?: { comments: number } } };

      if (result.post?._count) {
        result = {
          ...result,
          post: {
            ...result.post,
            _count: {
              comments: result.post._count.comments - 1,
            },
          },
        };
      }

      return resolve(result) as Promise<CommentItem & { post?: { commentCount: number } }>;
    }),

  search: createConnectionProcedure({
    input: z.object({
      query: z.string().min(1, 'Search query is required'),
    }),
    query: async ({ ctx, cursor, direction, input, skip, take }) => {
      const query = input.args?.query?.trim();
      if (!query?.length) {
        return [];
      }

      if (isDevelopment && query.length > 1) {
        // Artificial slowdown.
        await new Promise((resolve) => setTimeout(resolve, 500));
      }

      const { resolveMany, select } = createResolver({
        ...input,
        ctx,
        maxPageSize,
        view: commentDataView,
      });
      const findOptions: CommentFindManyArgs = {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select,
        take: direction === 'forward' ? take : -take,
        where: {
          content: {
            contains: query,
            mode: 'insensitive',
          },
        },
      };

      if (cursor) {
        findOptions.cursor = { id: cursor };
        findOptions.skip = skip;
      }

      return resolveMany(await ctx.prisma.comment.findMany(findOptions));
    },
  }),
});

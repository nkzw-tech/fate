import { selectionArgs, getNestedSourceInput, hasNestedSelection } from '@nkzw/fate/server';
import { TRPCError } from '@trpc/server';
import { ilike } from 'drizzle-orm';
import { z } from 'zod';
import {
  type CommentItem,
  type PostItem,
  createCommentRecord,
  deleteCommentRecord,
} from '../../drizzle/queries.ts';
import { comment } from '../../drizzle/schema.ts';
import { fate, live, procedure, router } from '../init.ts';
import { commentDataView, postDataView } from '../views.ts';

const isDevelopment = process.env.NODE_ENV === 'development' || Boolean(process.env.DEV);

export const commentRouter = router({
  ...fate.procedures({
    list: false,
    view: commentDataView,
  }),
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

      const post = await fate.resolveById({
        ctx,
        id: input.postId,
        input: { select: ['id'] },
        view: postDataView,
      });

      if (!post) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Post not found',
        });
      }

      const plan = fate.createPlan({ ...input, ctx, view: commentDataView });
      const commentId = await createCommentRecord({
        authorId: ctx.sessionUser.id,
        content: input.content,
        postId: input.postId,
      });

      if (!commentId) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to create comment.',
        });
      }

      const comment = await fate.fetchById({ ctx, id: commentId, plan });
      if (!comment) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Comment not found',
        });
      }

      const result = await plan.resolve(comment);
      live
        .connection('Post.comments', { id: input.postId })
        .appendNode('Comment', String(comment.id));
      live.update('Post', input.postId, { changed: ['commentCount', 'comments'] });

      return result as CommentItem & { post?: { commentCount: number } };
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
      const plan = fate.createPlan({
        ...input,
        ctx,
        view: commentDataView,
      });

      const comment = await fate.fetchById<CommentItem>({
        ctx,
        extra: { extraFields: ['authorId', 'postId'] },
        id: input.id,
        plan,
      });

      if (!comment) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Comment not found',
        });
      }

      if (comment.authorId && comment.authorId !== ctx.sessionUser?.id) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'You can only delete your own comments.',
        });
      }

      const postPlan = hasNestedSelection(input.select, 'post')
        ? fate.createPlan({
            ...getNestedSourceInput(input, 'post'),
            ctx,
            view: postDataView,
          })
        : undefined;
      await deleteCommentRecord(input.id);

      if (comment.postId && postPlan) {
        comment.post = await fate.fetchById<PostItem>({
          ctx,
          id: comment.postId,
          plan: postPlan,
        });
      }

      const resolved = (await plan.resolve(comment)) as CommentItem & {
        post?: { commentCount: number };
      };

      if (comment.postId) {
        live.connection('Post.comments', { id: comment.postId }).deleteEdge('Comment', input.id);
        live.update('Post', comment.postId, { changed: ['commentCount', 'comments'] });
      }

      return resolved;
    }),

  search: fate.connection({
    input: z.object({
      query: z.string().min(1, 'Search query is required'),
    }),
    query: async ({ ctx, cursor, direction, input, take }) => {
      const query = input.args?.query?.trim();
      if (!query?.length) {
        return [];
      }

      if (isDevelopment && query.length > 1) {
        // Artificial slowdown.
        await new Promise((resolve) => setTimeout(resolve, 500));
      }

      return fate.resolveConnection({
        ctx,
        cursor,
        direction,
        extra: {
          where: ilike(comment.content, `%${query}%`),
        },
        input,
        take,
        view: commentDataView,
      });
    },
  }),
});

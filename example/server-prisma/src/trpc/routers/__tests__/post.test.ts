import { expect, test, vi } from 'vite-plus/test';
import { router } from '../../init.ts';
import { postRouter } from '../post.ts';

test('returns pagination metadata for comment connections', async () => {
  const findMany = vi.fn().mockResolvedValue([
    {
      comments: [{ id: 'comment-1' }, { id: 'comment-2' }],
      id: 'post-1',
    },
  ]);

  const appRouter = router({ post: postRouter });
  const caller = appRouter.createCaller({
    headers: {},
    prisma: { post: { findMany } } as never,
    sessionUser: null,
  });

  const result = await caller.post.byId({
    ids: ['post-1'],
    select: ['comments.id'],
    selectionArgs: { comments: { first: 1 } },
  });

  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      select: expect.objectContaining({
        comments: expect.objectContaining({ take: 2 }),
      }),
    }),
  );

  expect(result).toEqual([
    expect.objectContaining({
      comments: {
        items: [
          {
            cursor: 'comment-1',
            node: { id: 'comment-1' },
          },
        ],
        pagination: {
          hasNext: true,
          hasPrevious: false,
          nextCursor: 'comment-1',
          previousCursor: undefined,
        },
      },
      id: 'post-1',
    }),
  ]);
});

test('checks root and nested page limits before querying posts', async () => {
  const findMany = vi.fn().mockResolvedValue([]);
  const caller = router({ post: postRouter }).createCaller({
    headers: {},
    prisma: { post: { findMany } } as never,
    sessionUser: null,
  });

  await caller.post.list({ args: { first: 500 }, select: ['id'] });
  await caller.post.byId({
    ids: ['post-1'],
    select: ['comments.id'],
    selectionArgs: { comments: { last: 500 } },
  });
  expect(findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ take: 121 }));
  expect(findMany).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      select: expect.objectContaining({ comments: expect.objectContaining({ take: -121 }) }),
    }),
  );
});

test('enforces title and post body limits before creation', async () => {
  const create = vi.fn().mockResolvedValue({ id: 'post-1' });
  const caller = router({ post: postRouter }).createCaller({
    headers: {},
    prisma: { post: { create } } as never,
    sessionUser: { id: 'user-1', role: '', username: 'user-1' },
  });
  const input = { content: 'x'.repeat(50_000), select: ['id'], title: 'x'.repeat(200) };
  await expect(caller.post.add({ ...input, title: input.title + 'x' })).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });
  await expect(caller.post.add({ ...input, content: input.content + 'x' })).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });
  await caller.post.add(input);
  expect(create).toHaveBeenCalledOnce();
});

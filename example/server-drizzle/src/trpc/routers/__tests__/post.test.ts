import { expect, test, vi } from 'vite-plus/test';
import { router } from '../../init.ts';
import { postRouter } from '../post.ts';

const { unlikePostRecord } = vi.hoisted(() => ({ unlikePostRecord: vi.fn() }));
vi.mock('../../../drizzle/queries.ts', () => ({ unlikePostRecord }));
vi.mock('../../../lib/env.ts', () => ({ default: () => 'postgresql://localhost/fate' }));

test('checks the selected page before changing the post', async () => {
  const caller = router({ post: postRouter }).createCaller({
    db: {} as never,
    headers: {},
    sessionUser: null,
  });
  await expect(
    caller.post.unlike({
      id: 'post-1',
      select: ['comments.id'],
      selectionArgs: { comments: { first: -1 } },
    }),
  ).rejects.toThrow('Invalid pagination arguments.');
  expect(unlikePostRecord).not.toHaveBeenCalled();
});

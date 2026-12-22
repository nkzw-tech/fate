import { view } from 'react-fate';
import { expect, test, vi } from 'vite-plus/test';
import { createFateClient } from '../.fate/client.generated.ts';
import { fate as blog, type Post } from '../blog/server.ts';
import { startDirectory } from '../dev.ts';
import type { User } from '../directory/.fate/graph.generated.ts';

test('renaming a Directory user updates both bylines without reloading the posts', async ({
  onTestFinished,
}) => {
  const directory = await startDirectory();
  onTestFinished(() => {
    directory.close();
  });
  const fetchBlog = vi.fn((url: RequestInfo | URL, init?: RequestInit) =>
    blog.handleRequest(new Request(url, init), directory),
  );
  const client = createFateClient({ fetch: fetchBlog, url: 'https://blog.example/fate' });
  const user = view<User>()({ name: true });
  const post = view<Post>()({ author: user });
  const refs = await client.request({
    posts: { list: { items: { node: post }, pagination: { hasNext: true } } },
    user: { id: 'ada', view: user },
  });
  const bylines = () =>
    Promise.all(
      refs.posts.items.map(async ({ node }) => {
        const { author } = (await client.readView(post, node)).data;
        return (await client.readView(user, author!)).data.name;
      }),
    );
  expect(await bylines()).toEqual(['Ada Chen', 'Kai Mori', 'Ada Chen']);
  const result = await client.mutations.user.rename({ input: { name: 'Rin Ito' }, view: user });
  expect(result.error).toBeUndefined();
  expect((await client.readView(user, refs.user!)).data.name).toBe('Rin Ito');
  expect(await bylines()).toEqual(['Rin Ito', 'Kai Mori', 'Rin Ito']);
  expect(fetchBlog).toHaveBeenCalledTimes(2);
});

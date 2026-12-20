import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { createServer } from 'vite';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { view } from '../../view.ts';
import { fate } from '../../vite.ts';

type Comment = { __typename: 'Comment'; content: string; id: string };
type Post = { __typename: 'Post'; id: string; title: string };

const CommentView = view<Comment>()({ content: true, id: true });
const PostView = view<Post>()({ id: true, title: true });

const serverModule = (roots: string) => `
  import { initTRPC } from '@trpc/server';
  import { dataView, list } from '@nkzw/fate/server';

  const t = initTRPC.create();
  const input = (value) => value;
  const byId = (rows) =>
    t.procedure.input(input).query(({ input }) => rows.filter(({ id }) => input.ids.includes(id)));
  const listOf = (rows) =>
    t.procedure.input(input).query(() => ({
      items: rows.map((node) => ({ cursor: node.id, node })),
      pagination: { hasNext: false, hasPrevious: false },
    }));

  const comments = [{ content: 'Hello', id: 'comment-1' }];
  const posts = [{ id: 'post-1', title: 'Apple' }];

  export const commentDataView = dataView('Comment')({ content: true, id: true });
  export const postDataView = dataView('Post')({
    comments: list(commentDataView),
    id: true,
    title: true,
  });
  export const Root = { ${roots} };

  export const appRouter = t.router({
    comment: t.router({
      byId: byId(comments),
      edit: t.procedure.input(input).mutation(({ input }) => ({ content: input.content, id: input.id })),
      list: listOf(comments),
    }),
    post: t.router({
      byId: byId(posts),
      list: listOf(posts),
      recentComments: listOf(comments),
    }),
  });
`;

/** Generates a client with the Vite plugin and connects it to the tRPC server. */
const createGeneratedClient = async (roots: string) => {
  const source = path.resolve(import.meta.dirname, '../..');
  // Inside the package, so the server module can import `@trpc/server`.
  const root = await mkdtemp(path.join(source, '../node_modules/.fate-trpc-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await writeFile(path.join(root, 'router.ts'), serverModule(roots));

  const server = await createServer({
    configFile: false,
    logLevel: 'silent',
    plugins: [fate({ module: './router.ts', transport: 'trpc' })],
    resolve: {
      alias: [
        { find: /^@nkzw\/fate$/, replacement: path.join(source, 'index.ts') },
        { find: /^@nkzw\/fate\/server$/, replacement: path.join(source, 'server.ts') },
      ],
    },
    root,
    server: { middlewareMode: true, watch: null },
  });
  onTestFinished(() => server.close());

  const [{ createFateClient }, { appRouter }, { httpLink }] = await Promise.all(
    ['@nkzw/fate/client', '/router.ts', '@trpc/client'].map((id) => server.ssrLoadModule(id)),
  );
  return createFateClient({
    links: [
      httpLink({
        fetch: (url: string, init: RequestInit) =>
          fetchRequestHandler({
            endpoint: '/trpc',
            req: new Request(url, init),
            router: appRouter,
          }),
        url: 'http://localhost/trpc',
      }),
    ],
  });
};

const edit = { input: { content: 'Edited', id: 'comment-1' }, view: CommentView };

test('a router is generated when its type has a root', async () => {
  const client = await createGeneratedClient(
    'comments: list(commentDataView), posts: list(postDataView)',
  );

  await client.request({ comment: { id: 'comment-1', view: CommentView } });
  expect(client.store.read('Comment:comment-1')).toMatchObject({ content: 'Hello' });

  await client.mutations.comment.edit(edit);
  expect(client.store.read('Comment:comment-1')).toMatchObject({ content: 'Edited' });
}, 30_000);

test.fails('records load by ID when their type has no root', async () => {
  const client = await createGeneratedClient('posts: list(postDataView)');

  await client.request({ comment: { id: 'comment-1', view: CommentView } });
  expect(client.store.read('Comment:comment-1')).toMatchObject({ content: 'Hello' });
}, 30_000);

test.fails('mutations are generated when their type has no root', async () => {
  const client = await createGeneratedClient('posts: list(postDataView)');

  expect(client.mutations.comment?.edit).toBeTypeOf('function');
  await client.mutations.comment.edit(edit);
  expect(client.store.read('Comment:comment-1')).toMatchObject({ content: 'Edited' });
}, 30_000);

test.fails('a router keeps its own type when a root of another type uses it', async () => {
  const client = await createGeneratedClient(`
    recentComments: { procedure: 'recentComments', router: 'post', view: list(commentDataView) },
    comments: list(commentDataView),
    posts: list(postDataView),
  `);

  await client.request({ post: { id: 'post-1', view: PostView } });
  expect(client.store.read('Post:post-1')).toMatchObject({ title: 'Apple' });
}, 30_000);

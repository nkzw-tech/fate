import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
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
  export type Comment = { __typename: 'Comment'; content: string; id: string };
  type ReadInput = { ids: string[]; select: string[]; selectionArgs?: Record<string, Record<string, unknown>> };
  type EditInput = { content: string; id: string; select: string[] };
  const input = (value: unknown) => value as ReadInput;
  const byId = <T extends { id: string }>(rows: T[]) =>
    t.procedure.input(input).query(({ input }) => rows.filter(({ id }) => input.ids.includes(id)));
  const listOf = <T extends { id: string }>(rows: T[]) =>
    t.procedure.input(input).query(() => ({
      items: rows.map((node) => ({ cursor: node.id, node })),
      pagination: { hasNext: false, hasPrevious: false },
    }));

  const comments = [{ content: 'Hello', id: 'comment-1' }];
  const posts = [{ id: 'post-1', title: 'Apple' }];

  export const commentDataView = dataView<typeof comments[number]>('Comment')({ content: true, id: true });
  export const postDataView = dataView<typeof posts[number] & {comments: typeof comments}>('Post')({
    comments: list(commentDataView),
    id: true,
    title: true,
  });
  export const Root = { ${roots} };

  export const appRouter = t.router({
    comment: t.router({
      byId: byId(comments),
      edit: t.procedure.input((value: unknown) => value as EditInput).mutation(({ input }) => ({ content: input.content, id: input.id })),
      list: listOf(comments),
    }),
    post: t.router({
      byId: byId(posts),
      list: listOf(posts),
      recentComments: listOf(comments),
    }),
  });
  export type AppRouter = typeof appRouter;
`;

/** Generates a client with the Vite plugin and connects it to the tRPC server. */
const createGeneratedClient = async (roots: string, checkTypes = false) => {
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
  if (checkTypes) {
    await writeFile(
      path.join(root, 'check.ts'),
      `
      import { view } from '@nkzw/fate';
      import type { Comment } from './router.ts';
      import { createFateClient } from './.fate/client.generated.ts';
      const client = createFateClient({ links: [] });
      const CommentView = view<Comment>()({ content: true, id: true });
      client.request({ comment: { id: '1', view: CommentView } });
      client.mutations.comment.edit({ input: { content: 'Edited', id: '1' }, view: CommentView });
      // @ts-expect-error The generated mutation requires content.
      client.mutations.comment.edit({ input: { id: '1' } });
    `,
    );
    await writeFile(
      path.join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          allowImportingTsExtensions: true,
          module: 'nodenext',
          noEmit: true,
          paths: {
            '@nkzw/fate': [path.join(source, '../lib/index.d.mts')],
            '@nkzw/fate/client': [path.join(source, '../lib/clientStub.d.mts')],
            '@nkzw/fate/server': [path.join(source, '../lib/server.d.mts')],
          },
          skipLibCheck: true,
          strict: true,
          target: 'esnext',
        },
        files: ['./check.ts'],
      }),
    );
    await promisify(execFile)(process.execPath, [
      path.resolve(source, '../../../node_modules/tsrs/bin/tsrs'),
      '-p',
      path.join(root, 'tsconfig.json'),
    ]).catch((error: Error & { stdout: string }) => {
      throw new Error(error.stdout || error.message, { cause: error });
    });
  }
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

test('records load by ID when their type has no root', async () => {
  const client = await createGeneratedClient('posts: list(postDataView)', true);

  await client.request({ comment: { id: 'comment-1', view: CommentView } });
  expect(client.store.read('Comment:comment-1')).toMatchObject({ content: 'Hello' });
}, 30_000);

test('mutations are generated when their type has no root', async () => {
  const client = await createGeneratedClient('posts: list(postDataView)');

  expect(client.mutations.comment?.edit).toBeTypeOf('function');
  await client.mutations.comment.edit(edit);
  expect(client.store.read('Comment:comment-1')).toMatchObject({ content: 'Edited' });
}, 30_000);

test('a router keeps its own type when a root of another type uses it', async () => {
  const client = await createGeneratedClient(`
    recentComments: { procedure: 'recentComments', router: 'post', view: list(commentDataView) },
    comments: list(commentDataView),
    posts: list(postDataView),
  `);

  await client.request({ post: { id: 'post-1', view: PostView } });
  expect(client.store.read('Post:post-1')).toMatchObject({ title: 'Apple' });
}, 30_000);

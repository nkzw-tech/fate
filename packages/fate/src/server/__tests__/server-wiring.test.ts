import { expect, expectTypeOf, test } from 'vite-plus/test';
import { createClient } from '../../client.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import { mutation } from '../../mutation.ts';
import { toEntityId } from '../../ref.ts';
import { clientRoot } from '../../root.ts';
import { view } from '../../view.ts';
import { dataView, list, memo, resolver } from '../dataView.ts';
import { createFateServer } from '../http.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';

type PostRow = { id: string; likes: number; title: string };
type EmojiRow = { id: string; name: string };
type Post = { __typename: 'Post'; id: string; likes: number; title: string };
type Emoji = { __typename: 'Emoji'; id: string; name: string };
type RenameInput = { id: string; title: string };

// A Prisma stand-in. Emoji rows can be found by id or by their unique name,
// the way a source keyed by either column would behave.
const createDatabase = () => {
  const posts: Array<PostRow> = [{ id: 'p1', likes: 3, title: 'Draft' }];
  const emojis: Array<EmojiRow> = [{ id: 'e1', name: 'party' }];
  type Where = { where?: { id?: { in?: Array<string> } } };
  return {
    emojis,
    posts,
    prisma: {
      emoji: {
        findMany: async ({ where }: Where) =>
          emojis.filter(
            ({ id, name }) => where?.id?.in?.some((key) => key === id || key === name) ?? true,
          ),
      },
      post: {
        findMany: async ({ where }: Where) =>
          posts.filter(({ id }) => where?.id?.in?.includes(id) ?? true),
      },
    },
  };
};

type AppContext = { db: ReturnType<typeof createDatabase> };

const postView = dataView<PostRow>('Post')({ id: true, likes: true, title: true });
const emojiView = dataView<EmojiRow>('Emoji')({ id: true, name: true });

const PostView = view<Post>()({ id: true, likes: true, title: true });
const EmojiView = view<Emoji>()({ id: true, name: true });

const setup = () => {
  const db = createDatabase();
  const sources = createPrismaSourceAdapter<AppContext>({
    prisma: (ctx) => ctx.db.prisma,
    views: [postView, emojiView],
  });
  const rename = ({ id, title }: RenameInput) => {
    db.posts.find((post) => post.id === id)!.title = title;
    return id;
  };

  // Resolver arguments are annotated by hand. `createFateServer` doesn't infer
  // them from `context` (see the type test at the end of this file).
  type Resolve<Input> = { ctx: AppContext; input: Input; select: Array<string> };

  const server = createFateServer({
    context: (): AppContext => ({ db }),
    mutations: {
      // Today: write, then read the selected fields back through the adapter.
      renamePostAndRead: {
        resolve: ({ ctx, input, select }: Resolve<RenameInput>) =>
          sources.resolveById({ ctx, id: rename(input), input: { select }, view: postView }),
        type: 'Post',
      },
      // Proposed: return the id. fate already knows the type and the selection.
      renamePost: {
        resolve: ({ input }: Resolve<RenameInput>) => ({ id: rename(input) }),
        type: 'Post',
      },
    },
    queries: {
      // Proposed `byKey(emojiView, ({ name }, ctx) => id)`, written as today's
      // custom query that maps the alternate key to the record's id.
      emojiByName: {
        resolve: ({ ctx, input }: Resolve<{ args?: { name: string } }>) => ({
          id: ctx.db.emojis.find((emoji) => emoji.name === input.args?.name)!.id,
        }),
        type: 'Emoji',
      },
    },
    roots: { emojiByName: emojiView, posts: list(postView) },
    sources,
  });

  const mutations = {
    renamePost: mutation<Post, RenameInput, Post>('Post'),
    renamePostAndRead: mutation<Post, RenameInput, Post>('Post'),
  };
  // The by-id roots match what native codegen emits for each type.
  const roots = {
    emoji: clientRoot<Array<Emoji>, 'Emoji'>('Emoji'),
    emojiByName: clientRoot<Emoji, 'Emoji'>('Emoji'),
    post: clientRoot<Array<Post>, 'Post'>('Post'),
  };
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: createHTTPTransport({
      fetch: async (_url, init) => server.handleRequest(new Request('http://localhost/fate', init)),
      live: false,
      url: '/fate',
    }),
    types: [{ type: 'Post' }, { type: 'Emoji' }],
  });
  return { client };
};

test('a mutation that reads its result through the adapter returns the selected fields', async () => {
  const { client } = setup();
  const response = await client.actions.renamePostAndRead.with(PostView)(null, {
    input: { id: 'p1', title: 'Renamed' },
  });

  expect(response).toEqual({
    error: undefined,
    result: { id: 'p1', likes: 3, title: 'Renamed' },
  });
  expect(client.store.read(toEntityId('Post', 'p1'))?.title).toBe('Renamed');
});

// Today the response is `{ id: 'p1' }` and the client keeps the stale title.
test.fails('a mutation that returns only an id comes back with its selected fields', async () => {
  const { client } = setup();
  await client.request({ post: { id: 'p1', view: PostView } });
  expect(client.store.read(toEntityId('Post', 'p1'))?.title).toBe('Draft');

  const response = await client.actions.renamePost.with(PostView)(null, {
    input: { id: 'p1', title: 'Renamed' },
  });

  expect(response).toEqual({
    error: undefined,
    result: { id: 'p1', likes: 3, title: 'Renamed' },
  });
  expect(client.store.read(toEntityId('Post', 'p1'))?.title).toBe('Renamed');
});

// Today the root normalizes `Emoji:e1` as `{ id: 'e1' }`, without `name`.
test.fails('a root that maps an alternate key to an id returns the selected fields', async () => {
  const { client } = setup();
  const request = { emojiByName: { args: { name: 'party' }, view: EmojiView } };
  await client.request(request);

  expect(client.store.read(toEntityId('Emoji', 'e1'))).toEqual({ id: 'e1', name: 'party' });
  const { data } = await client.readView(EmojiView, client.getRequestResult(request).emojiByName!);
  expect(data).toEqual({ id: 'e1', name: 'party' });
});

// Today the source returns `Emoji:e1`, but the client files the result under
// `Emoji:party` and the read fails with "Could not find 'Emoji:party'".
test.fails('a by-id lookup by an alternate key normalizes under the real id', async () => {
  const { client } = setup();
  const request = { emoji: { id: 'party', view: EmojiView } };
  await client.request(request);

  expect(client.store.read(toEntityId('Emoji', 'e1'))).toEqual({ id: 'e1', name: 'party' });
  const { data } = await client.readView(EmojiView, client.getRequestResult(request).emoji!);
  expect(data).toEqual({ id: 'e1', name: 'party' });
});

// Each `@ts-expect-error` marks a place where `ctx` is `AppContext | undefined`
// today. Once fate always passes the bound context, the directives become
// unused and type checking fails until they're removed.
test('data view fields receive an optional context', () => {
  resolver<PostRow, string, AppContext>({
    authorize: (_post, ctx) => {
      // @ts-expect-error Proposed: `ctx` is always the server's context.
      expectTypeOf(ctx).toEqualTypeOf<AppContext>();
      return true;
    },
    resolve: (post, ctx) => {
      // @ts-expect-error Proposed: `ctx` is always the server's context.
      expectTypeOf(ctx).toEqualTypeOf<AppContext>();
      return post.title;
    },
    select: ({ context }) => {
      // @ts-expect-error Proposed: `context` is always the server's context.
      expectTypeOf(context).toEqualTypeOf<AppContext>();
    },
  });

  memo<PostRow, number, AppContext>({
    resolve: (post, _deps, ctx) => {
      // @ts-expect-error Proposed: `ctx` is always the server's context.
      expectTypeOf(ctx).toEqualTypeOf<AppContext>();
      return post.likes;
    },
  });

  // Without the third type argument, `ctx` is `unknown`. Proposed: the context
  // type is bound once, so data views don't repeat it on every field.
  resolver<PostRow, string>({
    resolve: (post, ctx) => {
      expectTypeOf(ctx).toEqualTypeOf<unknown>();
      return post.title;
    },
  });
});

test('server resolvers do not infer the context type', () => {
  createFateServer({
    context: (): AppContext => ({ db: createDatabase() }),
    queries: {
      firstPost: {
        // @ts-expect-error Proposed: `ctx` is `AppContext`. Today it's an implicit `any`.
        resolve: ({ ctx }) => ctx.db.posts[0],
        type: 'Post',
      },
    },
    roots: {},
    sources: createPrismaSourceAdapter<AppContext>({ views: [postView] }),
  });
});

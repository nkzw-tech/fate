import { expect, expectTypeOf, test } from 'vite-plus/test';
import { createClient } from '../../client.ts';
import { createClientSource } from '../../codegen/client.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import { mutation } from '../../mutation.ts';
import { toEntityId } from '../../ref.ts';
import { clientRoot } from '../../root.ts';
import {
  createFateServer,
  dataView,
  list,
  resolveSourceById,
  type DataViewResult,
  type InferFateAPI,
  type SourceDefinition,
  type SourceInput,
} from '../../server.ts';
import { view } from '../../view.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';

type PostRow = { id: string; likes: number; title: string };
type EmojiRow = { id: string; name: string };
type Post = { __typename: 'Post'; id: string; likes: number; title: string };
type Emoji = { __typename: 'Emoji'; id: string; name: string };
type RenameInput = { id: string; title: string };

// A Prisma stand-in that returns rows by id.
const findMany =
  <Row extends { id: string }>(rows: Array<Row>) =>
  async ({ where }: { where?: { id?: { in?: Array<string> } } }) =>
    rows.filter(({ id }) => where?.id?.in?.includes(id) ?? true);

const createDatabase = () => {
  const posts: Array<PostRow> = [{ id: 'p1', likes: 3, title: 'Draft' }];
  const emojis: Array<EmojiRow> = [{ id: 'e1', name: 'party' }];
  return {
    emojis,
    posts,
    prisma: { post: { findMany: findMany(posts) } },
  };
};

type AppContext = { db: ReturnType<typeof createDatabase> };

const postView = dataView<PostRow>('Post')({ id: true, likes: true, title: true });
const emojiView = dataView<EmojiRow>('Emoji')({ id: true, name: true });

const PostView = view<Post>()({ id: true, likes: true, title: true });
const EmojiView = view<Emoji>()({ id: true, name: true });

const setup = () => {
  const db = createDatabase();
  const adapter = createPrismaSourceAdapter<AppContext>({
    prisma: (ctx) => ctx.db.prisma,
    views: [postView],
  });
  const rename = ({ id, title }: RenameInput) => {
    db.posts.find((post) => post.id === id)!.title = title;
    return id;
  };

  // Combine an app-owned source with an ORM, using only the public server API.
  const emojiSource = { id: 'id', view: emojiView };
  const { registry } = adapter;
  registry.set(emojiSource, {
    byIds: async ({ ctx, ids }) => ctx.db.emojis.filter((row) => ids.includes(row.id)),
  });
  const getSource = (view: SourceDefinition['view']) =>
    view.fields === emojiView.fields ? emojiSource : adapter.getSource(view);

  const byKey = <V extends SourceDefinition['view'], Args extends Record<string, unknown>>(
    view: V,
    find: (
      args: Args | undefined,
      ctx: AppContext,
    ) => string | undefined | Promise<string | undefined>,
  ) => ({
    resolve: async ({ ctx, input }: { ctx: AppContext; input: SourceInput<Args> }) => {
      const id = await find(input.args, ctx);
      return id === undefined
        ? null
        : resolveSourceById({ ctx, id, input, registry, source: getSource(view) });
    },
    view,
  });
  const returning = <V extends SourceDefinition['view'], Input>(
    view: V,
    write: (input: Input, ctx: AppContext) => string | Promise<string>,
  ) => ({
    resolve: async ({
      ctx,
      input,
      select,
    }: {
      ctx: AppContext;
      input: Input;
      select: Array<string>;
    }) =>
      resolveSourceById({
        ctx,
        id: await write(input, ctx),
        input: { select },
        registry,
        source: getSource(view),
      }) as Promise<Partial<DataViewResult<V>> | null>,
    type: view.typeName,
  });
  const queries = {
    emojiByName: byKey(
      emojiView,
      (args: { name: string } | undefined, ctx) =>
        ctx.db.emojis.find((row) => row.name === args?.name)?.id,
    ),
  };
  const Root = { ...queries, posts: list(postView) };
  const server = createFateServer({
    context: (): AppContext => ({ db }),
    mutations: { renamePost: returning(postView, rename) },
    queries,
    roots: Root,
    sources: { getSource, registry },
  });

  type API = InferFateAPI<typeof server>;
  type Rename = API['mutations']['renamePost'];
  const mutations = {
    renamePost: mutation<Post, Rename['input'], Rename['output']>('Post'),
  };
  // `post` is the by-id root native codegen emits for the `Post` type.
  const roots = {
    emojiByName: clientRoot<API['queries']['emojiByName']['output'], 'Emoji'>('Emoji'),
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
  return { client, fate: server, Root };
};

test('a single declaration supplies both native codegen and the query resolver', () => {
  const { fate, Root } = setup();
  const generated = createClientSource({
    moduleExports: { fate, Root },
    moduleName: './contract.ts',
    transport: 'native',
  });
  expect(generated).toContain("'emojiByName': clientRoot<");
  expect(generated).toContain("'post': clientRoot<");
  expect(generated).toContain("'renamePost': mutation<");
});

test('an explicit mutation helper reads the selected fields after writing', async () => {
  const { client } = setup();
  await client.request({ post: { id: 'p1', view: PostView } });
  expect(client.store.read(toEntityId('Post', 'p1'))?.title).toBe('Draft');

  const response = await client.actions.renamePost.with(PostView)(null, {
    input: { id: 'p1', title: 'Renamed' },
  });

  expectTypeOf(response.result?.title).toEqualTypeOf<string | undefined>();
  expect(response).toEqual({
    error: undefined,
    result: { id: 'p1', likes: 3, title: 'Renamed' },
  });
  expect(client.store.read(toEntityId('Post', 'p1'))?.title).toBe('Renamed');
});

test('a root that maps an alternate key to an id returns the selected fields', async () => {
  const { client } = setup();
  const request = { emojiByName: { args: { name: 'party' }, view: EmojiView } };
  await client.request(request);

  expect(client.store.read(toEntityId('Emoji', 'e1'))).toEqual({ id: 'e1', name: 'party' });
  const { data } = await client.readView(EmojiView, client.getRequestResult(request).emojiByName!);
  expect(data).toEqual({ __typename: 'Emoji', id: 'e1', name: 'party' });
});

test('an unknown key returns null without inventing an entity id', async () => {
  const { client } = setup();
  const result = await client.request({
    emojiByName: { args: { name: 'unknown' }, view: EmojiView },
  });
  expect(result.emojiByName).toBeNull();
});

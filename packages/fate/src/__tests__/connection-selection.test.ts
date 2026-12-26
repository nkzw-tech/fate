import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { alias } from '../alias.ts';
import { clientSchema } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { defer } from '../defer.ts';
import { errorBoundary } from '../error-boundary.ts';
import { FieldFailure } from '../field-errors.ts';
import { createConnectionReader, getNodeView } from '../list.ts';
import type { FateMutations } from '../mutation.ts';
import { clientRoot } from '../root.ts';
import { getSelectionPlan } from '../selection.ts';
import { dataView, memo } from '../server/dataView.ts';
import type { ConnectionMetadata, SelectionOf, ViewData, ViewRef } from '../types.ts';
import { ConnectionTag, ViewsTag } from '../types.ts';
import { view } from '../view.ts';
import { when } from '../when.ts';

type MapData = {
  __typename: 'Map';
  id: string;
  secret: string;
  tags: Array<string>;
  title: string;
};
type User = { __typename: 'User'; id: string; maps: Array<MapData> | null };
const Card = view<MapData>()(({ locale }: { locale: string }) => ({
  title: { args: { locale } },
}));
const Selection = {
  args: { first: 1 },
  items: { cursor: true, node: { card: alias(Card({ locale: 'ja' })), id: true, tags: true } },
  pagination: { hasNext: true, nextCursor: true },
} as const;
const Maps = view<User>()({ maps: Selection });

const page = (id: string, title: string, tags: Array<string>, hasNext: boolean) => [
  {
    id: 'owner',
    maps: {
      items: [{ cursor: id, node: { id, tags, title } }],
      pagination: { hasNext, hasPrevious: false, nextCursor: id },
    },
  },
];

test('types inline connection nodes using their selected fields and named bound refs', () => {
  type Data = ViewData<User, SelectionOf<typeof Maps>>;
  type Connection = NonNullable<Data['maps']>;
  type Node = Connection['items'][number]['node'];
  expectTypeOf<Node['tags']>().toEqualTypeOf<Array<string>>();
  expectTypeOf<Node['id']>().toEqualTypeOf<string>();
  expectTypeOf<Node['card']>().toEqualTypeOf<ViewRef<'Map'>>();
  expectTypeOf<Extract<Data['maps'], null>>().toEqualTypeOf<null>();
  expectTypeOf<Extract<keyof Node, 'secret' | 'title'>>().toEqualTypeOf<never>();
  expectTypeOf<Connection['items'][number]['cursor']>().toEqualTypeOf<string>();
  expectTypeOf<Connection['pagination']['hasNext']>().toEqualTypeOf<boolean>();
  expectTypeOf<Extract<keyof Connection['pagination'], 'hasPrevious'>>().toEqualTypeOf<never>();
});

test('distinguishes plain inline node selections from masked node views', () => {
  const Plain = view<User>()({ maps: { items: { node: { tags: true } } } });
  const Masked = view<User>()({ maps: { items: { node: Card({ locale: 'ja' }) } } });
  type PlainItems = NonNullable<ViewData<User, SelectionOf<typeof Plain>>['maps']>['items'];
  type MaskedItems = NonNullable<ViewData<User, SelectionOf<typeof Masked>>['maps']>['items'];
  expectTypeOf<PlainItems[number]['node']['tags']>().toEqualTypeOf<Array<string>>();
  expectTypeOf<Extract<keyof PlainItems[number], 'cursor'>>().toEqualTypeOf<never>();
  expectTypeOf<MaskedItems[number]['node']>().toEqualTypeOf<ViewRef<'Map'>>();
  expectTypeOf<
    Extract<keyof MaskedItems[number]['node'], 'tags' | 'title'>
  >().toEqualTypeOf<never>();
});

test('keeps refs and directly selected fields when inline nodes spread masked views', () => {
  const Composed = view<User>()({
    maps: { items: { node: { ...Card({ locale: 'ja' }), tags: true } } },
  });
  type Node = NonNullable<
    ViewData<User, SelectionOf<typeof Composed>>['maps']
  >['items'][number]['node'];
  expectTypeOf<Node['tags']>().toEqualTypeOf<Array<string>>();
  expectTypeOf<Node[typeof ViewsTag]>().toEqualTypeOf<Set<string>>();
  expectTypeOf<Node>().toExtend<ViewRef<'Map'>>();
  expectTypeOf<Extract<keyof Node, 'title' | 'secret'>>().toEqualTypeOf<never>();
});

test('retains nullable and conditional fields inside an inline node selection', () => {
  type NullableMap = MapData & { description: string | null };
  type Owner = { __typename: 'Owner'; maps: Array<NullableMap> };
  const Conditional = view<Owner>()(({ enabled }: { enabled: boolean }) => ({
    maps: { items: { node: { description: true, tags: when(enabled, true) } } },
  }));
  type Node = ViewData<Owner, SelectionOf<typeof Conditional>>['maps']['items'][number]['node'];
  expectTypeOf<Node['description']>().toEqualTypeOf<string | null>();
  expectTypeOf<Node['tags']>().toEqualTypeOf<Array<string> | undefined>();
});

test('inline node data and bound child refs stay typed and masked after pagination', async () => {
  const fetchById = vi
    .fn()
    .mockResolvedValueOnce(page('1', 'First', ['published'], true))
    .mockResolvedValueOnce(page('2', 'Second', ['draft'], false));
  const client = createClient({
    roots: {},
    transport: { fetchById },
    types: [{ fields: { maps: { listOf: 'Map' } }, type: 'User' }, { type: 'Map' }],
  });
  const ref = client.ref('User', 'owner', Maps);
  const read = async () =>
    (await client.readView<User, SelectionOf<typeof Maps>, typeof Maps>(Maps, ref)).data.maps!;
  const initial = await read();
  expect(initial.items[0].node.tags).toEqual(['published']);
  expect(initial.items[0].node.card).not.toHaveProperty('title');
  expect((await client.readView(Card, initial.items[0].node.card)).data).toMatchObject({
    title: 'First',
  });
  await client.loadConnection(
    Selection.items.node,
    (initial as typeof initial & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag],
    { after: '1', first: 1 },
  );
  const next = await read();
  expect(next.items.map(({ node }) => node.tags)).toEqual([['published'], ['draft']]);
  expect(next.items.map(({ cursor }) => cursor)).toEqual(['1', '2']);
  expect((await client.readView(Card, next.items[1].node.card)).data).toMatchObject({
    title: 'Second',
  });
  expect(next.pagination.hasNext).toBe(false);
  expect(fetchById).toHaveBeenCalledTimes(2);
});

test('metadata filtering preserves selected schema fields that share configuration names', () => {
  type LiveMap = MapData & { live: boolean };
  type Owner = { __typename: 'Owner'; maps: Array<LiveMap> };
  const Inline = view<Owner>()({ maps: { items: { node: { live: true } } } });
  type Node = ViewData<Owner, SelectionOf<typeof Inline>>['maps']['items'][number]['node'];
  expectTypeOf<Node['live']>().toEqualTypeOf<boolean>();
});

const metadata = (value: unknown) =>
  (value as { [ConnectionTag]: ConnectionMetadata })[ConnectionTag];

test('the list reader preserves bound refs and inline fields on the same node', async () => {
  const maps = { items: { node: { ...Card({ locale: 'ja' }), tags: true } } } as const;
  const UserView = view<User>()({ maps });
  const fetchById = vi.fn().mockResolvedValueOnce(page('1', 'First', ['published'], false));
  const client = createClient({
    roots: { user: clientRoot<User, 'User'>('User') },
    transport: { fetchById },
    types: [{ fields: { maps: { listOf: 'Map' } }, type: 'User' }, { type: 'Map' }],
  });
  const { user } = await client.request({ user: { id: 'owner', view: UserView } });
  const { data } = await client.readView(UserView, user);
  const reader = createConnectionReader(client, metadata(data.maps), getNodeView(maps));
  const read = () => (reader.getSnapshot()!.rows as NonNullable<typeof data.maps>['items'])[0].node;
  const node = read();
  expect(node).toMatchObject({ id: '1', tags: ['published'] });
  expect(node).not.toHaveProperty('title');
  expect((await client.readView(Card, node)).data).toMatchObject({ title: 'First' });
  client.write('Map', { id: '1', tags: ['new'] }, new Set(['tags']));
  expect(read().tags).toEqual(['new']);
  expect(fetchById).toHaveBeenCalledTimes(1);
});

test.each(['null', 'result'])('inline nodes recover inside a %s row boundary', async (mode) => {
  const inline = { tags: true } as const;
  const maps = {
    items: {
      node: mode === 'null' ? errorBoundary(inline, { fallback: null }) : errorBoundary(inline),
    },
  };
  const UserView = view<User>()({ maps });
  const client = createClient({
    roots: {},
    transport: {
      fetchById: async () => page('1', 'First', ['published'], false),
      supportsFieldErrors: true,
    },
    types: [{ fields: { maps: { listOf: 'Map' } }, type: 'User' }, { type: 'Map' }],
  });
  const { data } = await client.readView(UserView, client.ref<User>('User', 'owner', UserView));
  const reader = createConnectionReader(client, metadata(data.maps), getNodeView(maps));
  const listener = vi.fn();
  const stop = reader.subscribe(listener);
  try {
    const rows = () => reader.getSnapshot()!.rows;
    const success = (tag: string) => {
      const value = { id: '1', tags: [tag] };
      return [{ node: mode === 'null' ? value : { ok: true, value } }];
    };
    expect(rows()).toMatchObject(success('published'));
    const tags = new FieldFailure([{ message: 'offline', path: ['tags'] }]);
    client.write('Map', { id: '1', tags }, new Set(['tags']));
    await Promise.resolve();
    expect(rows()).toMatchObject([{ node: mode === 'null' ? null : { ok: false } }]);
    client.write('Map', { id: '1', tags: ['new'] }, new Set(['tags']));
    await Promise.resolve();
    expect(rows()).toMatchObject(success('new'));
    expect(listener).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

test('a root list keeps its original ref when the node spreads a view', async () => {
  const maps = { items: { node: { ...Card({ locale: 'ja' }), tags: true } } } as const;
  const roots = { maps: clientRoot<MapData, 'Map'>('Map') };
  const client = createClient<[typeof roots, FateMutations]>({
    roots,
    transport: {
      fetchById: async () => [],
      fetchList: async () => page('1', 'First', ['published'], false)[0].maps,
    },
    types: [{ type: 'Map' }],
  });
  const { maps: connection } = await client.request({ maps: { list: maps } });
  const view = getNodeView(maps);
  const list = createConnectionReader(client, metadata(connection), view).getSnapshot()!;
  expect(list.rows).toBeUndefined();
  expect(client.rootListRef(list.ids[0], view)).toBe(connection.items[0].node);
});

const deferredMaps = () =>
  ({ items: { node: { id: true, title: defer({ args: { locale: 'ja' } }) } } }) as const;

test.each(['cache-only', 'retained'])(
  'deferred inline fields respect a %s request',
  async (mode) => {
    const UserView = view<User>()({ maps: deferredMaps() });
    const request = { user: { id: 'owner', view: UserView } };
    const fetchById = vi.fn(async () => {
      throw new Error('Unexpected refetch');
    });
    const client = createClient({
      gcReleaseBufferSize: 0,
      roots: { user: clientRoot<User, 'User'>('User') },
      transport: { fetchById },
      types: [{ fields: { maps: { listOf: 'Map' } }, type: 'User' }, { type: 'Map' }],
    });
    const plan = getSelectionPlan(UserView, null);
    client.write('User', page('1', 'First', [], false)[0], plan.paths, plan);
    const retained = client.retain(request);
    try {
      const { user } =
        mode === 'cache-only'
          ? client.observeRequest(request, { mode }).getSnapshot().data!
          : await client.request(request);
      const { data } = await client.readView(UserView, user);
      const reader = createConnectionReader(
        client,
        metadata(data.maps),
        getNodeView(deferredMaps()),
      );
      const rows = reader.getSnapshot()!.rows as NonNullable<typeof data.maps>['items'];
      const read = async () => (await client.readDeferred(rows[0].node.title)).data;
      if (mode === 'cache-only') {
        await expect(read()).rejects.toThrow('Cache-only view is missing selected fields');
      } else {
        const card = getSelectionPlan(Card({ locale: 'ja' }), null);
        client.write('Map', { id: '1', title: 'First' }, card.paths, card);
        expect(await read()).toBe('First');
        client.gc();
        expect(await read()).toBe('First');
      }
      expect(fetchById).not.toHaveBeenCalled();
    } finally {
      retained.dispose();
    }
  },
);

const replyPage = (id: string, hasNext: boolean) => ({
  items: [{ cursor: id, node: { id, text: id } }],
  pagination: { hasNext, hasPrevious: false, nextCursor: id },
});

test('inline rows keep the parent window when a nested connection loads a page', async () => {
  type Reply = { __typename: 'Reply'; id: string; text: string };
  type Comment = { __typename: 'Comment'; id: string; replies: Array<Reply> };
  type Post = { __typename: 'Post'; comments: Array<Comment>; id: string };
  const replies = { args: { first: 1 }, items: { node: { id: true, text: true } } } as const;
  const comments = {
    args: { first: 1 },
    items: { node: errorBoundary({ id: true, replies }, { fallback: null }) },
  } as const;
  const PostView = view<Post>()({ comments });
  const fetchById = vi
    .fn()
    .mockResolvedValueOnce([
      {
        comments: {
          items: [{ cursor: 'c', node: { id: 'c', replies: replyPage('1', true) } }],
          pagination: { hasNext: false, hasPrevious: false },
        },
        id: 'p',
      },
    ])
    .mockResolvedValueOnce([{ id: 'c', replies: replyPage('2', false) }]);
  const client = createClient({
    roots: {},
    transport: { fetchById, supportsFieldErrors: true },
    types: [
      { fields: { comments: { listOf: 'Comment' } }, type: 'Post' },
      { fields: { replies: { listOf: 'Reply' } }, type: 'Comment' },
      { fields: { text: 'scalar' }, type: 'Reply' },
    ],
  });
  const { data } = await client.readView(PostView, client.ref<Post>('Post', 'p', PostView));
  const outer = createConnectionReader(client, metadata(data.comments), getNodeView(comments));
  const read = () => (outer.getSnapshot()!.rows as typeof data.comments.items)[0].node;
  const nested = metadata(data.comments.items[0].node!.replies);
  const reader = createConnectionReader(client, nested, getNodeView(replies));
  expect(read()!.replies.items.map(({ node }) => node.text)).toEqual(['1']);
  const first = reader.getSnapshot()!.rows![0];
  await reader.load(getNodeView(replies), 'forward');
  expect(reader.getSnapshot()!.rows![0]).toBe(first);
  expect(reader.getSnapshot()?.ids).toEqual(['Reply:1', 'Reply:2']);
  expect(read()!.replies.items.map(({ node }) => node.text)).toEqual(['1', '2']);
  expect(metadata(read()!.replies).windowKey).toBe(nested.windowKey);
  const text = new FieldFailure([{ message: 'offline', path: ['text'] }]);
  client.write('Reply', { id: '2', text }, new Set(['text']));
  expect(read()).toBeNull();
});

test('a polymorphic list observes the concrete row’s computed dependencies', async () => {
  type Comment = { __typename: 'Comment'; author: { id: string; name: string }; id: string };
  type Post = { __typename: 'Post'; comments: Array<Comment & { authorName: string }>; id: string };
  const comments = { items: { node: { authorName: true, id: true } } } as const;
  const selection = view<Post>()({ comments });
  const client = createClient({
    roots: {},
    types: [
      { fields: { comments: { listOf: 'Node' } }, type: 'Post' },
      { possibleTypes: ['Comment'], type: 'Node' },
      { fields: { author: { type: 'User' } }, type: 'Comment' },
      { type: 'User' },
    ],
  }).registerClientSchema(
    clientSchema({
      typeExtensions: {
        Comment: {
          defaults: () => ({}),
          view: dataView<Comment>('Comment')({
            authorName: memo({
              resolve: (_item: Comment, { author }) => author.name,
              select: { author: { name: true } },
            }),
          }),
        },
      },
    }),
  );
  client.write(
    'Comment',
    { author: { id: 'u', name: 'Previous' }, id: 'c' },
    new Set(['id', 'author.name']),
  );
  client.write(
    'Post',
    { comments: [{ __typename: 'Comment', id: 'c' }], id: 'p' },
    new Set(['id', 'comments.__typename', 'comments.id', 'comments.authorName']),
  );
  const { data } = await client.readView(selection, client.ref<Post>('Post', 'p', selection));
  const reader = createConnectionReader(client, metadata(data.comments), getNodeView(comments));
  const read = () => (reader.getSnapshot()!.rows as typeof data.comments.items)[0].node.authorName;
  expect(read()).toBe('Previous');
  client.write('User', { id: 'u', name: 'Updated' }, new Set(['name']));
  expect(read()).toBe('Updated');
});

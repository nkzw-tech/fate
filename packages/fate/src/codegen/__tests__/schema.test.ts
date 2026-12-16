import { expect, expectTypeOf, test } from 'vite-plus/test';
import { dataView, reference, list, resolver, type DataViewResult } from '../../server/dataView.ts';
import { createSchema, isDataView } from '../schema.ts';

type User = { id: string; name: string };
type Comment = { author: User; id: string; replies: Array<Comment> };
type Post = { author: User; comments: Array<Comment>; id: string };
type Event = { id: string; title: string };
type Category = { id: string; name: string };

test('derives types and roots from data views', () => {
  const userView = dataView<User>('User')({
    id: true,
    name: true,
  });

  const commentView = dataView<Comment>('Comment')({
    author: userView,
    id: true,
    replies: list(
      dataView<Comment>('Comment')({
        author: userView,
        id: true,
        replies: list(dataView<Comment>('Comment')({ id: true })),
      }),
    ),
  });

  const postView = dataView<Post>('Post')({
    author: userView,
    comments: list(commentView),
    id: true,
  });

  const eventView = dataView<Event>('Event')({
    id: true,
    title: true,
  });

  const categoryView = dataView<Category>('Category')({
    id: true,
    name: true,
    posts: list(postView),
  });

  const { roots, types } = createSchema(
    [commentView, postView, userView, eventView, categoryView],
    {
      categories: list(categoryView),
      commentSearch: { procedure: 'search', view: list(commentView) },
      events: list(eventView),
      posts: list(postView),
      viewer: userView,
    },
  );

  expect(roots).toEqual({
    categories: { kind: 'list', procedure: 'list', router: 'category', type: 'Category' },
    commentSearch: { kind: 'list', procedure: 'search', router: 'comment', type: 'Comment' },
    events: { kind: 'list', procedure: 'list', router: 'event', type: 'Event' },
    posts: { kind: 'list', procedure: 'list', router: 'post', type: 'Post' },
    viewer: { kind: 'query', procedure: 'viewer', router: 'user', type: 'User' },
  });

  expect(types).toEqual([
    { type: 'User' },
    {
      fields: {
        author: { type: 'User' },
        replies: { listOf: 'Comment' },
      },
      type: 'Comment',
    },
    {
      fields: {
        author: { type: 'User' },
        comments: { listOf: 'Comment' },
      },
      type: 'Post',
    },
    { type: 'Event' },
    { fields: { posts: { listOf: 'Post' } }, type: 'Category' },
  ]);
});

test('allows defining custom list procedure names', () => {
  const userView = dataView<User>('User')({
    id: true,
    name: true,
  });

  const commentView = dataView<Comment>('Comment')({
    author: userView,
    id: true,
    replies: list(dataView<Comment>('Comment')({ id: true })),
  });

  const { roots } = createSchema([commentView, userView], {
    commentSearch: { procedure: 'search', view: list(commentView) },
    user: userView,
  });

  expect(roots.commentSearch).toEqual({
    kind: 'list',
    procedure: 'search',
    router: 'comment',
    type: 'Comment',
  });
});

test('derives root type from lists when byId is missing', () => {
  const userProfileView = dataView<User>('UserProfile')({
    id: true,
    name: true,
  });

  const commentView = dataView<Comment>('Comment')({
    author: userProfileView,
    id: true,
  });

  const { roots, types } = createSchema([commentView, userProfileView], {
    userProfile: list(userProfileView),
  });

  expect(types).toEqual([
    { type: 'UserProfile' },
    { fields: { author: { type: 'UserProfile' } }, type: 'Comment' },
  ]);

  expect(roots).toEqual({
    userProfile: { kind: 'list', procedure: 'list', router: 'userProfile', type: 'UserProfile' },
  });
});

test('merges relations from repeated data views with the same type name', () => {
  const userView = dataView<User>('User')({
    id: true,
    name: true,
  });

  const commentView = dataView<Comment>('Comment')({
    author: userView,
    id: true,
  });

  const postSummaryView = dataView<Post>('Post')({
    author: userView,
    id: true,
  });

  const postView = dataView<Post>('Post')({
    author: userView,
    comments: list(commentView),
    id: true,
  });

  const { types } = createSchema([postSummaryView, commentView, userView, postView], {
    posts: list(postView),
  });

  expect(types).toEqual([
    { type: 'User' },
    {
      fields: {
        author: { type: 'User' },
        comments: { listOf: 'Comment' },
      },
      type: 'Post',
    },
    {
      fields: {
        author: { type: 'User' },
      },
      type: 'Comment',
    },
  ]);
});

test('identifies data views among mixed runtime exports', () => {
  const userView = dataView<User>('User')({
    id: true,
    name: true,
  });

  const moduleExports = {
    Root: { viewer: userView },
    userDataView: userView,
    userSource: { id: 'id', view: userView },
  };

  const { roots, types } = createSchema(
    Object.values(moduleExports).flatMap((value) => (isDataView(value) ? [value] : [])),
    {
      viewer: userView,
    },
  );

  expect(roots).toEqual({
    viewer: { kind: 'query', procedure: 'viewer', router: 'user', type: 'User' },
  });
  expect(types).toEqual([{ type: 'User' }]);
});

test('rejects conflicting mixed list definitions with the same type name', () => {
  const post = dataView<{ id: string }>('Post')({ id: true });
  const user = dataView<{ id: string }>('User')({ id: true });
  const options = { query: async () => [], typeName: 'SearchResult' };
  const posts = list({ Post: post }, options);
  const users = list({ User: user }, options);
  const concrete = dataView<{ id: string }>('SearchResult')({ id: true });

  expect(() => createSchema([], { posts, users })).toThrow(/conflicting.*SearchResult/i);
  expect(() => createSchema([], { concrete, posts })).toThrow(/conflicting.*SearchResult/i);
  expect(() => createSchema([], { first: posts, second: concrete })).toThrow(
    /conflicting.*SearchResult/i,
  );
  expect(
    createSchema([], {
      first: list({ Post: post, User: user }, options),
      second: list(
        Object.fromEntries([
          ['User', user],
          ['Post', post],
        ]),
        options,
      ),
    }).types,
  ).toContainEqual({ possibleTypes: ['Post', 'User'], type: 'SearchResult' });
});

test('infers owner lists even when the backing record has no relation column', () => {
  const event = dataView<Event>('Event')({ id: true, title: true });
  const user = dataView<User>('User')({ id: true, name: true });
  const feed = list(
    { Event: event, User: user },
    {
      queryByOwner: async () => new Map(),
      typeName: 'FeedItem',
    },
  );
  const viewer = dataView<User>('User')({ feed, id: true });
  type Member = DataViewResult<typeof viewer>['feed'][number];
  expectTypeOf<Member>().toEqualTypeOf<
    | { __typename: 'Event'; id: string; title: string }
    | { __typename: 'User'; id: string; name: string }
  >();
  const { types } = createSchema([], { viewer });
  expect(types).toContainEqual({ possibleTypes: ['Event', 'User'], type: 'FeedItem' });
  expect(types).toContainEqual({
    fields: { feed: { listOf: 'FeedItem', possibleTypes: ['Event', 'User'] } },
    type: 'User',
  });
  expect(() =>
    createSchema([], {
      feed: list({ Event: event }, { query: async () => [], typeName: 'FeedItem' }),
      viewer,
    }),
  ).toThrow(/conflicting.*FeedItem/i);
});

test('merges a nested member view with its owner and rejects a conflicting list name', () => {
  const team = dataView<{ id: string }>('Team')({ id: true });
  const member = dataView<User>('User')({ id: true, team });
  const options = { queryByOwner: async () => new Map(), typeName: 'Member' };
  const viewer = dataView<User>('User')({ feed: list({ User: member }, options), id: true });
  const schema = createSchema([], { viewer });
  expect(schema.types).toContainEqual({
    fields: { feed: { listOf: 'Member', possibleTypes: ['User'] }, team: { type: 'Team' } },
    type: 'User',
  });
  const plain = dataView<User>('User')({ feed: list(team), id: true });
  expect(() => createSchema([], { plain, viewer })).toThrow(/conflicting.*User.feed/i);
  expect(() => createSchema([viewer], { plain })).toThrow(/conflicting.*User.feed/i);
  const recursive = dataView<User>('User')({ feed: list({ User: plain }, options), id: true });
  expect(() => createSchema([], { recursive })).toThrow(/conflicting.*User.feed/i);
  const conflict = dataView<User>('User')({
    feed: list({ Team: team }, { ...options, typeName: 'User' }),
    id: true,
  });
  expect(() => createSchema([], { viewer: conflict })).toThrow(/conflicting.*User/i);
});

test('reference fields infer the nullable target independently of the stored key', () => {
  const user = dataView<User>('User')({ id: true, name: true });
  const post = dataView<{ author: { id: string }; editorId: number | null; id: string }>('Post')({
    author: reference(user),
    editor: reference(user, { from: 'editorId' }),
    id: true,
  });
  expectTypeOf<DataViewResult<typeof post>>().toEqualTypeOf<{
    author: User | null;
    editor: User | null;
    id: string;
  }>();
  expectTypeOf(reference(user, { from: 'typo' })).not.toExtend<(typeof post.fields)[string]>();
  const schema = createSchema([], { posts: list(post) });
  expect(schema.types).toContainEqual({
    fields: { author: { type: 'User' }, editor: { type: 'User' } },
    type: 'Post',
  });
  expect(schema.types).toContainEqual({ type: 'User' });
  expect(() => reference(list(user))).toThrow(/single/);
  expect(() => reference(dataView<User>('User')({ name: true }))).toThrow(/id/);
});

test.fails('carries never-persist markers on data view types and fields to the client', () => {
  type Account = { id: string; name: string; ssn: string };
  type Secret = { id: string; value: string };
  // Data from another app that an app may only hold in memory.
  // @ts-expect-error Remove this directive once fixed.
  const secret = dataView<Secret>('Secret', { persist: false })({ id: true, value: true });
  const account = dataView<Account>('Account')({
    id: true,
    name: true,
    // @ts-expect-error Remove this directive once fixed.
    ssn: { persist: false },
    summary: resolver<Account, string>({
      // @ts-expect-error Remove this directive once fixed.
      persist: false,
      resolve: ({ name }) => name,
    }),
  });
  expect(createSchema([secret, account], {}).types).toEqual([
    { persist: false, type: 'Secret' },
    { persist: { exclude: ['ssn', 'summary'] }, type: 'Account' },
  ]);
});

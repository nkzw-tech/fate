import { expect, test } from 'vite-plus/test';
import { alias } from '../alias.ts';
import { defer } from '../defer.ts';
import { getListWindowKey } from '../list.ts';
import {
  createRequestDescriptor,
  getRootListWindowKey,
  getViewSignature,
} from '../request-descriptor.ts';
import { getDeferredSelectionPlan, getSelectionPlan } from '../selection.ts';
import { ViewsTag } from '../types.ts';
import { view } from '../view.ts';

type User = { __typename: 'User'; email: string; id: string; name: string };

type Post = {
  __typename: 'Post';
  author: User;
  content: string;
  id: string;
  title: string;
};

test('shared plan contents are readonly while each args map is mutable', () => {
  const PostView = view<Post>()({ title: { args: { locale: 'en' } } });
  const plan = getSelectionPlan(PostView, null);
  const checkTypes = () => {
    // @ts-expect-error Cached paths must not be mutated.
    plan.paths.delete('title');
    // @ts-expect-error Cached live policies must not be replaced.
    plan.live.set('', { append: 'visible', prepend: 'edge' });
    // @ts-expect-error Cached live policies must not be mutated.
    plan.live.get('')!.append = 'visible';
    // @ts-expect-error Argument values are shared between the per-call maps.
    plan.args.get('title')!.value.locale = 'ja';
  };
  expect(checkTypes).toBeTypeOf('function');

  plan.args.set('title', { hash: 'object:{"locale":string:"ja"}', value: { locale: 'ja' } });
  expect(getSelectionPlan(PostView, null).args.get('title')!.value.locale).toBe('en');
});

test('reports alias conflicts by their response path through composed views', () => {
  const Name = view<User>()({ label: alias('name', true) });
  const Email = view<User>()({ label: alias('email', true) });
  const Article = view<Post>()({ writer: alias('author', { ...Name, ...Email }) });
  expect(() => getSelectionPlan(Article, null)).toThrow(
    "Conflicting alias selections for 'writer.label'.",
  );
});

test('preserves persisted keys when a selection is shared by different roots', () => {
  const UserView = view<User>()({ id: true, name: true });
  const signature = getViewSignature(UserView);
  const paths = ['id', 'name'];
  const {
    items: [list],
  } = createRequestDescriptor({ users: { list: UserView } }, () => 'User');
  expect(list.kind === 'list' && getRootListWindowKey(list)).toBe(
    getListWindowKey(undefined, JSON.stringify(['users', signature, paths])),
  );
  const id = 'a",b';
  const { items, key } = createRequestDescriptor(
    { profile: { value: UserView }, viewer: { id, view: UserView } },
    () => 'User',
  );
  expect(key).toBe(
    JSON.stringify([
      ['value', 'profile', 'profile', null, null, null, paths],
      ['node', 'viewer', 'User', signature, [id], null, paths],
    ]),
  );
  expect(items[0]).toMatchObject({ queryKey: 'profile#id,name' });
});

test('collects scalar and nested selections', () => {
  const PostView = view<Post>()({
    author: {
      email: true,
      id: true,
      name: true,
    },
    content: true,
    id: true,
    title: true,
  });

  const selection = getSelectionPlan(PostView, null);

  expect(selection.paths).toMatchInlineSnapshot(`
    Set {
      "author.email",
      "author.id",
      "author.name",
      "content",
      "id",
      "title",
    }
  `);
});

test('collects fields from nested views', () => {
  const AuthorView = view<User>()({
    email: true,
    id: true,
  });

  const PostView = view<Post>()({
    author: AuthorView,
    id: true,
  });

  expect(getSelectionPlan(PostView, null).paths).toMatchInlineSnapshot(`
    Set {
      "author.email",
      "author.id",
      "id",
    }
  `);
});

test('filters nested view selections based on ref tags', () => {
  const AuthorView = view<User>()({
    email: true,
    id: true,
  });

  const PostView = view<Post>()({
    author: AuthorView,
    content: true,
  });

  const [postViewTag] = Object.keys(PostView);
  const [authorViewTag] = Object.keys(AuthorView);

  const refWithoutAuthor = {
    __typename: 'Post',
    id: 'post-1',
    [ViewsTag]: new Set([postViewTag]),
  } as const;

  const refWithAuthor = {
    __typename: 'Post',
    id: 'post-1',
    [ViewsTag]: new Set([postViewTag, authorViewTag]),
  } as const;

  expect(getSelectionPlan(PostView, refWithoutAuthor).paths).toMatchInlineSnapshot(`
    Set {
      "content",
    }
  `);
  expect(getSelectionPlan(PostView, refWithAuthor).paths).toMatchInlineSnapshot(`
    Set {
      "author.email",
      "author.id",
      "content",
    }
  `);

  const TitleView = view<Post>()({ title: true });
  const livePlan = getSelectionPlan({ ...PostView, ...TitleView }, refWithoutAuthor, {
    includeNestedViews: true,
  });
  expect([...livePlan.paths].sort()).toEqual(['author.email', 'author.id', 'content']);
});

test('selection plan resolves arguments and hashes connection args', () => {
  type Comment = { __typename: 'Comment'; id: string };
  type Post = {
    __typename: 'Post';
    comments: Array<Comment>;
    content: string;
    id: string;
  };

  const CommentView = view<Comment>()({
    id: true,
  });

  const PostView = view<Post>()({
    comments: {
      args: { after: 'cursor-1', first: 5 },
      items: { node: CommentView },
      live: { append: 'visible' },
    },
    content: { args: { format: 'md' } },
  });

  const plan = getSelectionPlan(PostView, null);

  expect(plan.paths).toContain('content');
  expect(plan.paths).toContain('comments.id');
  expect(plan.args.get('content')).toEqual({
    hash: 'object:{"format":string:"md"}',
    ignoreKeys: undefined,
    value: { format: 'md' },
  });
  expect(plan.args.get('comments')).toEqual({
    hash: 'object:{"after":string:"cursor-1"}',
    ignoreKeys: new Set(['first', 'last']),
    value: { after: 'cursor-1', first: 5 },
  });
  expect(plan.live.get('comments')).toEqual({
    append: 'visible',
    prepend: 'edge',
  });
});

type Example = {
  __typename: 'Example';
  args: { value: string };
  id: string;
  pagination: string;
};

test('treats fields named args and pagination as regular selections', () => {
  const ExampleView = view<Example>()({
    args: { value: true },
    id: true,
    pagination: true,
  });

  const selection = getSelectionPlan(ExampleView, null);

  expect(selection.paths).toContain('args.value');
  expect(selection.paths).toContain('pagination');
});

test('omits connection cursor selections from paths', () => {
  type Comment = { __typename: 'Comment'; id: string };
  type Post = {
    __typename: 'Post';
    comments: Array<Comment>;
  };

  const CommentView = view<Comment>()({
    id: true,
  });

  const PostView = view<Post>()({
    comments: {
      items: { cursor: true, node: CommentView },
    },
  });

  const selection = getSelectionPlan(PostView, null);

  expect(selection.paths).not.toContain('comments.cursor');
  expect(selection.paths).toContain('comments.id');
});

test('omits deferred fields from the eager selection plan', () => {
  type Comment = { __typename: 'Comment'; content: string; id: string };
  type Post = {
    __typename: 'Post';
    comments: Array<Comment>;
    id: string;
    title: string;
  };

  const CommentView = view<Comment>()({
    content: true,
    id: true,
  });

  const comments = {
    args: { first: 3 },
    items: { node: CommentView },
  } as const;

  const PostView = view<Post>()({
    comments: defer(comments),
    id: true,
    title: true,
  });

  const eager = getSelectionPlan(PostView, null);
  expect(eager.paths).toEqual(new Set(['id', 'title']));

  const deferred = getDeferredSelectionPlan('comments', comments);
  expect(deferred.paths).toEqual(new Set(['comments.content', 'comments.id']));
  expect(deferred.args.get('comments')).toEqual({
    hash: 'object:{}',
    ignoreKeys: new Set(['first', 'last']),
    value: { first: 3 },
  });
});

test('collects selections for root connections', () => {
  type Project = { __typename: 'Project'; id: string; name: string };

  const ProjectView = view<Project>()({
    id: true,
    name: true,
  });

  const ProjectConnection = {
    args: { first: 1 },
    items: { node: ProjectView },
    pagination: { hasNext: true },
  } as const;

  const selection = getSelectionPlan(ProjectConnection, null);

  expect(selection.args.get('')).toEqual({
    hash: 'object:{}',
    ignoreKeys: new Set(['first', 'last']),
    value: { first: 1 },
  });
  expect(selection.paths).toEqual(new Set(['id', 'name']));
});

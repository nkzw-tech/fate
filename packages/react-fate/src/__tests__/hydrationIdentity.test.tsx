/**
 * @vitest-environment happy-dom
 */

import { clientRoot, clientValueRoot, createClient, view, type ViewRef } from '@nkzw/fate';
import { createPersistence } from '@nkzw/fate/persistence';
import { act, createContext, memo, type ReactNode, Suspense, use } from 'react';
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test';
import { FateClient, useListView, useRequest, useView, useViews } from '../index.tsx';
import renderHydrated from './renderHydrated.tsx';
import { slowStorage } from './slowStorage.ts';

// Only the browser waits for the nested boundary and tracks the inputs it receives.
const Hydration = createContext<{ identities: Set<object>; ready: Promise<void> } | null>(null);

function useGate() {
  const hydration = use(Hydration);
  if (hydration) {
    use(hydration.ready);
  }
}

type Disk = 'empty' | 'records' | 'lists' | 'both';

async function hydrateBoundaries(
  server: ReturnType<typeof createClient>,
  browser: ReturnType<typeof createClient>,
  app: ReactNode,
  {
    disk = 'empty',
    refresh = false,
    selector = 'span',
  }: {
    disk?: Disk;
    refresh?: boolean;
    selector?: string;
  } = {},
) {
  const snapshot = server.dehydrate();
  if (disk !== 'empty') {
    const saved = server.store.dehydrate();
    browser.restorePersistenceData({
      rootLists: [],
      rootRequests: [],
      store: {
        coverage: disk === 'lists' ? [] : saved.coverage,
        lists: disk === 'records' ? [] : saved.lists,
        records: disk === 'lists' ? [] : saved.records,
      },
    });
  }
  browser.hydrate(snapshot);
  const ready = Promise.withResolvers<void>();
  const identities = new Set<object>();
  const { container, expectServerNodes, serverText } = await renderHydrated(
    <FateClient client={server} hydrationState={refresh ? snapshot : undefined}>
      {app}
    </FateClient>,
    <FateClient client={browser} hydrationState={snapshot}>
      <Hydration value={{ identities, ready: ready.promise }}>{app}</Hydration>
    </FateClient>,
    selector,
  );
  expectServerNodes();
  return {
    container,
    async finish() {
      expectServerNodes();
      await act(async () => ready.resolve());
      expectServerNodes();
      expect(identities.size).toBe(1);
    },
    serverText,
  };
}

const diskCases = (states: Array<Disk>) =>
  [true, false].flatMap((memoized) => states.map((disk) => ({ disk, memoized })));

describe('relationships and lists', () => {
  type User = { __typename: 'User'; id: string; name: string };
  type Comment = { __typename: 'Comment'; id: string; text: string };
  type Post = {
    __typename: 'Post';
    author: User;
    comments: Array<Comment>;
    id: string;
    title: string;
  };

  const UserView = view<User>()({ id: true, name: true });
  const CommentView = view<Comment>()({ id: true, text: true });
  const commentsView = { items: { node: CommentView } };
  const PostView = view<Post>()({
    author: UserView,
    comments: commentsView,
    id: true,
    title: true,
  });
  const request = { post: { id: 'post', view: PostView } };
  const roots = { post: clientRoot('Post') };
  const types = [
    {
      fields: { author: { type: 'User' }, comments: { listOf: 'Comment' }, title: 'scalar' },
      type: 'Post',
    },
    { fields: { name: 'scalar' }, type: 'User' },
    { fields: { text: 'scalar' }, type: 'Comment' },
  ] as const;

  function Leaf({
    comments,
    user,
  }: {
    comments: ReadonlyArray<ViewRef<'Comment'>>;
    user: ViewRef<'User'>;
  }) {
    useGate();
    const { name } = useView(UserView, user);
    const texts = useViews(CommentView, comments).map(({ text }) => text);
    return (
      <span>
        {name}: {texts.join(', ')}
      </span>
    );
  }

  function Child({ post }: { post: ViewRef<'Post'> }) {
    const { author, comments, title } = useView(PostView, post);
    const [items] = useListView(commentsView, comments);
    return (
      <article>
        <h1>{title}</h1>
        <Suspense fallback={null}>
          <Leaf comments={items.map(({ node }) => node)} user={author} />
        </Suspense>
      </article>
    );
  }

  const Memoized = memo(Child);

  function Parent({
    memoized,
    mode,
  }: {
    memoized: boolean;
    mode: 'cache-first' | 'network-only' | 'stale-while-revalidate';
  }) {
    const Panel = memoized ? Memoized : Child;
    const result = useRequest(request, { mode });
    use(Hydration)?.identities.add(result);
    return <Panel post={result.post} />;
  }

  test('inline rows hydrate from the server snapshot before reading newer fields', async () => {
    const comments = { items: { node: { id: true, text: true } } } as const;
    const Inline = view<Post>()({ comments });
    const query = { post: { id: 'post', view: Inline } };
    const server = createClient({ roots, types });
    server.write(
      'Post',
      { comments: [{ id: 'comment', text: 'Server' }], id: 'post' },
      new Set(['comments.id', 'comments.text', 'id']),
    );
    await server.request(query);
    const snapshot = server.dehydrate();
    const fetchById = vi.fn(async () => []);
    const browser = createClient({ roots, transport: { fetchById }, types });
    browser.hydrate(snapshot);
    browser.write('Comment', { id: 'comment', text: 'Current' }, new Set(['text']));

    function List() {
      const { post } = useRequest(query);
      const data = useView(Inline, post);
      const [items] = useListView(comments, data.comments);
      return <p>{items[0].node.text}</p>;
    }

    const { container, expectServerNodes, serverText } = await renderHydrated(
      <FateClient client={server}>
        <List />
      </FateClient>,
      <FateClient client={browser} hydrationState={snapshot}>
        <List />
      </FateClient>,
    );
    expect(serverText).toEqual(['Server']);
    expectServerNodes();
    expect(container.textContent).toBe('Current');
    expect(fetchById).not.toHaveBeenCalled();
  });

  test.each([
    ...diskCases(['empty', 'records', 'lists', 'both']).map((item) => ({
      ...item,
      mode: 'cache-first' as const,
    })),
    { disk: 'empty', memoized: false, mode: 'network-only' },
    { disk: 'empty', memoized: false, mode: 'stale-while-revalidate' },
  ] as const)(
    'preserves nested HTML with $mode (memoized $memoized, disk $disk)',
    async ({ disk, memoized, mode }) => {
      const server = createClient({ roots, types });
      const data: Post = {
        __typename: 'Post',
        author: { __typename: 'User', id: 'user', name: 'Ada' },
        comments: [{ __typename: 'Comment', id: 'comment', text: 'Hello' }],
        id: 'post',
        title: 'Title',
      };
      server.write(
        'Post',
        data,
        new Set(['author.id', 'author.name', 'comments.id', 'comments.text', 'id', 'title']),
      );
      await server.request(request);
      const refresh = Promise.withResolvers<Array<Post>>();
      const fetchById = vi.fn(() => refresh.promise);
      const browser = createClient({ roots, transport: { fetchById }, types });

      const { container, finish, serverText } = await hydrateBoundaries(
        server,
        browser,
        <Parent memoized={memoized} mode={mode} />,
        { disk, refresh: mode !== 'cache-first' },
      );
      expect(serverText).toEqual(['Ada: Hello']);
      expect(fetchById).toHaveBeenCalledTimes(mode === 'cache-first' ? 0 : 1);
      await act(async () => refresh.resolve([data]));
      await finish();
      await act(async () => {
        browser.write(
          'Post',
          { __typename: 'Post', id: 'post', title: 'Edited' },
          new Set(['title']),
        );
        browser.write(
          'Comment',
          { __typename: 'Comment', id: 'comment', text: 'Bye' },
          new Set(['text']),
        );
      });
      expect(container.querySelector('h1')?.textContent).toBe('Edited');
      expect(container.querySelector('span')?.textContent).toBe('Ada: Bye');
    },
  );
});

describe('view data and embedded objects', () => {
  type Manager = { name: string; title: string };
  type Team = { __typename: 'Team'; id: string; name: string };
  type Profile = {
    __typename: 'Profile';
    id: string;
    manager: Manager;
    name: string;
    team: Team;
  };

  const TeamView = view<Team>()({ id: true, name: true });
  const NameView = view<Profile>()({ name: true });
  // Spreading a view on the same entity gives every read its own set of view names.
  const ProfileView = view<Profile>()({
    ...NameView,
    id: true,
    manager: true,
    name: true,
    team: TeamView,
  });
  const request = { profile: { id: 'profile', view: ProfileView } };
  const roots = { profile: clientRoot('Profile') };
  const types = [
    {
      fields: { manager: 'scalar', name: 'scalar', team: { type: 'Team' } },
      type: 'Profile',
    },
    { fields: { name: 'scalar' }, type: 'Team' },
  ] as const;

  type ProfileData = { manager: Manager; name: string; team: ViewRef<'Team'> };

  function Summary({ profile }: { profile: ProfileData }) {
    useGate();
    return <h1>{profile.name}</h1>;
  }

  function TeamName({ team }: { team: ViewRef<'Team'> }) {
    useGate();
    return <h2>{useView(TeamView, team).name}</h2>;
  }

  function ManagerName({ manager }: { manager: Manager }) {
    useGate();
    return (
      <h3>
        {manager.name} ({manager.title})
      </h3>
    );
  }

  function ProfilePage({ profile }: { profile: ViewRef<'Profile'> }) {
    const data = useView(ProfileView, profile);
    use(Hydration)?.identities.add(data);
    return (
      <main>
        <Suspense fallback={null}>
          <Summary profile={data} />
        </Suspense>
        <Suspense fallback={null}>
          <TeamName team={data.team} />
        </Suspense>
        <Suspense fallback={null}>
          <ManagerName manager={data.manager} />
        </Suspense>
      </main>
    );
  }

  const Memoized = memo(ProfilePage);

  function Parent({ memoized }: { memoized: boolean }) {
    const Panel = memoized ? Memoized : ProfilePage;
    const { profile } = useRequest(request);
    return <Panel profile={profile} />;
  }

  test.each(diskCases(['empty', 'records']))(
    'preserves sibling boundaries (memoized $memoized, disk $disk)',
    async ({ disk, memoized }) => {
      const server = createClient({ roots, types });
      server.write(
        'Profile',
        {
          __typename: 'Profile',
          id: 'profile',
          manager: { name: 'Grace', title: 'Director' },
          name: 'Ada',
          team: { __typename: 'Team', id: 'team', name: 'Engines' },
        },
        new Set(['id', 'manager', 'name', 'team.id', 'team.name']),
      );
      await server.request(request);

      const fetchById = vi.fn();
      const browser = createClient({ roots, transport: { fetchById }, types });
      const { finish, serverText } = await hydrateBoundaries(
        server,
        browser,
        <Parent memoized={memoized} />,
        { disk, selector: 'h1, h2, h3' },
      );
      expect(serverText).toEqual(['Ada', 'Engines', 'Grace (Director)']);
      await finish();
      expect(fetchById).not.toHaveBeenCalled();
    },
  );
});

describe('request roots', () => {
  type Post = { __typename: 'Post'; createdAt: Date; id: string; title: string };
  type Settings = { tags: Array<string>; theme: string };

  const PostView = view<Post>()({ createdAt: true, id: true, title: true });
  const PostConnectionView = {
    items: { cursor: true, node: PostView },
    pagination: { hasNext: true, nextCursor: true },
  } as const;
  const roots = {
    feed: clientRoot('Post'),
    posts: clientRoot('Post'),
    settings: clientValueRoot<Settings>(),
  };
  const types = [{ fields: { createdAt: 'scalar', title: 'scalar' }, type: 'Post' }] as const;
  const request = {
    feed: { args: { first: 1 }, list: PostConnectionView },
    posts: { ids: ['post'], view: PostView },
    settings: { value: true },
  } as const;

  const post = { __typename: 'Post', createdAt: new Date(0), id: 'post', title: 'Title' };

  function PostTitle({ post }: { post: ViewRef<'Post'> }) {
    useGate();
    const { createdAt, title } = useView(PostView, post);
    return (
      <span>
        {title} {createdAt.toISOString()}
      </span>
    );
  }

  function SettingsTheme({ settings }: { settings: Settings }) {
    useGate();
    return (
      <span>
        {settings.theme} {settings.tags.join(',')}
      </span>
    );
  }

  type Result = Readonly<{
    feed: { items: ReadonlyArray<{ node: ViewRef<'Post'> }> };
    posts: ReadonlyArray<ViewRef<'Post'>>;
    settings: Settings;
  }>;

  function Page({ result }: { result: Result }) {
    return (
      <main>
        <Suspense fallback={null}>
          <PostTitle post={result.posts[0]} />
        </Suspense>
        <Suspense fallback={null}>
          <PostTitle post={result.feed.items[0].node} />
        </Suspense>
        <Suspense fallback={null}>
          <SettingsTheme settings={result.settings} />
        </Suspense>
      </main>
    );
  }

  const Memoized = memo(Page);

  function Parent({ memoized }: { memoized: boolean }) {
    const Panel = memoized ? Memoized : Page;
    const result: Result = useRequest(request);
    use(Hydration)?.identities.add(result);
    return <Panel result={result} />;
  }

  const setup = async (memoized = false) => {
    const server = createClient({
      roots,
      transport: {
        fetchById: vi.fn(async () => [post]),
        fetchList: vi.fn(async () => ({
          items: [{ cursor: 'cursor', node: post }],
          pagination: { hasNext: false, hasPrevious: false },
        })),
        fetchQuery: vi.fn(async () => ({ tags: ['a', 'b'], theme: 'dark' })),
      },
      types,
    });
    await server.request(request);
    const fetch = vi.fn();
    const browser = createClient({
      roots,
      transport: { fetchById: fetch, fetchList: fetch, fetchQuery: fetch },
      types,
    });

    const { container, finish, serverText } = await hydrateBoundaries(
      server,
      browser,
      <Parent memoized={memoized} />,
    );
    expect(serverText).toEqual([
      'Title 1970-01-01T00:00:00.000Z',
      'Title 1970-01-01T00:00:00.000Z',
      'dark a,b',
    ]);
    await finish();
    expect(fetch).not.toHaveBeenCalled();
    return { browser, container };
  };

  test.each([true, false])(
    'keeps nodes, list and value roots stable (memoized %s)',
    async (memoized) => {
      await setup(memoized);
    },
  );

  test('shows a changed date written right after hydration', async () => {
    const { browser, container } = await setup();
    await act(async () => {
      browser.write(
        'Post',
        { __typename: 'Post', createdAt: new Date(1000), id: 'post' },
        new Set(['createdAt']),
      );
    });
    expect(container.querySelector('span')?.textContent).toBe('Title 1970-01-01T00:00:01.000Z');
  });
});

describe('live reads that change before nested boundaries hydrate', () => {
  type Project = { __typename: 'Project'; id: string; name: string; owner: string };
  type Profile = { __typename: 'Profile'; id: string; name: string; owner: string };
  type Viewer = {
    __typename: 'Viewer';
    id: string;
    name: string;
    profile: Profile;
    projects: Array<Project>;
  };

  const HomeView = view<Viewer>()({
    id: true,
    name: true,
    profile: view<Profile>()({ id: true, name: true }),
    projects: { items: { node: view<Project>()({ id: true, name: true }) } },
  });
  const request = { viewer: { view: HomeView } };
  const roots = { viewer: clientRoot<Viewer, 'Viewer'>('Viewer') };
  const types = [
    {
      fields: { name: 'scalar', profile: { type: 'Profile' }, projects: { listOf: 'Project' } },
      type: 'Viewer',
    },
    { fields: { name: 'scalar', owner: 'scalar' }, type: 'Profile' },
    { fields: { name: 'scalar', owner: 'scalar' }, type: 'Project' },
  ] as const;

  function Name({ name }: Pick<Viewer, 'name'>) {
    useGate();
    return <span>{name}</span>;
  }

  function Board({ viewer }: { viewer: ViewRef<'Viewer'> }) {
    const data = useView(HomeView, viewer);
    use(Hydration)?.identities.add(data);
    return (
      <Suspense fallback={null}>
        <Name name={data.name} />
      </Suspense>
    );
  }

  function Page() {
    const { viewer } = useRequest<typeof request, typeof roots>(request);
    return <Board viewer={viewer} />;
  }

  const createServer = async () => {
    const server = createClient({
      roots,
      transport: {
        fetchById: vi.fn(),
        fetchQuery: vi.fn(async () => ({
          __typename: 'Viewer',
          id: 'viewer',
          name: 'Ada',
          profile: { __typename: 'Profile', id: 'profile', name: 'Profile' },
          projects: [{ __typename: 'Project', id: 'project', name: 'Project' }],
        })),
      },
      types,
    });
    await server.request(request);
    return server;
  };

  test.each([
    {
      data: {
        __typename: 'Viewer',
        id: 'viewer',
        profile: { __typename: 'Profile', id: 'profile', owner: 'Grace' },
      },
      target: 'a nested ref',
      view: view<Viewer>()({ id: true, profile: view<Profile>()({ id: true, owner: true }) }),
    },
    {
      data: {
        __typename: 'Viewer',
        id: 'viewer',
        projects: [{ __typename: 'Project', id: 'project', owner: 'Grace' }],
      },
      target: 'list items',
      view: view<Viewer>()({
        id: true,
        projects: { items: { node: view<Project>()({ id: true, owner: true }) } },
      }),
    },
  ] as const)(
    'keeps nested HTML when another view writes unselected fields of $target',
    async ({ data, view }) => {
      const server = await createServer();
      const fetchQuery = vi.fn(async () => data);
      const browser = createClient({ roots, transport: { fetchById: vi.fn(), fetchQuery }, types });

      const { finish, serverText } = await hydrateBoundaries(server, browser, <Page />);
      expect(serverText).toEqual(['Ada']);
      await act(async () => {
        await browser.request({ viewer: { view } });
      });
      expect(fetchQuery).toHaveBeenCalledOnce();
      await finish();
    },
  );

  const hydrateWhileRestoring = async () => {
    const server = await createServer();
    const disk = slowStorage();
    disk.hold();
    const browser = createClient({
      persistence: createPersistence({ key: 'viewer', storage: disk.storage }),
      roots,
      transport: { fetchById: vi.fn(), fetchQuery: vi.fn() },
      types,
    });

    onTestFinished(() => {
      disk.release();
      browser.persistence?.dispose();
    });
    const page = await hydrateBoundaries(server, browser, <Page />);
    const finishRestore = () =>
      act(async () => {
        disk.release();
        await browser.persistence!.ready;
      });
    return { ...page, browser, finishRestore };
  };

  test('keeps nested HTML while persistence restores', async () => {
    const { finish, finishRestore } = await hydrateWhileRestoring();
    await finishRestore();
    await finish();
  });

  test('shows a write to selected data when persistence finishes restoring', async () => {
    const { browser, container, finish, finishRestore } = await hydrateWhileRestoring();
    await finish();
    await act(async () => {
      browser.write(
        'Viewer',
        { __typename: 'Viewer', id: 'viewer', name: 'Grace' },
        new Set(['name']),
      );
    });
    await finishRestore();
    expect(container.querySelector('span')?.textContent).toBe('Grace');
  });
});

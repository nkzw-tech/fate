import { expect, test } from 'vite-plus/test';
import { alias } from '../../alias.ts';
import { createClient } from '../../client.ts';
import { createClientSource } from '../../codegen/client.ts';
import { createSchema } from '../../codegen/schema.ts';
import { errorBoundary } from '../../error-boundary.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import { clientRoot } from '../../root.ts';
import { ConnectionTag, type ConnectionMetadata } from '../../types.ts';
import { view } from '../../view.ts';
import { viewFor } from '../../viewFor.ts';
import { dataView, list, resolver } from '../dataView.ts';
import { createFateServer } from '../http.ts';
import { createPrismaSourceAdapter } from '../prisma.ts';
import type { SourceInput } from '../source.ts';

type Post = { id: string; title: string };
type Issue = { id: string; name: string; status: string };
type User = { id: string };
const post = dataView<Post>('Post')({ id: true, title: true });
const issue = dataView<Issue>('Issue')({
  id: true,
  name: resolver<Issue, string>({
    resolve: (row, _ctx, args) =>
      String((args?.name as { prefix: string } | undefined)?.prefix) + row.id,
  }),
  status: resolver({
    resolve: () => {
      throw new Error('offline');
    },
  }),
});
const entries = [
  { __typename: 'Post', cursor: 'a', id: '1' },
  { __typename: 'Issue', cursor: 'b', id: '1' },
] as const;
const user = dataView<User>('User')({
  feed: list(
    { Issue: issue, Post: post },
    {
      async queryByOwner({ cursor, ownerIds, take }) {
        return new Map(ownerIds.map((id) => [id, entries.slice(cursor ? 1 : 0, take)]));
      },
      typeName: 'FeedItem',
    },
  ),
  id: true,
});
const prisma = {
  issue: { findMany: async () => [{ id: '1' }] },
  post: { findMany: async () => [{ id: '1', title: 'Post one' }] },
  user: { findMany: async () => [{ id: 'ada' }] },
};
const sources = createPrismaSourceAdapter<{ prisma: typeof prisma }>({
  views: { issue, post, user },
});
const Root = { viewer: user };
const queries = {
  viewer: {
    resolve: ({ ctx, input }: { ctx: { prisma: typeof prisma }; input: SourceInput }) =>
      sources.resolveById({ ctx, id: 'ada', input, view: user }),
    type: 'User',
  },
};
const context = () => ({ prisma });
const url = 'http://test.local/fate';
test('a nested mixed list preserves branch aliases and scoped arguments', async () => {
  const fateServer = createFateServer({
    context,
    fieldErrors: true,
    queries,
    roots: Root,
    sources,
  });
  const generated = createClientSource({
    moduleExports: { fateServer, Root },
    moduleName: './contract.ts',
    transport: 'native',
  });
  expect(generated).toContain('mixedLists: ["User.feed"]');
  type Item = (Post & { __typename: 'Post' }) | (Issue & { __typename: 'Issue' });
  type Viewer = User & { __typename: 'User'; feed: Array<Item> };
  const roots = { viewer: clientRoot<Viewer, 'User'>('User') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: createHTTPTransport({
      fetch: (input, init) => fateServer.handleRequest(new Request(input, init)),
      live: false,
      mixedLists: ['User.feed'],
      url,
    }),
    types: createSchema([], Root).types,
  });
  const PostView = view<Post & { __typename: 'Post' }>()({ id: true, label: alias('title', true) });
  const IssueView = view<Issue & { __typename: 'Issue' }>()({
    id: true,
    label: alias('name', { args: { prefix: '#' } }),
    state: alias('status', errorBoundary(true)),
  });
  const FeedView = view<Item>()({ ...viewFor('Post', PostView), ...viewFor('Issue', IssueView) });
  const ViewerView = view<Viewer>()({
    activity: alias('feed', {
      args: { first: 1 },
      items: { node: FeedView },
      pagination: { nextCursor: true },
    }),
    id: true,
  });
  const { viewer } = await client.request({ viewer: { view: ViewerView } });
  const page = (await client.readView(ViewerView, viewer)).data.activity;
  expect(page.items.map(({ node }) => node.__typename)).toEqual(['Post']);
  const metadata = (page as typeof page & { [ConnectionTag]: ConnectionMetadata })[ConnectionTag];
  await client.loadConnection(FeedView, metadata, { after: page.pagination.nextCursor, first: 1 });
  const { data } = await client.readView(ViewerView, viewer);
  expect(data.activity.items.map(({ node }) => node.__typename)).toEqual(['Post', 'Issue']);
  const [first, second] = data.activity.items;
  expect(
    (await client.readView(PostView, (await client.readView(FeedView, first.node)).data)).data,
  ).toMatchObject({ label: 'Post one' });
  expect(
    (await client.readView(IssueView, (await client.readView(FeedView, second.node)).data)).data,
  ).toMatchObject({ label: '#1', state: { errors: [{ code: 'INTERNAL_ERROR' }], ok: false } });
});

test('validates nested type branches before reading an empty parent page', async () => {
  const roots = { people: list({ User: user }, { query: async () => [], typeName: 'Person' }) };
  const server = createFateServer({ context, roots, sources });
  const transport = createHTTPTransport({
    fetch: (input, init) => server.handleRequest(new Request(input, init)),
    live: false,
    url,
  });
  expect((await transport.fetchList!('people', ['feed.label:title:Post']))?.items).toEqual([]);
  await expect(transport.fetchList!('people', ['feed.label:title:Unknown'])).rejects.toThrow(
    /Invalid list type selection/,
  );
});

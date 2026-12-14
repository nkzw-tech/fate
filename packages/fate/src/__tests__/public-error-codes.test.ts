import { expect, test } from 'vite-plus/test';
import { dataView, list, resolver } from '../data-view.ts';
import { clientRoot, createClient, createHTTPTransport, errorBoundary, view } from '../index.ts';
import { createFateServer } from '../server.ts';
import { createSourceRegistry } from '../server/executor.ts';
import type { SourceDefinition } from '../server/source.ts';
import { singleSource } from './fixtures/single-source.ts';

// fate has no way for a resolver to report an error the client may see with
// its own code. `FateRequestError` only accepts the built-in protocol codes
// and `partial()` is for mutations, so the closest route is a plain thrown
// error carrying a `code`. Today every such error reaches the client as
// INTERNAL_ERROR, so the UI can't tell "needs connection" from a crash.

type Profile = { __typename: 'Profile'; feed: string; id: string; name: string };

const needsConnection = () =>
  Object.assign(new Error('Connect your account to see this feed.'), {
    code: 'NEEDS_CONNECTION',
  });

const setup = (byIds: () => Promise<Array<Partial<Profile>>>) => {
  const profile = dataView<Profile>('Profile')({
    feed: resolver({
      resolve: () => {
        throw needsConnection();
      },
    }),
    id: true,
    name: true,
  });
  const source: SourceDefinition<Profile> = { id: 'id', view: profile };
  const server = createFateServer({
    fieldErrors: true,
    // A list root registers the Profile source, which also serves by-ID reads.
    roots: { profiles: list(profile) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([[source, { byIds }]]),
    },
  });
  const roots = { profile: clientRoot<Profile, 'Profile'>('Profile') };
  return createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: createHTTPTransport({
      fetch: (_, init) => server.handleRequest(new Request('http://localhost/api', init)),
      live: false,
      url: '/api',
    }),
    types: [{ type: 'Profile' }],
  });
};

test.fails('a coded error thrown by a field resolver reaches the errorBoundary with its code', async () => {
  const client = setup(async () => [{ id: '1', name: 'Ada' }]);
  const ProfileView = view<Profile>()({ feed: errorBoundary(true), name: true });
  await client.request({ profile: { id: '1', view: ProfileView } });
  const { data } = await client.readView(ProfileView, client.ref('Profile', '1', ProfileView));

  expect(data.name).toBe('Ada');
  expect(data.feed).toEqual({
    errors: [
      {
        code: 'NEEDS_CONNECTION',
        message: 'Connect your account to see this feed.',
        path: [0, 'feed'],
      },
    ],
    ok: false,
  });
});

test.fails('a coded error thrown while loading a byId root reaches the client with its code', async () => {
  const client = setup(async () => {
    throw needsConnection();
  });
  const ProfileView = view<Profile>()({ name: true });

  await expect(client.request({ profile: { id: '1', view: ProfileView } })).rejects.toMatchObject({
    code: 'NEEDS_CONNECTION',
  });
});

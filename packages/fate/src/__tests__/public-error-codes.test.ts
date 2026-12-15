import { expect, test } from 'vite-plus/test';
import { dataView, list, resolver } from '../data-view.ts';
import { clientRoot, createClient, createHTTPTransport, errorBoundary, view } from '../index.ts';
import { createFateServer, FateFieldError, FateRequestError } from '../server.ts';
import { createSourceRegistry } from '../server/executor.ts';
import type { SourceDefinition } from '../server/source.ts';
import { singleSource } from './fixtures/single-source.ts';

type Profile = { __typename: 'Profile'; feed: string; id: string; name: string };

const ProfileView = view<Profile>()({ feed: errorBoundary(true), name: true });

const setup = (...errors: Array<Error>) => {
  const profile = dataView<Profile>('Profile')({
    feed: resolver({
      resolve: ({ id }: Profile) => {
        throw errors[Number(id) - 1];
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
      registry: createSourceRegistry([
        [source, { byIds: async () => errors.map((_, i) => ({ id: String(i + 1), name: 'Ada' })) }],
      ]),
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

const readProfile = async (client: ReturnType<typeof setup>) => {
  await client.request({ profile: { id: '1', view: ProfileView } });
  return (await client.readView(ProfileView, client.ref('Profile', '1', ProfileView))).data;
};

test('an explicitly public error from a field resolver reaches the errorBoundary with its code', async () => {
  const needsConnection = new FateFieldError(
    'NEEDS_CONNECTION',
    'Connect your account to see this feed.',
  );
  const data = await readProfile(setup(needsConnection));

  expect(data.name).toBe('Ada');
  expect(data.feed).toEqual({
    errors: [
      expect.objectContaining({
        code: 'NEEDS_CONNECTION',
        message: 'Connect your account to see this feed.',
      }),
    ],
    ok: false,
  });
});

test('an error that is not marked public stays sanitized under the errorBoundary', async () => {
  const driverError = Object.assign(
    new Error('Unique constraint failed on the fields: (`secret_column`)'),
    { code: 'P2002' },
  );
  const data = await readProfile(setup(driverError));

  expect(data.name).toBe('Ada');
  expect(data.feed).toEqual({
    errors: [
      expect.objectContaining({ code: 'INTERNAL_ERROR', message: 'Internal server error.' }),
    ],
    ok: false,
  });
  expect(JSON.stringify(data)).not.toMatch(/P2002|secret_column/);
});

test('a request error still rejects the entire read', async () => {
  await expect(
    readProfile(setup(new FateRequestError('FORBIDDEN', 'Denied'))),
  ).rejects.toMatchObject({
    code: 'FORBIDDEN',
    message: 'Denied',
  });
});

test('public errors stay with their rows and only expose code and message', async () => {
  const client = setup(
    Object.assign(new FateFieldError('CONNECT', 'Connect'), { details: 'secret' }),
    new Error('private'),
    new FateFieldError('RETRY', 'Retry'),
  );
  const { profile } = await client.request({
    profile: { ids: ['1', '2', '3'], view: ProfileView },
  });
  const rows = await Promise.all(profile.map((ref) => client.readView(ProfileView, ref)));
  expect(rows.map(({ data }) => data.feed)).toEqual([
    { errors: [{ code: 'CONNECT', message: 'Connect', path: [0, 'feed'] }], ok: false },
    {
      errors: [{ code: 'INTERNAL_ERROR', message: 'Internal server error.', path: [1, 'feed'] }],
      ok: false,
    },
    { errors: [{ code: 'RETRY', message: 'Retry', path: [2, 'feed'] }], ok: false },
  ]);
});

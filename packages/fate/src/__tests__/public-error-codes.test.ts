import { expect, test } from 'vite-plus/test';
import { dataView, list, resolver } from '../data-view.ts';
import { clientRoot, createClient, createHTTPTransport, errorBoundary, view } from '../index.ts';
import type { FateProtocolErrorCode } from '../protocol.ts';
import { createFateServer, FateRequestError } from '../server.ts';
import { createSourceRegistry } from '../server/executor.ts';
import type { SourceDefinition } from '../server/source.ts';
import { singleSource } from './fixtures/single-source.ts';

// A data view field resolver has no way to report an error the client may
// see with an app-defined code. Errors that aren't explicitly public must
// keep being sanitized, because driver errors carry a `code` too (Prisma
// `P2002`, Node `ECONNREFUSED`) along with private detail.

type Profile = { __typename: 'Profile'; feed: string; id: string; name: string };

const ProfileView = view<Profile>()({ feed: errorBoundary(true), name: true });

const setup = (error: Error) => {
  const profile = dataView<Profile>('Profile')({
    feed: resolver({
      resolve: () => {
        throw error;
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
      registry: createSourceRegistry([[source, { byIds: async () => [{ id: '1', name: 'Ada' }] }]]),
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

test.fails('an explicitly public error from a field resolver reaches the errorBoundary with its code', async () => {
  // Stand-in for whichever public error API fate adds. Today a
  // FateRequestError thrown here skips the boundary and rejects the whole read.
  const needsConnection = new FateRequestError(
    'NEEDS_CONNECTION' as FateProtocolErrorCode,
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

// At the root, FateRequestError already carries its code, message and
// `issues` to the client, but its code is limited to the built-in protocol
// codes. Once an app-defined code type-checks, this directive becomes unused
// and type checking fails until it's removed.
test('a root error can carry an app-defined code', () => {
  // @ts-expect-error Proposed: apps can use their own public error codes.
  const error = new FateRequestError('NEEDS_CONNECTION', 'Connect your account.', {
    issues: { service: 'feed' },
  });
  expect(error.code).toBe('NEEDS_CONNECTION');
});

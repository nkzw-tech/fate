/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { Suspense } from 'react';
import { expect, test, vi } from 'vite-plus/test';
import { FateClient, useRequest } from '../index.tsx';
import renderHydrated from './renderHydrated.tsx';

type User = { __typename: 'User'; id: string; name: string };

const UserView = view<User>()({ id: true, name: true });
const roots = { user: clientRoot<User, 'User'>('User') };
const request = { user: { id: 'unknown', view: UserView } };

const createUserClient = () => {
  // Like fate's server, `byId` omits IDs that have no record.
  const fetchById = vi.fn(async () => []);
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: { fetchById },
    types: [{ type: 'User' }],
  });
  return { client, fetchById };
};

test.fails('server-renders and hydrates a page whose by-ID root the loader found missing', async () => {
  // The loader requests a record that doesn't exist and sends the snapshot.
  const { client: loader } = createUserClient();
  await loader.request(request);
  const snapshot = loader.dehydrate();

  function Page() {
    const { user } = useRequest<typeof request, typeof roots>(request);
    return <p>{user.id}</p>;
  }

  const app = (client: ReturnType<typeof createUserClient>['client']) => (
    <FateClient client={client} hydrationState={snapshot}>
      <Suspense fallback={null}>
        <Page />
      </Suspense>
    </FateClient>
  );

  // The server render reads the snapshot. Today it throws "hydration snapshot
  // is missing data" for the missing record, so the server HTML has no page and
  // React reports the error and switches to client rendering.
  const { client: server, fetchById: serverFetch } = createUserClient();
  server.hydrate(snapshot);

  const { client: browser, fetchById: browserFetch } = createUserClient();
  browser.hydrate(snapshot);
  const { container, expectServerNodes } = await renderHydrated(app(server), app(browser));
  expectServerNodes();
  expect(container.textContent).toBe('unknown');
  expect(serverFetch).not.toHaveBeenCalled();
  expect(browserFetch).not.toHaveBeenCalled();
});

/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vite-plus/test';
import { FateClient } from '../context.tsx';
import { useRequest } from '../useRequest.tsx';

// @ts-expect-error React 🤷‍♂️
global.IS_REACT_ACT_ENVIRONMENT = true;

type User = { __typename: 'User'; id: string; name: string };

const UserView = view<User>()({ id: true, name: true });

const wait = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

// A missing by-ID root should be fetched once, then read as settled across Suspense retries and remounts.
test.fails('a missing by-ID root is fetched once across Suspense retries and remounts', async () => {
  // Like fate's server, `byId` omits IDs that have no record. After a few calls it
  // hangs so a refetch loop cannot keep the test busy.
  const fetchById = vi.fn(() =>
    fetchById.mock.calls.length <= 10 ? Promise.resolve([]) : new Promise<Array<unknown>>(() => {}),
  );
  const roots = { user: clientRoot<User, 'User'>('User') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: { fetchById },
    types: [{ type: 'User' }],
  });
  const request = { user: { id: 'unknown', view: UserView } };

  const Component = () => {
    useRequest<typeof request, typeof roots>(request);
    return <span>rendered</span>;
  };
  const render = (reactRoot: ReturnType<typeof createRoot>) =>
    act(async () => {
      reactRoot.render(
        <FateClient client={client}>
          <Suspense fallback={null}>
            <Component />
          </Suspense>
        </FateClient>,
      );
    });

  const container = document.createElement('div');
  let reactRoot = createRoot(container);
  await render(reactRoot);
  await wait();
  expect(container.textContent).toBe('rendered');
  expect(fetchById).toHaveBeenCalledTimes(1);

  act(() => reactRoot.unmount());
  reactRoot = createRoot(container);
  await render(reactRoot);
  await wait();
  expect(fetchById).toHaveBeenCalledTimes(1);

  act(() => reactRoot.unmount());
});

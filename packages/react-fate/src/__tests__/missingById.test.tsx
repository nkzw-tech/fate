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

test('a missing by-ID root is fetched once across Suspense retries and remounts', async () => {
  const fetchById = vi.fn(async () => []);
  const roots = { user: clientRoot<User, 'User'>('User') };
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: { fetchById },
    types: [{ type: 'User' }],
  });
  const request = { user: { id: 'unknown', view: UserView } };

  const Component = () => {
    const { user } = useRequest<typeof request, typeof roots>(request);
    return <span>{user.id}</span>;
  };

  const container = document.createElement('div');
  for (let mount = 0; mount < 2; mount++) {
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <FateClient client={client}>
            <Suspense fallback={null}>
              <Component />
            </Suspense>
          </FateClient>,
        );
      });
      expect(container.textContent).toBe('unknown');
      expect(fetchById).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
    }
  }
});

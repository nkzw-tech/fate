/** @vitest-environment happy-dom */
import { clientValueRoot, createClient, view } from '@nkzw/fate';
import { act, Component, createRef, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { FateClient, useRequest, useView, useViews } from '../index.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type User = { __typename: 'User'; id: string; name: string };

const modes = ['cache-first', 'stale-while-revalidate', 'network-only'] as const;
const roots = { other: clientValueRoot<string>(), value: clientValueRoot<string>() };
const request = { value: { value: true } } as const;
const otherRequest = { other: { value: true } } as const;
const Name = view<User>()({ name: true });

// A shared boundary: it knows how to reset, but not which read failed.
class Boundary extends Component<
  { children: ReactNode; onReset?: () => void },
  { error: Error | null }
> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  tryAgain() {
    this.props.onReset?.();
    this.setState({ error: null });
  }
  override render() {
    return this.state.error?.message ?? this.props.children;
  }
}

function Screen({ mode, onRender }: { mode: (typeof modes)[number]; onRender?: () => void }) {
  onRender?.();
  return useRequest<typeof request, typeof roots>(request, { mode }).value;
}
const OtherScreen = () => useRequest<typeof otherRequest, typeof roots>(otherRequest).other;

const setup = () => {
  const fetchQuery = vi.fn(async () => 'Recovered');
  const fetchById = vi.fn(async () => [{ id: '1', name: 'Recovered' }]);
  const client = createClient({
    roots,
    transport: { fetchById, fetchQuery },
    types: [{ type: 'User' }],
  });
  const boundary = createRef<Boundary>();
  const container = document.createElement('div');
  const root = createRoot(container, { onCaughtError: () => {} });
  onTestFinished(() => act(async () => root.unmount()));
  return {
    boundary,
    client,
    container,
    fetchById,
    fetchQuery,
    render: (children: ReactNode) =>
      act(async () => root.render(<FateClient client={client}>{children}</FateClient>)),
    tryAgain: () => act(async () => boundary.current!.tryAgain()),
  };
};

test.fails.each(modes)('a boundary reset retries a failed %s request', async (mode) => {
  const { boundary, client, container, fetchQuery, render, tryAgain } = setup();
  fetchQuery.mockRejectedValueOnce(new Error('Unavailable'));
  await render(
    <Boundary
      onReset={() =>
        // @ts-expect-error Remove this directive once fixed.
        client.clearFailedReads()
      }
      ref={boundary}
    >
      <Suspense fallback="Loading">
        <Screen mode={mode} />
      </Suspense>
    </Boundary>,
  );
  expect(container.textContent).toBe('Unavailable');
  await tryAgain();
  expect(fetchQuery).toHaveBeenCalledTimes(2);
  expect(container.textContent).toBe('Recovered');
});

test.fails.each(['useView', 'useViews'] as const)(
  'a boundary reset retries a failed %s read',
  async (hook) => {
    const { boundary, client, container, fetchById, render, tryAgain } = setup();
    fetchById.mockRejectedValueOnce(new Error('Unavailable'));
    const user = client.ref('User', '1', Name);
    const Screen =
      hook === 'useView'
        ? () => useView(Name, user).name
        : () => useViews(Name, [user]).map(({ name }) => name);
    await render(
      <Boundary
        onReset={() =>
          // @ts-expect-error Remove this directive once fixed.
          client.clearFailedReads()
        }
        ref={boundary}
      >
        <Suspense fallback="Loading">
          <Screen />
        </Suspense>
      </Boundary>,
    );
    expect(container.textContent).toBe('Unavailable');
    await tryAgain();
    expect(fetchById).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe('Recovered');
  },
);

test.fails('a boundary reset leaves pending reads and other boundaries alone', async () => {
  const { boundary, client, container, fetchById, fetchQuery, render, tryAgain } = setup();
  const pending = Promise.withResolvers<Array<{ id: string; name: string }>>();
  fetchById.mockReturnValueOnce(pending.promise);
  fetchQuery.mockRejectedValueOnce(new Error('First failed'));
  fetchQuery.mockRejectedValueOnce(new Error('Second failed'));
  const user = client.ref('User', '1', Name);
  const Pending = () => useView(Name, user).name;
  const content = () => (
    <>
      <Boundary
        onReset={() =>
          // @ts-expect-error Remove this directive once fixed.
          client.clearFailedReads()
        }
        ref={boundary}
      >
        <Suspense fallback="Loading">
          <Screen mode="cache-first" />
        </Suspense>
      </Boundary>
      {' | '}
      <Boundary>
        <Suspense fallback="Loading">
          <OtherScreen />
        </Suspense>
      </Boundary>
      {' | '}
      <Boundary>
        <Suspense fallback="Loading">
          <Pending />
        </Suspense>
      </Boundary>
    </>
  );
  await render(content());
  expect(container.textContent).toBe('First failed | Second failed | Loading');
  await tryAgain();
  await render(content());
  expect(container.textContent).toBe('Recovered | Second failed | Loading');
  expect(fetchQuery).toHaveBeenCalledTimes(3);
  // A read that was pending during the reset still reports its own failure.
  await act(async () => pending.reject(new Error('Third failed')));
  expect(container.textContent).toBe('Recovered | Second failed | Third failed');
  expect(fetchById).toHaveBeenCalledTimes(1);
});

test.each(modes)('rendering a failed %s request again does not retry it', async (mode) => {
  const { container, fetchQuery, render } = setup();
  const pending = Promise.withResolvers<string>();
  fetchQuery.mockReturnValueOnce(pending.promise);
  const onRender = vi.fn();
  const content = () => (
    <Boundary>
      <Suspense fallback="Loading">
        <Screen mode={mode} onRender={onRender} />
      </Suspense>
    </Boundary>
  );
  await render(content());
  onRender.mockClear();
  await act(async () => pending.reject(new Error('Unavailable')));
  // React renders the failed component more than once before the boundary commits.
  expect(onRender.mock.calls.length).toBeGreaterThan(1);
  await render(content());
  expect(container.textContent).toBe('Unavailable');
  expect(fetchQuery).toHaveBeenCalledTimes(1);
});

test.each(modes)('requesting again before the reset recovers a failed %s request', async (mode) => {
  const { boundary, client, container, fetchQuery, render, tryAgain } = setup();
  fetchQuery.mockRejectedValueOnce(new Error('Unavailable'));
  await render(
    <Boundary onReset={() => void client.request(request, { mode })} ref={boundary}>
      <Suspense fallback="Loading">
        <Screen mode={mode} />
      </Suspense>
    </Boundary>,
  );
  expect(container.textContent).toBe('Unavailable');
  await tryAgain();
  expect(container.textContent).toBe('Recovered');
  expect(fetchQuery).toHaveBeenCalledTimes(2);
});

/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view } from '@nkzw/fate';
import { createPersistence } from '@nkzw/fate/persistence';
import { act, type ReactNode, Suspense, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { FateClient, useLiveView, useRequest, useView } from '../index.tsx';
import renderHydrated from './renderHydrated.tsx';
import { slowStorage } from './slowStorage.ts';

// @ts-expect-error React 🤷‍♂️
global.IS_REACT_ACT_ENVIRONMENT = true;

type Person = { __typename: 'Person'; color: string; id: string };

const PersonView = view<Person>()({ color: true, id: true });
const roots = { person: clientRoot<Person, 'Person'>('Person') };
const types = [{ fields: { color: 'scalar' as const }, type: 'Person' }];
const request = { person: { id: 'ada', view: PersonView } };

// Persistence whose disk reads stay pending until the test resolves them, so
// the client stays in its `restoring` state for as long as the test needs.
const setup = (disk = slowStorage()) => {
  disk.hold();
  const client = createClient({
    persistence: createPersistence({ key: 'viewer', storage: disk.storage }),
    roots,
    transport: { fetchById: vi.fn(), subscribeById: vi.fn(() => () => {}) },
    types,
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  const finishRestore = () =>
    act(async () => {
      disk.release();
      await client.persistence!.ready;
    });
  onTestFinished(async () => {
    await act(async () => root.unmount());
    await finishRestore();
    client.persistence!.dispose();
  });

  // The server rendered the page with this record, as a full page load
  // hydrates it into the browser client.
  const server = createClient({ roots, transport: { fetchById: vi.fn() }, types });
  server.write('Person', { color: 'teal', id: 'ada' }, new Set(['color', 'id']));
  const snapshot = server.dehydrate();

  return { client, container, finishRestore, root, server, snapshot };
};

test.each([
  ['useView', useView],
  // Both hooks take the same arguments; the cast only unifies their overloads.
  ['useLiveView', useLiveView as typeof useView],
] as const)(
  'a complete cache-only request renders its %s without suspending while persistence restores',
  async (_name, useViewHook) => {
    const { client, container, finishRestore, root, snapshot } = setup();
    const fallbacks: Array<string> = [];

    function Fallback() {
      fallbacks.push(client.persistence!.getSnapshot().status);
      return 'loading';
    }

    function OwnColor() {
      const result = useRequest<typeof request, typeof roots>(request, { mode: 'cache-only' });
      const person = useViewHook(PersonView, result?.person);
      return <span>{person?.color ?? 'none'}</span>;
    }

    await act(async () =>
      root.render(
        <FateClient client={client}>
          <Suspense fallback={<Fallback />}>
            <OwnColor />
          </Suspense>
        </FateClient>,
      ),
    );
    expect(container.textContent).toBe('none');
    expect(client.persistence!.getSnapshot().status).toBe('restoring');

    // A component outside FateHydrate sees the page's snapshot reach the
    // client while persistence is still reading from disk.
    await act(async () => client.hydrate(snapshot));
    expect(client.persistence!.getSnapshot().status).toBe('restoring');

    // The cache-only request is complete, so its view reads from the store.
    expect(fallbacks).toEqual([]);
    expect(container.textContent).toBe('teal');

    await finishRestore();
    expect(fallbacks).toEqual([]);
    expect(container.textContent).toBe('teal');
  },
);

test('a shell outside the page hydration boundary does not suspend on a full page load while persistence restores', async () => {
  const { client, finishRestore, server, snapshot } = setup();
  type Client = typeof client;
  const fallbacks: Array<string> = [];

  function Fallback() {
    fallbacks.push(client.persistence!.getSnapshot().status);
    return 'loading';
  }

  function OwnColor({ name }: { name: string }) {
    const result = useRequest<typeof request, typeof roots>(request, { mode: 'cache-only' });
    const person = useView(PersonView, result?.person);
    return <span className={name}>{person?.color ?? 'none'}</span>;
  }

  // Like void-fate's FateHydrate: the page reads the snapshot through the
  // hydration reader, and a layout effect hydrates the client with it.
  function PageHydrate({ children, hydrate }: { children: ReactNode; hydrate?: Client }) {
    useLayoutEffect(() => hydrate?.hydrate(snapshot), [hydrate]);
    return (
      <FateClient client={hydrate ?? server} hydrationState={snapshot}>
        {children}
      </FateClient>
    );
  }

  const App = ({ hydrate, shell }: { hydrate?: Client; shell: Client }) => (
    <FateClient client={shell}>
      <Suspense fallback={<Fallback />}>
        <OwnColor name="shell" />
        <PageHydrate hydrate={hydrate}>
          <OwnColor name="page" />
        </PageHydrate>
      </Suspense>
    </FateClient>
  );

  // On the server, the shell renders before the page hydrates its client.
  const serverShell = createClient({ roots, transport: { fetchById: vi.fn() }, types });
  const { container, serverText } = await renderHydrated(
    <App shell={serverShell} />,
    <App hydrate={client} shell={client} />,
    'span',
  );
  expect(serverText).toEqual(['none', 'teal']);
  expect(client.persistence!.getSnapshot().status).toBe('restoring');

  // The page's layout effect made the shell's cache-only request complete.
  expect(fallbacks).toEqual([]);
  expect(container.querySelector('.shell')?.textContent).toBe('teal');
  expect(container.querySelector('.page')?.textContent).toBe('teal');

  await finishRestore();
  expect(fallbacks).toEqual([]);
  expect(container.textContent).toBe('tealteal');
});

test.each(['signal', 'timeout'])(
  'cache-only restore follows a changed %s without suspending',
  async (control) => {
    const disk = slowStorage();
    const seed = createClient<[typeof roots, Record<never, never>]>({
      persistence: createPersistence({ key: 'viewer', storage: disk.storage }),
      roots,
      transport: { fetchById: async () => [{ __typename: 'Person', color: 'blue', id: 'ada' }] },
      types,
    });
    await seed.request(request);
    await seed.persistence!.flush();
    seed.persistence!.dispose();
    const { client, container, finishRestore, root } = setup(disk);
    function Color(options: { signal?: AbortSignal; timeout?: number }) {
      const result = useRequest<typeof request, typeof roots>(request, {
        ...options,
        mode: 'cache-only',
      });
      return useView(PersonView, result?.person)?.color ?? 'none';
    }
    const render = (options: { signal?: AbortSignal; timeout?: number }) =>
      act(async () =>
        root.render(
          <FateClient client={client}>
            <Color {...options} />
          </FateClient>,
        ),
      );
    await render(control === 'signal' ? { signal: AbortSignal.abort() } : { timeout: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await finishRestore();
    expect(container.textContent).toBe('none');
    await render({});
    expect(container.textContent).toBe('blue');
  },
);

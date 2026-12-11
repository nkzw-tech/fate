/**
 * @vitest-environment happy-dom
 */

import type { PersistenceOptions } from '@nkzw/fate/persistence';
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { VoidFateClient, type VoidFateClientProps } from '../react.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type FakePersistence = Readonly<{ options: PersistenceOptions }>;
type ClientOptions = Omit<VoidFateClientProps, 'children' | 'persistence'> &
  Readonly<{ persistence?: FakePersistence }>;
type FakeClient = {
  closeLiveSubscriptions: ReturnType<typeof vi.fn>;
  options: ClientOptions;
  persistence?: { dispose: ReturnType<typeof vi.fn>; options: PersistenceOptions };
};

const clients = vi.hoisted(() => [] as Array<FakeClient>);

vi.mock('react-fate/client', () => ({
  createFateClient: (options: ClientOptions) => {
    const { persistence } = options;
    const client: FakeClient = {
      closeLiveSubscriptions: vi.fn(),
      options,
      persistence: persistence && { dispose: vi.fn(), options: persistence.options },
    };
    clients.push(client);
    return client;
  },
}));
vi.mock('@nkzw/fate/persistence', () => ({
  createPersistence: (options: PersistenceOptions): FakePersistence => ({ options }),
}));
vi.mock('@nkzw/fate-indexeddb', () => ({
  createIndexedDBStorage: (options: unknown) => ({ indexedDB: options }),
}));

afterEach(() => {
  clients.length = 0;
  vi.unstubAllGlobals();
});

const render = (props: Omit<VoidFateClientProps, 'children'>, strict = false) => {
  const root = createRoot(document.createElement('div'));
  const update = (next: Omit<VoidFateClientProps, 'children'>) =>
    act(() => {
      const element = <VoidFateClient {...next}>{null}</VoidFateClient>;
      root.render(strict ? <StrictMode>{element}</StrictMode> : element);
    });
  update(props);
  return { root, update };
};

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve)));

test('persists for a signed-in user with IndexedDB and a key derived from the user', () => {
  vi.stubGlobal('indexedDB', {});
  render({ persistence: true, userId: 'u1' });
  expect(clients.at(-1)?.persistence?.options).toMatchObject({
    key: 'void-fate:user:u1',
    storage: { indexedDB: { name: 'void-fate' } },
  });
});

test('does not persist without a user or without browser storage', () => {
  render({ persistence: true, userId: null });
  expect(clients.at(-1)?.persistence).toBeUndefined();
  render({ persistence: true, userId: 'u1' });
  expect(clients.at(-1)?.persistence).toBeUndefined();
  vi.stubGlobal('indexedDB', {});
  render({ userId: 'u1' });
  expect(clients.at(-1)?.persistence).toBeUndefined();
});

test('accepts a custom key and storage without recreating the client on render', () => {
  const storage = { custom: true } as never;
  const { update } = render({
    persistence: { key: 'app:user:u1', maxAge: 10, storage },
    userId: 'u1',
  });
  expect(clients.at(-1)?.persistence?.options).toMatchObject({
    key: 'app:user:u1',
    maxAge: 10,
    storage,
  });
  update({ persistence: { key: 'app:user:u1', maxAge: 10, storage }, userId: 'u1' });
  expect(clients).toHaveLength(1);
});

test('keeps the session through a Strict Mode remount and disposes of it on unmount', async () => {
  vi.stubGlobal('indexedDB', {});
  const { root } = render({ persistence: true, userId: 'u1' }, true);
  await settle();
  const active = clients.filter((client) => !client.persistence?.dispose.mock.calls.length);
  expect(active).toHaveLength(1);
  act(() => root.unmount());
  await settle();
  expect(active[0].persistence?.dispose).toHaveBeenCalledTimes(1);
});

test('disposes of the previous session when the user changes', async () => {
  vi.stubGlobal('indexedDB', {});
  const { update } = render({ persistence: true, userId: 'u1' });
  const first = clients.at(-1)!;
  update({ persistence: true, userId: 'u2' });
  await settle();
  const second = clients.at(-1)!;
  expect(second.persistence?.options.key).toBe('void-fate:user:u2');
  expect(first.persistence?.dispose).toHaveBeenCalledTimes(1);
  expect(second.persistence?.dispose).not.toHaveBeenCalled();
});

test('remounting with the same options after unmount creates a new session', async () => {
  vi.stubGlobal('indexedDB', {});
  const first = render({ persistence: true, userId: 'u1' });
  act(() => first.root.unmount());
  await settle();
  const disposed = clients.at(-1)!;
  expect(disposed.persistence?.dispose).toHaveBeenCalledTimes(1);
  render({ persistence: true, userId: 'u1' });
  expect(clients.at(-1)).not.toBe(disposed);
  expect(clients.at(-1)?.persistence?.dispose).not.toHaveBeenCalled();
});

test('unmounting one provider leaves an independently mounted provider subscribed', () => {
  const first = render({ userId: 'same-user' });
  const second = render({ userId: 'same-user' });
  const surviving = clients.at(-1)!;
  try {
    act(() => first.root.unmount());
    expect(surviving.closeLiveSubscriptions).not.toHaveBeenCalled();
  } finally {
    act(() => second.root.unmount());
  }
});

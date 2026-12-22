import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { partialError } from '../field-errors.ts';
import {
  clientRoot,
  clientSchema,
  dataView,
  errorBoundary,
  memo,
  type EntityOf,
} from '../index.ts';
import { createPersistence } from '../persistence.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type User = { __typename: 'User'; friend: User | null; id: string; name: string };
const Name = view<User>()({ name: true });
const Friend = view<User>()({ friend: { name: true } });

test('observeView follows missing and replaced relationships without fetching or notifying unrelated readers', async () => {
  const fetchById = vi.fn();
  const client = createClient({
    transport: { fetchById },
    types: [{ fields: { friend: { type: 'User' } }, type: 'User' }],
  });
  const ref = client.ref('User', '1', Friend);
  const row = client.observeView(Friend, ref);
  expect(row.getSnapshot().status).toBe('missing');
  const listener = vi.fn();
  const stop = row.subscribe(listener);
  client.write('User', { friend: { id: '2' }, id: '1' }, new Set(['friend.id']));
  await Promise.resolve();
  expect(listener).not.toHaveBeenCalled();
  client.write('User', { id: '2', name: 'Two' }, new Set(['name']));
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(1);
  const first = row.getSnapshot();
  expect(first).toMatchObject({ data: { friend: { name: 'Two' } }, status: 'ready' });
  expect(row.getSnapshot()).toBe(first);
  client.write('User', { id: '1', name: 'One' }, new Set(['name']));
  await Promise.resolve();
  expect(row.getSnapshot()).toBe(first);
  client.write('User', { friend: { id: '3', name: 'Three' }, id: '1' }, new Set(['friend.name']));
  expect(row.getSnapshot()).toMatchObject({ data: { friend: { name: 'Three' } } });
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(2);
  client.write('User', { id: '2', name: 'Detached' }, new Set(['name']));
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(2);
  stop();
  client.write('User', { id: '3', name: 'Changed' }, new Set(['name']));
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(2);
  expect(row.getSnapshot()).toMatchObject({ data: { friend: { name: 'Changed' } } });
  expect(fetchById).not.toHaveBeenCalled();
});

test('live reads share transport work until the final subscriber leaves', async () => {
  const close = vi.fn();
  const subscribeById = vi.fn(() => close);
  const client = createClient({
    transport: { fetchById: vi.fn(), subscribeById },
    types: [{ type: 'User' }],
  });
  const row = client.observeView(Name, client.ref('User', '1', Name), { live: true });
  row.getSnapshot();
  expect(subscribeById).not.toHaveBeenCalled();
  const listener = vi.fn();
  const stop = row.subscribe(listener);
  const other = row.subscribe(listener);
  expect(subscribeById).toHaveBeenCalledTimes(1);
  stop();
  stop();
  await Promise.resolve();
  expect(close).not.toHaveBeenCalled();
  client.write('User', { id: '1', name: 'One' }, new Set(['name']));
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(1);
  other();
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
});
test('empty selections follow the existence of the root record', async () => {
  const client = createClient({ types: [{ type: 'User' }] });
  const Empty = view<User>()({});
  client.write('User', { id: '1' }, new Set(['id']));
  const observer = client.observeView(Empty, client.ref('User', '1', Empty));
  const changes: Array<string> = [];
  const stop = observer.subscribe(() => changes.push(observer.getSnapshot().status));
  client.deleteRecord('User', '1');
  await Promise.resolve();
  await Promise.resolve();
  client.write('User', { id: '1' }, new Set(['id']));
  await Promise.resolve();
  expect(changes).toEqual(['missing', 'ready']);
  stop();
});
test('invalid view bindings fail synchronously on each subscribe', () => {
  const client = createClient({ types: [{ type: 'User' }] });
  const observer = client.observeView(Friend, client.ref('User', '1', Name));
  expect(() => observer.getSnapshot()).toThrow(/view/);
  expect(() => observer.subscribe(vi.fn())).toThrow(/view/);
  expect(() => observer.subscribe(vi.fn())).toThrow(/view/);
});

test('a stored field failure recovers on the next successful write', async () => {
  const fetchById = vi.fn().mockRejectedValueOnce(
    partialError(new Error('offline'), {
      data: [{ id: '1', name: null }],
      errors: [{ message: 'offline', path: [0, 'name'] }],
    }),
  );
  const client = createClient({
    roots: { user: clientRoot<User, 'User'>('User') },
    transport: { fetchById, supportsFieldErrors: true },
    types: [{ type: 'User' }],
  });
  const observer = client.observeView(Name, client.ref('User', '1', Name));
  const changes: Array<string> = [];
  const stop = observer.subscribe(() => changes.push(observer.getSnapshot().status));
  const Bounded = view<User>()({ name: errorBoundary(true) });
  await client.request({ user: { id: '1', view: Bounded } });
  const failure = observer.getSnapshot();
  expect(failure).toMatchObject({ error: { message: 'offline' }, status: 'error' });
  expect(observer.getSnapshot()).toBe(failure);
  client.write('User', { id: '1', name: 'One' }, new Set(['name']));
  await Promise.resolve();
  expect(changes).toEqual(['error', 'ready']);
  expect(observer.getSnapshot()).toMatchObject({ data: { name: 'One' } });
  stop();
});

test('a failed client memo is an observable error and recovers on the next write', async () => {
  const client = createClient({ types: [{ type: 'User' }] }).registerClientSchema(
    clientSchema({
      typeExtensions: {
        User: {
          defaults: () => ({}),
          view: dataView<User>('User')({
            initial: memo({
              resolve: (_: User, { name }) => {
                if (!name) {
                  throw new Error('Empty name');
                }
                return name[0];
              },
              select: { name: true },
            }),
          }),
        },
      },
    }),
  );
  const Initial = view<EntityOf<typeof client, 'User'>>()({ initial: true });
  const ref = client.ref('User', '1', Initial);
  const write = (name: string) => client.write('User', { id: '1', name }, new Set(['name']));
  write('Ada');
  const observer = client.observeView(Initial, ref);
  const changes: Array<string> = [];
  const stop = observer.subscribe(() => changes.push(observer.getSnapshot().status));
  write('');
  await Promise.resolve();
  expect(observer.getSnapshot()).toMatchObject({
    error: { message: 'Empty name' },
    status: 'error',
  });
  expect(client.observeView(Initial, ref).getSnapshot().status).toBe('error');
  expect(() => client.peekView(Initial, ref)).toThrow('Empty name');
  write('Bea');
  await Promise.resolve();
  expect(observer.getSnapshot()).toMatchObject({ data: { initial: 'B' }, status: 'ready' });
  expect(changes).toEqual(['error', 'ready']);
  stop();
});

test('subscribers share a snapshot without waiting a tick for synchronous writes', async () => {
  const client = createClient({ types: [{ type: 'User' }] });
  const write = (name: string) => client.write('User', { id: '1', name }, new Set(['name']));
  write('Ada');
  const observer = client.observeView(Name, client.ref('User', '1', Name));
  const read = vi.spyOn(client, 'peekView');
  const listener = vi.fn(observer.getSnapshot);
  const first = observer.subscribe(listener);
  const second = observer.subscribe(listener);
  observer.getSnapshot();
  expect(read).toHaveBeenCalledTimes(1);
  write('Bea');
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(2);
  write('Cal');
  expect(observer.getSnapshot()).toMatchObject({ data: { name: 'Cal' } });
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(4);
  first();
  second();
});

test('invalid bindings fail before a pending restore can schedule a notification', async () => {
  const client = createClient({
    persistence: createPersistence({ key: 'test', storage: memoryStorage() }),
    types: [{ type: 'User' }],
  });
  const observer = client.observeView(Friend, client.ref('User', '1', Name));
  try {
    expect(() => observer.subscribe(vi.fn())).toThrow(/view/);
    await client.persistence!.ready;
  } finally {
    client.persistence!.dispose();
  }
});

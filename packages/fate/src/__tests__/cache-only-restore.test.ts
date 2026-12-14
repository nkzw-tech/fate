import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createPersistence, type PersistenceStorage } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';

type Person = { __typename: 'Person'; color: string; id: string };

const PersonView = view<Person>()({ color: true, id: true });
const roots = { person: clientRoot('Person') };
const types = [{ fields: { color: 'scalar' as const }, type: 'Person' }];
const request = { person: { id: 'ada', view: PersonView } };

test.fails('a complete cache-only request result reads synchronously while persistence restores', async () => {
  // Disk reads stay pending, so persistence stays `restoring`.
  const restore = Promise.withResolvers<void>();
  const storage: PersistenceStorage = {
    exclusive: (_key, run) => run(),
    read: () => restore.promise.then(() => undefined),
    scan: () => restore.promise.then(() => []),
    writeBatch: async () => {},
  };
  const client = createClient({
    persistence: createPersistence({ key: 'viewer', storage }),
    roots,
    transport: { fetchById: vi.fn() },
    types,
  });
  const reads: Array<PromiseLike<unknown>> = [];
  onTestFinished(async () => {
    restore.resolve();
    await client.persistence!.ready;
    await Promise.all(reads);
    client.persistence!.dispose();
  });

  const observer = client.observeRequest(request, { mode: 'cache-only' });
  const unsubscribe = observer.subscribe(() => {});
  onTestFinished(unsubscribe);
  expect(observer.getSnapshot().data).toBeUndefined();

  // A full page load hydrates the server's snapshot while disk reads are pending.
  const server = createClient({
    roots,
    transport: { fetchById: vi.fn() },
    types,
  });
  server.write('Person', { color: 'teal', id: 'ada' }, new Set(['color', 'id']));
  client.hydrate(server.dehydrate());
  expect(client.persistence!.getSnapshot().status).toBe('restoring');

  // The cache-only request reports complete, and every selected field is in the store…
  const person = observer.getSnapshot().data?.person;
  expect(person).toBeDefined();

  // …but reading its result waits on `persistence.ready` instead of the store.
  const read = client.readView(PersonView, person!);
  reads.push(read);
  expect(read).toMatchObject({ status: 'fulfilled', value: { data: { color: 'teal' } } });
});

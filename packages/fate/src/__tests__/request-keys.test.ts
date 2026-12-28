import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

const leaf = { a: true, b: true, c: true, d: true, e: true, f: true, g: true, h: true } as const;
type Leaf = Record<keyof typeof leaf, string>;
type User = {
  __typename: 'User';
  fifth?: string;
  first: Leaf;
  fourth: Leaf;
  id: string;
  second: Leaf;
  third: Leaf;
};
const defineUser = view<User>();
const part = view<User>()((_parameters: { index: number }) => ({ id: true }));
const composed = (count: number) =>
  defineUser(Object.assign({}, ...Array.from({ length: count }, (_, index) => part({ index }))));
const all = { first: leaf, fourth: leaf, second: leaf, third: leaf };

function setup(persistence?: ReturnType<typeof createPersistence>) {
  const values = Object.fromEntries(Object.keys(leaf).map((name) => [name, name]));
  const fetchQuery = vi.fn(async () => ({
    fifth: 'x',
    first: values,
    fourth: values,
    id: '1',
    second: values,
    third: values,
  }));
  const client = createClient({
    persistence,
    roots: { user: clientRoot<User, 'User'>('User') },
    transport: { fetchById: async () => [], fetchQuery },
    types: [{ type: 'User' }],
  });
  return { client, fetchQuery };
}

test('long selections get short request keys that still identify their fields', async () => {
  const { client, fetchQuery } = setup();
  const request = { user: { view: defineUser({ ...all }) } };
  const same = { user: { view: defineUser({ ...all }) } };
  const other = { user: { view: defineUser({ ...all, fifth: true }) } };

  const key = client.getRequestKey(request);
  expect(key).not.toContain('"first.a"');
  expect(client.getRequestKey(same)).toBe(key);
  expect(client.getRequestKey(other)).not.toBe(key);

  expect(client.requestForRender(request)).toBe(client.requestForRender(same));
  await Promise.all([client.request(request), client.request(other)]);
  expect(fetchQuery).toHaveBeenCalledTimes(2);
});

test('clients with persistence keep the full request key', () => {
  const { client } = setup(createPersistence({ key: 'keys', storage: memoryStorage() }));
  expect(client.getRequestKey({ user: { view: defineUser(all) } })).toContain('"first.a"');
  client.persistence?.dispose();
});

test('long lists of composed views get short request keys', () => {
  const { client } = setup();
  const key = client.getRequestKey({ user: { view: composed(20) } });
  expect(key).toContain('"views:');
  expect(client.getRequestKey({ user: { view: composed(20) } })).toBe(key);
  expect(client.getRequestKey({ user: { view: composed(21) } })).not.toBe(key);

  const { client: persisted } = setup(
    createPersistence({ key: 'views', storage: memoryStorage() }),
  );
  expect(persisted.getRequestKey({ user: { view: composed(20) } })).not.toContain('"views:');
  persisted.persistence?.dispose();
});

import { expect, test, vi } from 'vite-plus/test';
import { alias } from '../alias.ts';
import { createClient } from '../client.ts';
import { defer } from '../defer.ts';
import { getViewSignature } from '../request-descriptor.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';

type User = { __typename: 'User'; id: string; name: string } & Record<`field${number}`, string>;
const defineUser = view<User>();
const fields: Record<`field${number}`, true> = Object.fromEntries(
  Array.from({ length: 40 }, (_, i) => [`field${i}`, true] as const),
);

function setup() {
  const fetchQuery = vi.fn(async () => ({ id: '1' }));
  const client = createClient({
    roots: { user: clientRoot<User, 'User'>('User'), viewer: clientRoot<User, 'User'>('User') },
    transport: { fetchById: async () => [], fetchQuery },
    types: [{ type: 'User' }],
  });
  return { client, fetchQuery };
}

test('equivalent wide views share the original request key and render promise', async () => {
  const { client, fetchQuery } = setup();
  const selection = defineUser({ ...fields });
  const user = { view: selection };
  const key = client.getRequestKey({ user });
  expect(key).toContain('"field39"');
  expect(client.getRequestKey({ user: { view: selection } })).toBe(key);
  const pending = client.requestForRender({ user });
  expect(client.requestForRender({ user: { view: defineUser({ ...fields }) } })).toBe(pending);
  expect(client.getRequestKey({ user: { view: defineUser({ ...fields, name: true }) } })).not.toBe(
    key,
  );
  await pending;
  expect(fetchQuery).toHaveBeenCalledTimes(1);
});

test('a wide view can be reused in aliases, lists and queries with static field arguments', () => {
  const { client } = setup();
  const selection = defineUser({ ...fields, name: { args: { locale: 'ja' } } });
  const user = { view: selection };
  const key = client.getRequestKey({ user });
  expect(key).toContain('locale');
  const aliasKey = client.getRequestKey({ viewer: alias('user', user) });
  const viewer = client.getRequestKey({ viewer: user });
  const list = client.getRequestKey({ viewer: { list: selection } });
  expect(new Set([key, viewer, aliasKey, list]).size).toBe(4);
  expect(client.getRequestKey({ user })).toBe(key);
});

test('wide keys still reflect mutations to arguments and ID arrays', () => {
  const { client } = setup();
  const selection = defineUser(fields);
  const args = { filter: { active: true } };
  const user = { args, view: selection };
  const first = client.getRequestKey({ user });
  args.filter.active = false;
  expect(client.getRequestKey({ user })).not.toBe(first);
  const ids: Array<string | number> = ['1'];
  const batch = { user: { ids, view: selection } };
  const original = client.getRequestKey(batch);
  ids[0] = 1;
  const numeric = client.getRequestKey(batch);
  expect(numeric).not.toBe(original);
  ids.push('2');
  expect(client.getRequestKey(batch)).not.toBe(numeric);
});

test('a deferred selection can produce two plans for the same wide view', () => {
  const { client } = setup();
  const request = { user: { view: defineUser({ ...fields, name: defer(true) }) } };
  const initial = client.getRequestKey(request);
  expect(initial).not.toContain('"name"');
  expect(client.getRequestKey(request, { deferred: 'include' })).toContain('"name"');
  expect(client.getRequestKey(request)).toBe(initial);
});

test('composed view signatures distinguish selections with the same paths', () => {
  const { client } = setup();
  const part = view<User>()((_params: { index: number }) => ({ id: true }));
  const composed = (count: number) =>
    defineUser(Object.assign({}, ...Array.from({ length: count }, (_, index) => part({ index }))));
  const selection = composed(20);
  const key = client.getRequestKey({ user: { view: selection } });
  expect(key).toBe(
    JSON.stringify([['query', 'user', 'user', getViewSignature(selection), null, null, ['id']]]),
  );
  expect(client.getRequestKey({ user: { view: selection } })).toBe(key);
  expect(client.getRequestKey({ user: { view: composed(20) } })).toBe(key);
  expect(client.getRequestKey({ user: { view: composed(21) } })).not.toBe(key);
});

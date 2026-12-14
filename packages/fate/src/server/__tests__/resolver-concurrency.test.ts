import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { dataView, list, memo, resolver, type DataView } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import type { SourceDefinition } from '../source.ts';

type Profile = { id: string };

const delay = 20_000;
let started: Array<string> = [];

beforeEach(() => {
  started = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

// Stands in for a slow upstream call made by a resolver, memo or authorization check.
const slow = async <T>(field: string, value: T) => {
  started.push(field);
  await new Promise((resolve) => setTimeout(resolve, delay));
  return value;
};

const requestProfiles = async (view: DataView<Profile>, select: Array<string>) => {
  const source: SourceDefinition<Profile> = { id: 'id', view };
  const server = createFateServer({
    roots: { profiles: list(view) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([[source, { byIds: async () => [{ id: '1' }] }]]),
    },
  });

  let settled = false;
  const response = server
    .handleRequest(
      new Request('http://localhost/fate', {
        body: JSON.stringify({
          operations: [{ id: 'op', ids: ['1'], kind: 'byId', select, type: 'Profile' }],
          version: 1,
        }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    )
    .then((response) => {
      settled = true;
      return response.json();
    });

  // Parsing the request runs outside the fake clock, so start counting once fate reaches the record.
  await vi.waitFor(() => expect(started).not.toHaveLength(0));

  return { isSettled: () => settled, response };
};

test.fails('resolves independent resolver fields on one record concurrently', async () => {
  const view = dataView<Profile>('Profile')({
    a: resolver({ resolve: () => slow('a', 'a') }),
    b: resolver({ resolve: () => slow('b', 'b') }),
    c: resolver({ resolve: () => slow('c', 'c') }),
    id: true,
  });

  const { isSettled, response } = await requestProfiles(view, ['a', 'b', 'c']);

  // All resolvers should start before any finishes, so the record takes as long as the slowest one, not the sum.
  await vi.advanceTimersByTimeAsync(delay);
  expect(started).toEqual(['a', 'b', 'c']);
  expect(isSettled()).toBe(true);
  await expect(response).resolves.toMatchObject({
    results: [{ data: [{ a: 'a', b: 'b', c: 'c', id: '1' }], ok: true }],
  });
});

test.fails('authorizes independent resolver fields on one record concurrently', async () => {
  const view = dataView<Profile>('Profile')({
    a: resolver({ authorize: () => slow('a', true), resolve: () => 'a' }),
    b: resolver({ authorize: () => slow('b', true), resolve: () => 'b' }),
    c: resolver({ authorize: () => slow('c', true), resolve: () => 'c' }),
    id: true,
  });

  const { isSettled, response } = await requestProfiles(view, ['a', 'b', 'c']);

  // All authorization checks should start before any finishes.
  await vi.advanceTimersByTimeAsync(delay);
  expect(started).toEqual(['a', 'b', 'c']);
  expect(isSettled()).toBe(true);
  await expect(response).resolves.toMatchObject({
    results: [{ data: [{ a: 'a', b: 'b', c: 'c', id: '1' }], ok: true }],
  });
});

test.fails('resolves independent memo fields on one record concurrently', async () => {
  const view = dataView<Profile>('Profile')({
    a: memo({ resolve: () => slow('a', 'a') }),
    b: memo({ resolve: () => slow('b', 'b') }),
    c: memo({ resolve: () => slow('c', 'c') }),
    id: true,
  });

  const { isSettled, response } = await requestProfiles(view, ['a', 'b', 'c']);

  // Memos that don't select each other should also start before any finishes.
  await vi.advanceTimersByTimeAsync(delay);
  expect(started).toEqual(['a', 'b', 'c']);
  expect(isSettled()).toBe(true);
  await expect(response).resolves.toMatchObject({
    results: [{ data: [{ a: 'a', b: 'b', c: 'c', id: '1' }], ok: true }],
  });
});

test('a memo that selects resolver fields runs after those resolvers', async () => {
  const view = dataView<Profile>('Profile')({
    a: resolver({ resolve: () => slow('a', 'a') }),
    b: resolver({ resolve: () => slow('b', 'b') }),
    id: true,
    summary: memo({
      resolve: (_item: Profile, { a, b }: { a?: unknown; b?: unknown }) => `${a}+${b}`,
      select: { a: true, b: true },
    }),
  });

  const { response } = await requestProfiles(view, ['a', 'b', 'summary']);

  await vi.advanceTimersByTimeAsync(delay * 2);
  await expect(response).resolves.toMatchObject({
    results: [{ data: [{ a: 'a', b: 'b', id: '1', summary: 'a+b' }], ok: true }],
  });
});

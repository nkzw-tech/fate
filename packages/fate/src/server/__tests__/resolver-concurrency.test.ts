import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { FateRequestError } from '../../protocol.ts';
import {
  createResolver,
  createViewPlan,
  dataView,
  field,
  list,
  memo,
  resolver,
  type DataView,
} from '../dataView.ts';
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

test('resolves independent resolver fields on one record concurrently', async () => {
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

test('authorizes independent resolver fields on one record concurrently', async () => {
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

test('resolves independent memo fields on one record concurrently', async () => {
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

test('dependent memos wait for selected siblings even in reverse selection order', async () => {
  const view = dataView<Profile>('Profile')({
    first: memo({ resolve: () => slow('first', 'value') }),
    id: true,
    second: memo({ resolve: (_, { value }) => value + '!', select: { value: field('first') } }),
    third: memo({ resolve: (_, { second }) => second + '!', select: { second: true } }),
  });
  const select = ['third', 'second', 'first'];
  expect(createResolver({ select, view }).select).toEqual({ id: true });
  const { response } = await requestProfiles(view, select);
  await vi.advanceTimersByTimeAsync(delay);
  await expect(response).resolves.toMatchObject({
    results: [{ data: [{ first: 'value', second: 'value!', third: 'value!!' }], ok: true }],
  });
});

test('a denied sibling never resolves and authorization failures stay fatal', async () => {
  const denied = vi.fn();
  const capture = vi.fn();
  const view = dataView<Profile>('Profile')({
    denied: resolver({ authorize: async () => false, resolve: denied }),
    failed: resolver({
      authorize: async () => {
        throw new Error('authorization failed');
      },
      resolve: denied,
    }),
    id: true,
  });
  const plan = createViewPlan({ fieldFailure: capture, select: ['denied', 'failed'], view });
  await expect(plan.resolve({ id: '1' })).rejects.toThrow('authorization failed');
  expect(denied).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
});

test('field failures are collected in selection order and block dependent memos', async () => {
  const dependent = vi.fn();
  const capture = vi.fn((_error: unknown, path: string) => path);
  const view = dataView<Profile>('Profile')({
    dependent: memo({ resolve: dependent, select: { first: true } }),
    first: memo({
      resolve: async () => {
        await Promise.resolve();
        throw new Error('first');
      },
    }),
    id: true,
    second: memo({
      resolve: () => {
        throw new Error('second');
      },
    }),
  });
  const plan = createViewPlan({
    fieldFailure: capture,
    select: ['first', 'second', 'dependent'],
    view,
  });
  await plan.resolve({ id: '1' });
  expect(capture.mock.calls.map(([, path]) => path)).toEqual(['first', 'second', 'dependent']);
  expect(dependent).not.toHaveBeenCalled();
});

test.each([false, true])(
  'fatal errors do not wait for a slow sibling (fieldErrors %s)',
  async (capture) => {
    const error = capture ? new FateRequestError('FORBIDDEN', 'Denied') : new Error('Failed');
    const view = dataView<Profile>('Profile')({
      failed: resolver({
        resolve: () => {
          throw error;
        },
      }),
      id: true,
      pending: resolver({ resolve: () => slow('pending', 'value') }),
    });
    const plan = createViewPlan({
      fieldFailure: capture ? vi.fn() : undefined,
      select: ['failed', 'pending'],
      view,
    });
    const rejected = vi.fn();
    const result = plan.resolve({ id: '1' }).catch(rejected);
    await vi.advanceTimersByTimeAsync(0);
    expect(rejected).toHaveBeenCalledWith(error);
    await vi.advanceTimersByTimeAsync(delay);
    await result;
  },
);

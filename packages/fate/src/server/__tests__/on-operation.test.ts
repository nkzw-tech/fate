import { expect, test, vi } from 'vite-plus/test';
import { createFateServer, partial } from '../http.ts';
import { createLiveEventBus } from '../live.ts';

const sources = { getSource: vi.fn(), registry: new Map() };
const read = (name: string) => ({
  args: { private: true },
  id: name,
  kind: 'query',
  name,
  select: ['id'],
});
const write = (name: string) => ({
  ...read(name),
  args: undefined,
  input: { secret: true },
  kind: 'mutation',
});
const request = (...operations: Array<unknown>) =>
  new Request('http://local/fate', {
    body: JSON.stringify({ operations, version: 4 }),
    headers: { accept: 'application/x-ndjson', 'content-type': 'application/json' },
    method: 'POST',
  });

test('reports each final operation outcome before returning a buffered batch', async () => {
  const timings = new Map<string, unknown>();
  const start = vi.fn();
  const server = createFateServer({
    context: () => ({ timings }),
    mutations: {
      bad: {
        resolve: () => {
          throw new Error('write failed');
        },
        type: 'Post',
      },
      partial: {
        resolve: () =>
          partial({ id: '1', title: null }, [
            { code: 'INTERNAL_ERROR', message: 'failed', path: ['title'] },
          ]),
        type: 'Post',
      },
      saved: { resolve: () => ({ id: BigInt(1) }), type: 'Post' },
    },
    onOperation({ ctx, ...operation }) {
      start(operation);
      return (outcome) => {
        ctx.timings.set(operation.name, outcome);
      };
    },
    queries: { viewer: { resolve: () => ({ id: '1' }) } },
    roots: {},
    sources,
  });
  await server.handleRequest(
    request(read('viewer'), write('partial'), write('bad'), write('saved'), {
      id: 'lookup',
      ids: ['secret'],
      kind: 'byId',
      select: ['id'],
      type: 'Unknown',
    }),
  );
  expect(start.mock.calls.map(([operation]) => operation)).toEqual([
    { kind: 'query', name: 'viewer', select: ['id'] },
    ...['partial', 'bad', 'saved'].map((name) => ({ kind: 'mutation', name, select: ['id'] })),
    { kind: 'byId', name: 'Unknown', select: ['id'] },
  ]);
  const error = { code: 'INTERNAL_ERROR' };
  expect(Object.fromEntries(timings)).toEqual({
    bad: { error },
    partial: { committed: true, error },
    saved: { committed: true, error },
    Unknown: { error: { code: 'NOT_FOUND' } },
    viewer: {},
  });
});

test('finishes streaming reads as each result is ready', async () => {
  const slow = Promise.withResolvers<string>();
  const finished: Array<string> = [];
  const server = createFateServer({
    onOperation({ name }) {
      return () => {
        finished.push(name);
      };
    },
    queries: { fast: { resolve: () => 'fast' }, slow: { resolve: () => slow.promise } },
    roots: {},
    sources,
    streaming: true,
  });
  const response = await server.handleRequest(request(read('slow'), read('fast')));
  const reader = response.body!.getReader();
  await reader.read();
  expect(finished).toEqual(['fast']);
  slow.resolve('slow');
  await reader.read();
  expect(finished).toEqual(['fast', 'slow']);
});

test('listener failures cannot change the request or its results', async () => {
  const server = createFateServer({
    onOperation({ name, select }) {
      const fail = () => {
        throw new Error(name);
      };
      if (name === 'start') {
        return fail();
      }
      if (name === 'finish') {
        return fail;
      }
      if (name === 'async') {
        return async () => fail();
      }
      Reflect.set(select, 0, 'changed');
    },
    queries: Object.fromEntries(
      ['start', 'finish', 'async', 'select'].map((name) => [
        name,
        { resolve: ({ select }: { select: Array<string> }) => select },
      ]),
    ),
    roots: {},
    sources,
  });
  const response = await server.handleRequest(
    request(...['start', 'finish', 'async', 'select'].map(read)),
  );
  expect(await response.json()).toMatchObject({
    results: Array.from({ length: 4 }, () => ({ data: ['id'], ok: true })),
  });
});

test('finishes a canceled stream without serializing discarded results', async () => {
  const slow = Promise.withResolvers<unknown>();
  const done = Promise.withResolvers<void>();
  const toJSON = vi.fn();
  const server = createFateServer({
    onOperation({ name }) {
      if (name === 'slow') {
        return () => done.resolve();
      }
    },
    queries: { fast: { resolve: () => 'fast' }, slow: { resolve: () => slow.promise } },
    roots: {},
    sources,
    streaming: true,
  });
  const response = await server.handleRequest(request(read('slow'), read('fast')));
  const reader = response.body!.getReader();
  await reader.read();
  await reader.cancel();
  slow.resolve({ toJSON });
  await done.promise;
  expect(toJSON).not.toHaveBeenCalled();
});

test('times a receipt lookup once without charging it to unrelated reads', async () => {
  const events: Array<string> = [];
  const server = createFateServer({
    complexity: { complexity: 2 },
    idempotency: {
      async execute<Result>() {
        events.push('replay');
        return { id: 'post' } as Result;
      },
    },
    mutations: {
      save: {
        resolve: () => {
          throw new Error('unexpected write');
        },
        type: 'Post',
      },
    },
    onOperation({ name }) {
      events.push(name);
      return () => {
        events.push('done ' + name);
      };
    },
    queries: { viewer: { resolve: () => ({ id: 'viewer' }) } },
    roots: {},
    sources,
  });
  const response = await server.handleRequest(
    request({ ...write('save'), mutation: { id: 'saved', scope: 'viewer' } }, read('viewer')),
  );
  expect(response.status).toBe(200);
  expect(events).toEqual(['save', 'replay', 'done save', 'viewer', 'done viewer']);
});

test('timestamps complete and partial streaming results before creating context', async () => {
  using now = vi.spyOn(Date, 'now').mockReturnValue(100);
  const server = createFateServer({
    context() {
      now.mockReturnValue(101);
      return {};
    },
    live: createLiveEventBus(),
    queries: {
      full: { resolve: () => ({ id: '1' }) },
      partial: {
        resolve: () =>
          partial({ id: '2', title: null }, [
            { code: 'INTERNAL_ERROR', message: 'failed', path: ['title'] },
          ]),
      },
    },
    roots: {},
    sources,
    streaming: true,
  });
  const response = await server.handleRequest(request(read('full'), read('partial')));
  const results = (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(results).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'full', ok: true, readAt: 100 }),
      expect.objectContaining({ id: 'partial', ok: false, readAt: 100 }),
    ]),
  );
});

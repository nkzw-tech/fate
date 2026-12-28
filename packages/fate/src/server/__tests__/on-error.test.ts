import { expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { FateRequestError } from '../../protocol.ts';
import { dataView, list, resolver } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer, FateFieldError, type FateServerFailure } from '../http.ts';
import { createLiveEventBus, type LiveEventBus } from '../live.ts';
import type { SourceDefinition } from '../source.ts';
import { openLiveStream } from './fixtures/live.ts';

type Post = { id: string; summary: string; title: string };

type FailurePoint = 'byIds' | 'connection' | 'context' | 'mutation' | 'summary';

const generic = { code: 'INTERNAL_ERROR', message: 'Internal server error.' };

const setup = (
  failures: Partial<Record<FailurePoint, Error>>,
  bus: LiveEventBus = createLiveEventBus(),
  authorize?: () => boolean,
) => {
  const failAt = (point: FailurePoint) => {
    const error = failures[point];
    if (error) {
      throw error;
    }
  };
  const post = dataView<Post>('Post')({
    id: true,
    summary: resolver({
      resolve: ({ title }: Post) => {
        failAt('summary');
        return `About ${title}`;
      },
    }),
    title: true,
  });
  const source: SourceDefinition<Post> = { id: 'id', view: post };
  const row = { id: 'post-1', title: 'One' };
  const byIds = vi.fn(async () => {
    failAt('byIds');
    return [row];
  });
  const onError = vi.fn<(error: unknown, failure: FateServerFailure) => void | Promise<void>>();
  const server = createFateServer({
    context: () => failAt('context'),
    fieldErrors: true,
    live: { authorize, bus },
    mutations: {
      'post.rename': {
        resolve: () => {
          failAt('mutation');
          return row;
        },
        type: 'Post',
      },
    },
    onError,
    roots: { posts: list(post) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([
        [
          source,
          {
            batchByIds: true,
            byIds,
            connection: async () => {
              failAt('connection');
              return [row];
            },
          },
        ],
      ]),
    },
  });
  const send = async (...operations: Array<Record<string, unknown>>) => {
    const response = await server.handleRequest(
      new Request('http://local/fate', {
        body: JSON.stringify({ operations, version: 4 }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    );
    const { results } = (await response.json()) as { results: Array<unknown> };
    return { results, status: response.status };
  };
  return { byIds, live: bus, onError, send, server };
};

const readPost = { id: 'read', ids: ['post-1'], kind: 'byId', select: ['title'], type: 'Post' };
const listPosts = { id: 'list', kind: 'list', name: 'posts', select: ['title'] };
const subscribe = {
  entityId: 'post-1',
  id: 'sub',
  kind: 'subscribe',
  select: ['title'],
  type: 'Post',
};
const renamePost = {
  id: 'rename',
  input: { id: 'post-1', title: 'Two' },
  kind: 'mutation',
  name: 'post.rename',
  select: ['title'],
};

test('an unexpected error reaches the browser only as the generic message', async () => {
  const error = new Error('Connection to db.internal refused.');
  const { send } = setup({ byIds: error, mutation: error });

  expect(await send(readPost)).toEqual({
    results: [{ error: generic, id: 'read', ok: false }],
    status: 200,
  });
  expect(await send(renamePost)).toEqual({
    results: [{ error: generic, id: 'rename', ok: false }],
    status: 200,
  });
});

test('errors the app made public keep their code and message and are not reported', async () => {
  const { onError, send } = setup({
    byIds: new FateRequestError('FORBIDDEN', 'Members only.'),
    summary: new FateFieldError('NEEDS_CONNECTION', 'Connect your account.'),
  });

  expect(await send(readPost, { ...listPosts, select: ['summary'] })).toMatchObject({
    results: [
      { error: { code: 'FORBIDDEN', message: 'Members only.' }, ok: false },
      { fieldErrors: [{ code: 'NEEDS_CONNECTION', message: 'Connect your account.' }], ok: false },
    ],
  });
  expect(onError).not.toHaveBeenCalled();
});

test('reports the original error for each operation sharing a failed source read', async () => {
  const error = new Error('Database unavailable.');
  const { byIds, onError, send } = setup({ byIds: error });

  expect(await send(readPost, { ...readPost, id: 'other' })).toMatchObject({
    results: [{ error: generic }, { error: generic }],
  });
  expect(byIds).toHaveBeenCalledOnce();
  expect(onError).toHaveBeenCalledTimes(2);
  for (const [reported, failure] of onError.mock.calls) {
    expect(reported).toBe(error);
    expect(failure).toEqual({ kind: 'byId', name: 'Post' });
  }
});

test('reports only the operation that failed in a batch', async () => {
  const error = new Error('Database unavailable.');
  const { onError, send } = setup({ connection: error });

  expect(await send(readPost, listPosts)).toMatchObject({
    results: [
      { id: 'read', ok: true },
      { error: generic, id: 'list' },
    ],
  });
  expect(onError.mock.calls).toEqual([[error, { kind: 'list', name: 'posts' }]]);
});

test('reports the original error when a mutation throws', async () => {
  const error = new Error('Write failed.');
  const { onError, send } = setup({ mutation: error });

  expect(await send(renamePost)).toMatchObject({ results: [{ error: generic }] });
  expect(onError.mock.calls).toEqual([[error, { kind: 'mutation', name: 'post.rename' }]]);
});

test('reports the original error and path when a field fails', async () => {
  const error = new Error('Summary service unavailable.');
  const { onError, send } = setup({ summary: error });

  expect(await send({ ...readPost, select: ['title', 'summary'] })).toMatchObject({
    results: [
      {
        data: [{ summary: null, title: 'One' }],
        fieldErrors: [{ ...generic, path: [0, 'summary'] }],
      },
    ],
  });
  expect(onError.mock.calls).toEqual([[error, { field: 'summary', kind: 'byId', name: 'Post' }]]);
});

test('reports a request that fails before any operation runs', async () => {
  const error = new Error('Session store unavailable.');
  const { onError, send } = setup({ context: error });

  expect(await send(readPost)).toEqual({
    results: [{ error: generic, id: 'request', ok: false }],
    status: 500,
  });
  expect(onError.mock.calls).toEqual([[error, { kind: 'request' }]]);
});

test('reports the original error when a live update fails', async () => {
  const error = new Error('Database unavailable.');
  const { live, onError, server } = setup({ byIds: error });
  const { control, reader } = await openLiveStream(server);
  try {
    await control([subscribe]);
    live.update('Post', 'post-1');

    const message = new TextDecoder().decode((await reader.read()).value);
    expect(message).toContain(generic.message);
    expect(onError.mock.calls).toEqual([[error, { kind: 'subscribe', name: 'Post' }]]);
  } finally {
    await reader.cancel();
  }
});

test('leaves argument values, inputs and record IDs out of the description', async () => {
  const error = new Error('Database unavailable.');
  const { onError, send } = setup({ byIds: error, connection: error, mutation: error });

  for (const operation of [
    { ...readPost, ids: ['private-id'], selectionArgs: { title: { locale: 'private-arg' } } },
    { ...listPosts, args: { search: 'private-arg' } },
    { ...renamePost, input: { id: 'private-id', title: 'private-input' } },
  ]) {
    expect(await send(operation)).toMatchObject({ results: [{ error: generic }] });
  }

  expect(onError.mock.calls.map(([, failure]) => failure)).toStrictEqual([
    { kind: 'byId', name: 'Post' },
    { kind: 'list', name: 'posts' },
    { kind: 'mutation', name: 'post.rename' },
  ]);
});

test('sends the same response when onError throws, rejects or stays pending', async () => {
  const { onError, send } = setup({ byIds: new Error('Database unavailable.') });
  const pending = Promise.withResolvers<void>();
  onError
    .mockImplementationOnce(() => {
      throw new Error('Reporter failed.');
    })
    .mockRejectedValueOnce(new Error('Reporter failed.'))
    .mockReturnValueOnce(pending.promise);

  const response = { results: [{ error: generic, id: 'read', ok: false }], status: 200 };
  expect(await send(readPost)).toEqual(response);
  expect(await send(readPost)).toEqual(response);
  expect(await send(readPost)).toEqual(response);
  pending.resolve();
  expect(onError).toHaveBeenCalledTimes(3);
});

test('reports a live registration error without exposing it to the subscriber', async () => {
  const error = new Error('Registration failed.');
  const { onError, server } = setup(
    {},
    {
      ...createLiveEventBus(),
      listen() {
        throw error;
      },
    },
  );
  const { control, reader } = await openLiveStream(server);
  try {
    expect(await (await control([subscribe])).json()).toMatchObject({
      results: [{ error: generic, ok: false }],
    });
    expect(onError.mock.calls).toEqual([[error, { kind: 'subscribe', name: 'Post' }]]);
  } finally {
    await reader.cancel();
  }
});

test('reports a failed live list stream with its procedure name', async () => {
  const error = new Error('Bus unavailable.');
  const { listenConnection: _listen, ...bus } = createLiveEventBus();
  const { onError, server } = setup(
    {},
    {
      ...bus,
      subscribeConnection() {
        throw error;
      },
    },
  );
  const { control, reader } = await openLiveStream(server);
  try {
    await control([
      {
        id: 'sub',
        kind: 'subscribeConnection',
        procedure: 'posts',
        select: ['title'],
        type: 'Post',
      },
    ]);
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(generic.message);
    expect(onError.mock.calls).toEqual([[error, { kind: 'subscribeConnection', name: 'posts' }]]);
  } finally {
    await reader.cancel();
  }
});

test('reports a thrown live policy error once and distinguishes it from a refusal', async () => {
  const error = new Error('Access check failed.');
  const authorize = vi
    .fn(() => false)
    .mockImplementationOnce(() => {
      throw error;
    });
  const { onError, server } = setup({}, createLiveEventBus(), authorize);
  const { control, reader } = await openLiveStream(server);
  try {
    const response = await control([subscribe, { ...subscribe, id: 'second' }]);
    const refused = { error: { code: 'FORBIDDEN', message: 'Live subscription refused.' } };
    expect(await response.json()).toMatchObject({ results: [{ error: generic }, refused] });
    expect(onError.mock.calls).toEqual([[error, { kind: 'subscribe', name: 'Post' }]]);
  } finally {
    await reader.cancel();
  }
});

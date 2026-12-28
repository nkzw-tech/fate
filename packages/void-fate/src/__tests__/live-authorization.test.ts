import { createClient, createHTTPTransport, view } from '@nkzw/fate';
import {
  createFateServer,
  dataView,
  FateRequestError,
  list,
  liveConnectionTopic,
  liveEntityTopic,
  liveGlobalConnectionTopic,
} from '@nkzw/fate/server';
import { expect, test, vi } from 'vite-plus/test';
import { defineLiveStream } from 'void/live';
import { connectLiveStream } from 'void/live/client';
import {
  createVoidFateLive,
  createVoidFateSubscriptionHandler,
  defineVoidFateLiveRoute,
} from '../server.ts';

const user = dataView<{ id: string }>('User')({ id: true });
const setup = (protect = true, id = 'test-policy') => {
  const context = vi.fn(
    ({ adapterContext, request }: { adapterContext?: unknown; request: Request }) => ({
      adapterContext,
      viewer: request.headers.get('viewer'),
    }),
  );
  const { live } = createVoidFateLive();
  const source = { id: 'id', view: user };
  const onError = vi.fn();
  const byIds = vi.fn(async () => [{ id: 'alice' }]);
  const server = createFateServer({
    context,
    live: protect
      ? {
          authorize: ({ canRead, ctx, topic }) => {
            if (topic.kind === 'entity' && topic.id === 'unavailable') {
              throw new Error('private detail');
            }
            return topic.kind === 'entity'
              ? topic.id === ctx.viewer && canRead()
              : topic.kind === 'connection' && topic.args.viewer === ctx.viewer;
          },
          bus: live,
        }
      : live,
    onError,
    roots: { users: list(user) },
    sources: { getSource: () => source, registry: new Map([[source, { byIds }]]) },
  });
  const onSubscribe = createVoidFateSubscriptionHandler(server);
  const stream = defineLiveStream({
    allowAnonymousControl: true,
    id: protect ? id : 'test-unconfigured',
    onSubscribe,
  });
  const route = defineVoidFateLiveRoute(stream);
  const registered: Array<string> = [];
  const binding = {
    get: () => ({
      fetch: (_url: string, init: RequestInit) => {
        const { connectionId, operations } = JSON.parse(String(init.body));
        return Response.json({
          accepted: true,
          connectionId,
          results: operations.map(
            ({ id, kind, topic }: { id: string; kind: string; topic: string }) => {
              registered.push(topic);
              return { id, kind, ok: true };
            },
          ),
        });
      },
    }),
    idFromName: (name: string) => name,
  };
  const control = async (raw: Request) => {
    const adapterContext = { env: {}, req: { raw } } as Parameters<typeof route.POST>[0];
    Object.assign(adapterContext.env, { VOID_LIVE: binding });
    const response = (await route.POST(adapterContext)) as Response;
    return { adapterContext, response };
  };
  const post = async (viewer: string, topics: Array<string>) => {
    const raw = new Request('https://example.com/fate-live', {
      body: JSON.stringify({
        connectionId: 'test-live-connection',
        operations: topics.map((topic, index) => ({ id: String(index), kind: 'subscribe', topic })),
      }),
      headers: { 'content-type': 'application/json', viewer },
      method: 'POST',
    });
    const { adapterContext, response } = await control(raw);
    const { results } = (await response.json()) as {
      results: Array<{ error?: { code: string; message: string }; ok: boolean }>;
    };
    return { adapterContext, results };
  };
  return { byIds, context, control, onError, onSubscribe, post, registered };
};

test('Void registers only authorized topics and rechecks a new control request', async () => {
  const { context, post, registered } = setup();
  const own = liveEntityTopic('User', 'alice');
  const scoped = liveConnectionTopic('users', { viewer: 'alice' });
  const { adapterContext, results } = await post('alice', [
    own,
    liveEntityTopic('User', 'bob'),
    scoped,
    liveGlobalConnectionTopic('users'),
    'invalid',
    liveEntityTopic('User', 'unavailable'),
  ]);
  expect(registered).toEqual([own, scoped]);
  expect(results.map(({ ok }) => ok)).toEqual([true, false, true, false, false, false]);
  for (const result of results.slice(0, -1).filter(({ ok }) => !ok)) {
    expect(result.error?.code).toBe('FORBIDDEN');
  }
  expect(['BAD_REQUEST', 'INTERNAL_ERROR']).toContain(results.at(-1)?.error?.code);
  expect(results.at(-1)?.error?.message).not.toContain('private detail');
  expect(context).toHaveBeenCalledOnce();
  expect(context.mock.calls[0][0].adapterContext).toBe(adapterContext);
  expect((await post('bob', [own])).results[0].ok).toBe(false);
  expect(context).toHaveBeenCalledTimes(2);
  expect(registered).toEqual([own, scoped]);
});

test.each([
  ['context', 503],
  ['policy', 503],
  ['source', 503],
  ['denied', 403],
] as const)(
  'the Void subscription hook redacts %s failures and returns %i',
  async (failure, status) => {
    const { byIds, context, onError, onSubscribe } = setup(true, 'test-' + failure);
    if (failure === 'context' || failure === 'denied') {
      context.mockImplementationOnce(() => {
        if (failure === 'denied') {
          throw new FateRequestError('FORBIDDEN', 'private detail');
        }
        throw new Error('private detail');
      });
    } else if (failure === 'source') {
      byIds.mockRejectedValueOnce(new Error('private detail'));
    }
    const response = await onSubscribe({
      connection: { id: 'test-live-connection' },
      env: {} as Parameters<typeof onSubscribe>[0]['env'],
      owner: null,
      request: new Request('https://example.com/fate-live', {
        headers: { viewer: 'alice' },
        method: 'POST',
      }),
      subscription: { id: '0' },
      topic: liveEntityTopic('User', failure === 'policy' ? 'unavailable' : 'alice'),
      user: null,
    });
    expect(response?.status).toBe(status);
    expect(await response?.text()).not.toContain('private detail');
    expect(onError).toHaveBeenCalledTimes(status === 503 ? 1 : 0);
  },
);

test('installing the Void guard without a policy fails closed', async () => {
  const { post, registered } = setup(false);
  const { results } = await post('alice', [liveEntityTopic('User', 'alice')]);
  expect(results[0].error?.code).toBe('FORBIDDEN');
  expect(registered).toEqual([]);
});

test('denied readers can retry and a scoped list needs no broadcast permission', async () => {
  const { control, registered } = setup(true, 'test-retry');
  const UserView = view<{ __typename: 'User'; id: string; name: string }>()({ name: true });
  let viewer = 'bob';
  const onLiveError = vi.fn();
  const client = createClient({
    onLiveError,
    roots: {},
    transport: createHTTPTransport({
      eventSource: class extends EventTarget {
        constructor() {
          super();
          queueMicrotask(() => {
            this.dispatchEvent(new Event('open'));
            this.dispatchEvent(
              new MessageEvent('ready', {
                data: JSON.stringify({ maxOperationsPerControlRequest: 100 }),
              }),
            );
          });
        }
        close() {}
      },
      fetch: async (url, init) => {
        const { response } = await control(
          new Request(url, { ...init, headers: { 'content-type': 'application/json', viewer } }),
        );
        return response;
      },
      live: (url, options) => connectLiveStream(new URL(url), options),
      url: 'https://example.com/fate',
    }),
    types: [{ type: 'User' }],
  });
  const watch = () => client.subscribeLiveView(UserView, client.ref('User', 'alice', UserView));
  const list = () =>
    client.subscribeLiveListView(UserView, {
      args: { viewer: 'alice' },
      field: 'users',
      key: 'users',
      owner: 'users',
      procedure: 'users',
      root: true,
      type: 'User',
    });
  const denied = [watch(), list()];
  await vi.waitFor(() => expect(onLiveError).toHaveBeenCalledTimes(2));
  expect(registered).toEqual([]);
  viewer = 'alice';
  const accepted = [watch(), list()];
  await vi.waitFor(() =>
    expect(registered).toEqual([
      liveEntityTopic('User', 'alice'),
      liveConnectionTopic('users', { viewer }),
    ]),
  );
  for (const dispose of denied) {
    dispose();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(registered).toHaveLength(2);
  expect(onLiveError).toHaveBeenCalledTimes(2);
  for (const dispose of accepted) {
    dispose();
  }
});

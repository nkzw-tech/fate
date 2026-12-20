import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { dataView, list } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { openLiveStream } from './fixtures/live.ts';

const entity = { entityId: '1', id: 's', kind: 'subscribe', select: ['title'], type: 'Post' };
const posts = {
  id: 'l',
  kind: 'subscribeConnection',
  procedure: 'posts',
  select: ['title'],
  type: 'Post',
};
const request = () => new Request('http://local/fate/live');

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function setup(withSignal = true) {
  const view = dataView<{ id: string; title: string }>('Post')({ id: true, title: true });
  const source = { id: 'id', view };
  const bus = createLiveEventBus();
  const controller = new AbortController();
  const session = {
    expiresAt: Date.now() + 30_000,
    key: 'initial',
    signal: withSignal ? controller.signal : undefined,
  };
  const context = vi.fn(async ({ request }: { request: Request }) => ({
    method: request.method,
    session: { ...session },
  }));
  const authorize = vi.fn(async () => true);
  const byIds = vi.fn(async () => [{ id: '1', title: 'Test' }]);
  const server = createFateServer({
    context,
    live: {
      authorize,
      bus,
      maxConnections: 1,
      session: ({ ctx }) => (ctx.session.key ? ctx.session : null),
    },
    roots: { posts: list(view) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([[source, { byIds }]]),
    },
  });
  return { authorize, bus, byIds, context, controller, server, session };
}

test('native controls use one fresh context per batch and events keep the stream context', async () => {
  const { authorize, bus, byIds, context, server } = setup();
  const { control, reader } = await openLiveStream(server);
  try {
    expect(await (await control([entity, posts])).json()).toMatchObject({
      results: [{ ok: true }, { ok: true }],
    });
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ ctx: expect.objectContaining({ method: 'POST' }) }),
    );
    bus.update('Post', '1');
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('Test');
    bus.connection('posts').appendNode('Post', '1');
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('Test');
    expect(byIds).toHaveBeenCalledTimes(2);
    expect(byIds).toHaveBeenCalledWith(
      expect.objectContaining({ ctx: expect.objectContaining({ method: 'GET' }) }),
    );
    expect(context).toHaveBeenCalledTimes(2);
    expect(authorize).toHaveBeenCalledTimes(3);
  } finally {
    await reader.cancel();
  }
});

test('missing, expired, invalid and revoked sessions cannot open streams', async () => {
  const { controller, server, session } = setup();
  for (const expiresAt of [Date.now(), Number.NaN, Infinity]) {
    session.expiresAt = expiresAt;
    expect((await server.handleLiveRequest(request())).status).toBe(401);
  }
  session.expiresAt = Date.now() + 10_000;
  session.key = '';
  expect((await server.handleLiveRequest(request())).status).toBe(401);
  session.key = 'new';
  controller.abort();
  expect((await server.handleLiveRequest(request())).status).toBe(401);
  // @ts-expect-error Untyped session callbacks must supply a real AbortSignal.
  session.signal = {};
  expect((await server.handleLiveRequest(request())).status).toBe(401);
  expect(vi.getTimerCount()).toBe(0);
});

test('a different session cannot change the subscriptions on an existing stream', async () => {
  const { authorize, bus, server, session } = setup();
  const { control, reader } = await openLiveStream(server);
  try {
    await control([entity]);
    session.key = 'other';
    expect((await control([{ id: 's', kind: 'unsubscribe' }, posts])).status).toBe(401);
    expect(authorize).toHaveBeenCalledTimes(1);
    bus.update('Post', '1');
    expect((await reader.read()).done).toBe(false);
  } finally {
    await reader.cancel();
  }
});

test('idle streams use one heartbeat timer and controls cannot extend the original deadline', async () => {
  const { server, session } = setup(false);
  const { control, reader } = await openLiveStream(server);
  session.expiresAt += 30_000;
  await control([entity]);
  await vi.advanceTimersByTimeAsync(25_000);
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('heartbeat');
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect((await reader.read()).done).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  const fresh = await openLiveStream(server);
  expect((await fresh.control([entity])).ok).toBe(true);
  await fresh.reader.cancel();
  expect(vi.getTimerCount()).toBe(0);
});

test('aborting the request also releases a stream bound to a long-lived session', async () => {
  const { controller, server, session } = setup();
  const client = new AbortController();
  session.expiresAt += 30 * 24 * 60 * 60 * 1000;
  const response = await server.handleLiveRequest(
    new Request(request(), { signal: client.signal }),
  );
  const reader = response.body!.getReader();
  await reader.read();
  await vi.advanceTimersByTimeAsync(25_000);
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('heartbeat');
  client.abort();
  expect((await reader.read()).done).toBe(true);
  expect(controller.signal.aborted).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test('the delivery deadline holds even while the timer is delayed', async () => {
  const { bus, server, session } = setup();
  const { control, reader } = await openLiveStream(server);
  await control([posts]);
  vi.setSystemTime(session.expiresAt);
  bus.connection('posts').invalidate();
  expect((await reader.read()).done).toBe(true);
});

test('revocation during a control check prevents registration', async () => {
  const { authorize, context, controller, server, session } = setup();
  const { control, reader } = await openLiveStream(server);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  context.mockImplementationOnce(async () => {
    started.resolve();
    await resume.promise;
    return { method: 'POST', session: { ...session, signal: new AbortController().signal } };
  });
  const pending = control([entity]);
  await started.promise;
  controller.abort();
  resume.resolve();
  expect((await pending).ok).toBe(false);
  expect(authorize).not.toHaveBeenCalled();
  expect((await reader.read()).done).toBe(true);
});

test('revocation discards queued and in-flight events and frees the stream slot', async () => {
  const { bus, byIds, controller, server, session } = setup();
  const { control, reader } = await openLiveStream(server);
  await control([entity, posts]);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  byIds.mockImplementationOnce(async () => {
    started.resolve();
    await resume.promise;
    return [{ id: '1', title: 'Late' }];
  });
  bus.update('Post', '1');
  await started.promise;
  bus.update('Post', '1');
  bus.connection('posts').appendNode('Post', '1');
  controller.abort();
  resume.resolve();
  expect((await reader.read()).done).toBe(true);
  expect(byIds).toHaveBeenCalledTimes(1);
  session.signal = new AbortController().signal;
  const fresh = await openLiveStream(server);
  await fresh.reader.cancel();
});

test.each(['shortened', 'expired', 'revoked'])(
  'a control retires the same session when its lifetime is %s',
  async (state) => {
    const { server, session } = setup();
    const { control, reader } = await openLiveStream(server);
    if (state === 'revoked') {
      session.signal = AbortSignal.abort();
    } else {
      session.expiresAt = Date.now() + (state === 'expired' ? 0 : 500);
    }
    expect((await control([entity])).status).toBe(401);
    expect((await reader.read()).done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test.each([entity, posts])(
  'expiry during authorization prevents $kind and reconnect recovery',
  async (operation) => {
    const { authorize, bus, server, session } = setup();
    const { control, reader } = await openLiveStream(server);
    const listen = vi.spyOn(bus, 'listen');
    const listenList = vi.spyOn(bus, 'listenConnection');
    authorize.mockImplementationOnce(async () => {
      vi.setSystemTime(session.expiresAt);
      return true;
    });
    expect(await (await control([{ ...operation, resume: true }])).json()).toMatchObject({
      results: [{ error: { code: 'UNAUTHORIZED' }, ok: false }],
    });
    expect(listen).not.toHaveBeenCalled();
    expect(listenList).not.toHaveBeenCalled();
    expect((await reader.read()).done).toBe(true);
  },
);

test('session options on a bare event bus are never silently ignored', () => {
  expect(() =>
    createFateServer({
      // @ts-expect-error Session options belong alongside the bus.
      live: { ...createLiveEventBus(), session: () => null },
      roots: {},
      sources: { getSource: vi.fn(), registry: createSourceRegistry([]) },
    }),
  ).toThrow(/session/);
});

test('revocation during a reconnect batch cancels recovery for the whole stream', async () => {
  const { authorize, bus, controller, server } = setup();
  const { control, reader } = await openLiveStream(server);
  const attached = Promise.withResolvers<void>();
  const listen = bus.listen!;
  vi.spyOn(bus, 'listen').mockImplementation((...args) => {
    attached.resolve();
    return listen(...args);
  });
  authorize.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
    await attached.promise;
    controller.abort();
    return true;
  });
  const response = await control([
    { ...entity, resume: true },
    { ...posts, resume: true },
  ]);
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({
    results: [{ error: { code: 'UNAUTHORIZED' }, id: 'live', ok: false }],
  });
  expect((await reader.read()).done).toBe(true);
});

test('an unsubscribe during session setup wins over the pending subscription', async () => {
  const { bus, byIds, context, server, session } = setup();
  const { control, reader } = await openLiveStream(server);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  context.mockImplementationOnce(async () => {
    started.resolve();
    await resume.promise;
    return { method: 'POST', session };
  });
  try {
    const subscribe = control([entity]);
    await started.promise;
    const cancel = control([{ id: entity.id, kind: 'unsubscribe' }]);
    await vi.advanceTimersByTimeAsync(0);
    resume.resolve();
    expect((await subscribe).ok).toBe(true);
    expect((await cancel).ok).toBe(true);
    bus.update('Post', '1');
    await vi.advanceTimersByTimeAsync(0);
    expect(byIds).not.toHaveBeenCalled();
  } finally {
    await reader.cancel();
  }
});

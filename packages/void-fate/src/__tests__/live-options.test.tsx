/**
 * @vitest-environment happy-dom
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FateClient as FateClientType, view } from '@nkzw/fate';
import { createClientSource, type VoidClientOptions } from '@nkzw/fate/codegen';
import { createFateServer, createLiveEventBus, dataView, list } from '@nkzw/fate/server';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useFateClient } from 'react-fate';
import { afterAll, expect, test, vi } from 'vite-plus/test';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type PostRow = { id: string; title: string };
type Post = PostRow & { __typename: 'Post' };

const live = vi.hoisted(() => ({ generatedClient: '' }));

// The client the fate Vite plugin generates for a Void app with live views.
vi.mock('react-fate/client', () => import(/* @vite-ignore */ live.generatedClient));

const postDataView = dataView<PostRow>('Post')({ id: true, title: true });
const Root = { posts: list(postDataView) };
const fateServer = createFateServer({
  live: createLiveEventBus(),
  roots: Root,
  sources: { getSource: () => ({ id: 'id', view: postDataView }), registry: new Map() },
});
await mkdir(path.join(import.meta.dirname, '.fate'), { recursive: true });
const generatedDir = await mkdtemp(path.join(import.meta.dirname, '.fate/live-options-'));
live.generatedClient = path.join(generatedDir, 'client.ts');
// The client imports the server module only during SSR without `fetch`.
await writeFile(path.join(generatedDir, 'server.ts'), 'export {};');
await writeFile(
  live.generatedClient,
  createClientSource({
    clientModule: 'react-fate',
    moduleExports: { fateServer, postDataView, Root },
    moduleName: '@org/server/fate.ts',
    runtimeModuleName: './server.ts',
    transport: 'void',
  }),
);

const { VoidFateClient } = await import('../react.tsx');
const {
  createFateClient,
}: {
  createFateClient: (options: VoidClientOptions) => FateClientType<any, any>;
} = await import(/* @vite-ignore */ live.generatedClient);

afterAll(() => rm(generatedDir, { force: true, recursive: true }));

const PostView = view<Post>()({ title: true });
class TestEventSource extends EventTarget {
  static current: TestEventSource;
  constructor(
    _url: string,
    readonly options?: { withCredentials?: boolean },
  ) {
    super();
    TestEventSource.current = this;
  }
  close = vi.fn();
}

const options = {
  eventSource: TestEventSource,
  fetch: async (_input, init) => {
    const { connectionId, operations } = JSON.parse(String(init?.body));
    return Response.json({
      accepted: true,
      connectionId,
      results: operations.map(({ id, kind, topic }: { id: string; kind: string; topic: string }) =>
        topic === 'entity:Post:private'
          ? { error: { code: 'FORBIDDEN', message: 'Refused' }, id, kind, ok: false }
          : { id, kind, ok: true },
      ),
    });
  },
  releaseHiddenAfter: 5000,
} satisfies VoidClientOptions;

test('the generated Void client honors the hidden tab timeout and reports connection changes', async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  const states: Array<string> = [];
  const client = createFateClient({ ...options, onLiveStatus: ({ state }) => states.push(state) });
  try {
    const unsubscribe = client.subscribeLiveView(
      PostView,
      client.ref<Post>('Post', 'post-1', PostView),
    );
    const source = TestEventSource.current;
    expect(source.options?.withCredentials).toBe(true);
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(4999);
    expect(source.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(source.close).toHaveBeenCalledOnce();
    unsubscribe();
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual(['connecting', 'paused', 'closed']);
  } finally {
    client.closeLiveSubscriptions();
    visibility.mockRestore();
    vi.useRealTimers();
  }
});

test('VoidFateClient keeps the shared stream when callbacks change or a topic is refused', async () => {
  let client: FateClientType<any, any>;
  const Capture = () => {
    client = useFateClient();
    return null;
  };
  const root = createRoot(document.createElement('div'));
  const onLiveError = vi.fn();
  const first = vi.fn();
  const next = vi.fn();
  const render = (releaseHiddenAfter: number | false, onLiveStatus = first) =>
    act(() => {
      root.render(
        <VoidFateClient
          {...options}
          onLiveError={onLiveError}
          onLiveStatus={onLiveStatus}
          releaseHiddenAfter={releaseHiddenAfter}
        >
          <Capture />
        </VoidFateClient>,
      );
    });
  try {
    render(0);
    const initial = client!;
    expect(first).not.toHaveBeenCalled();
    const unsubscribe = initial.subscribeLiveView(
      PostView,
      initial.ref<Post>('Post', 'post-1', PostView),
    );
    expect(first.mock.calls).toEqual([[{ state: 'connecting' }]]);
    const source = TestEventSource.current;
    render(0, next);
    expect(client!).toBe(initial);
    initial.subscribeLiveView(PostView, initial.ref<Post>('Post', 'private', PostView));
    source.dispatchEvent(
      new MessageEvent('ready', { data: JSON.stringify({ maxOperationsPerControlRequest: 100 }) }),
    );
    await vi.waitFor(() =>
      expect(onLiveError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: 'FORBIDDEN' }),
      ),
    );
    expect(next.mock.calls).toEqual([[{ state: 'open' }]]);
    source.dispatchEvent(new Event('error'));
    expect(next).toHaveBeenLastCalledWith({ retryAt: expect.any(Number), state: 'retrying' });
    unsubscribe();
    await vi.waitFor(() => expect(next).toHaveBeenLastCalledWith({ state: 'closed' }));
    expect(next).toHaveBeenCalledTimes(3);
    expect(first).toHaveBeenCalledTimes(1);
    render(false);
    expect(client!).not.toBe(initial);
    const stop = client!.subscribeLiveView(PostView, client!.ref<Post>('Post', 'post-1', PostView));
    expect(TestEventSource.current).not.toBe(source);
    stop();
  } finally {
    act(() => root.unmount());
  }
});

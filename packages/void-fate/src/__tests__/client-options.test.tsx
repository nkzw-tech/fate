/**
 * @vitest-environment happy-dom
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FateClient as FateClientType, type MutationDefinition, view } from '@nkzw/fate';
import { createClientSource, type VoidClientOptions } from '@nkzw/fate/codegen';
import { createFateServer, createLiveEventBus, dataView, list } from '@nkzw/fate/server';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useFateClient } from 'react-fate';
import { afterAll, expect, test, vi } from 'vite-plus/test';
import { createVoidFateLive, defineVoidFateRoute } from '../server.ts';
import { memoryStorage } from './memoryStorage.ts';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type PostRow = { id: string; title: string };
type Post = PostRow & { __typename: 'Post' };

type Mutations = Record<'edit' | 'publish', MutationDefinition<Post, { id: string }, Post>>;

// The runtime-generated fixture below normally provides this augmentation.
declare module 'react-fate/client' {
  interface ClientMutations {
    edit: Mutations['edit'];
    publish: Mutations['publish'];
  }
}

const live = vi.hoisted(() => ({ generatedClient: '' }));

// The client the fate Vite plugin generates for a Void app with live views.
vi.mock('react-fate/client', () => import(/* @vite-ignore */ live.generatedClient));

const postDataView = dataView<PostRow>('Post')({ id: true, title: true });
const Root = { featured: postDataView, posts: list(postDataView), viewer: postDataView };
const fateServer = createFateServer({
  live: createLiveEventBus(),
  mutations: {
    edit: { resolve: () => ({ id: '1', title: 'Edited' }), type: 'Post' },
    publish: { resolve: () => ({ id: '1', title: 'Published' }), type: 'Post' },
  },
  queries: {
    featured: { resolve: () => ({ id: '2', title: 'Featured' }) },
    viewer: { resolve: () => ({ id: '1', title: 'Saved' }) },
  },
  roots: Root,
  sources: { getSource: () => ({ id: 'id', view: postDataView }), registry: new Map() },
  streaming: true,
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

test.each([
  { durableMutations: [] },
  { durableMutations: ['edit'] },
  { durableMutations: undefined },
] as const)(
  'VoidFateClient selects durable server mutations with $durableMutations',
  async ({ durableMutations }) => {
    const storage = memoryStorage();
    const sent: Array<string> = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      for (const op of JSON.parse(String(init?.body)).operations) {
        sent.push(op.mutation ? 'durable' : 'immediate');
      }
      return fateServer.handleRequest(new Request(input, init));
    };
    let client: FateClientType<any, Mutations>;
    const Capture = () => {
      client = useFateClient<any>();
      return null;
    };
    const root = createRoot(document.createElement('div'));
    const render = () =>
      act(async () =>
        root.render(
          <VoidFateClient
            durableMutations={durableMutations?.slice()}
            fetch={fetch}
            persistence={{ storage }}
            url="http://localhost/fate"
            userId="user"
          >
            <Capture />
          </VoidFateClient>,
        ),
      );
    try {
      await render();
      const initial = client!;
      await render();
      expect(client!).toBe(initial);
      for (const name of ['publish', 'edit'] as const) {
        const durable = !durableMutations || durableMutations.some((key) => key === name);
        const call = client!.mutations[name]({ input: { id: '1' }, view: PostView });
        if (durable) {
          await call.locallyPersisted;
          expect((await call).error).toMatchObject({ code: 'BAD_REQUEST' });
        } else {
          await expect(call.locallyPersisted).rejects.toThrow(/not persisted/);
          expect((await call).result?.id).toBe('1');
        }
        expect(sent.at(-1)).toBe(durable ? 'durable' : 'immediate');
      }
      expect(sent).toHaveLength(2);
    } finally {
      await act(async () => root.unmount());
    }
  },
);

test('VoidFateClient forwards requestMode and preserves the client for equivalent inline modes', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) =>
    fateServer.handleRequest(new Request(input, init)),
  );
  let client: FateClientType<any, any>;
  const Capture = () => {
    client = useFateClient();
    return null;
  };
  const root = createRoot(document.createElement('div'));
  const render = (staleAfter: number) =>
    act(() => {
      root.render(
        <VoidFateClient fetch={fetch} requestMode={{ staleAfter }}>
          <Capture />
        </VoidFateClient>,
      );
    });
  try {
    render(0);
    const initial = client!;
    const request = { viewer: { view: PostView } };
    await initial.request(request);
    render(0);
    expect(client!).toBe(initial);
    const read = initial.request(request);
    await read;
    await read.revalidation;
    expect(fetch).toHaveBeenCalledTimes(2);
    render(60_000);
    expect(client!.requestMode).toEqual({ staleAfter: 60_000 });
  } finally {
    act(() => root.unmount());
  }
});

test('VoidFateClient negotiates streaming through the generated client and Void route', async () => {
  const route = defineVoidFateRoute(fateServer, createVoidFateLive(), {
    stream: {
      connect: async () => new Response(null),
      control: async () => new Response(null),
      withEnv: () => ({ publish: async () => {} }),
    },
  });
  const types: Array<string | null> = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = (await route.POST({
      env: {},
      req: { raw: new Request(input, init) },
    } as Parameters<typeof route.POST>[0])) as Response;
    types.push(response.headers.get('content-type'));
    return response;
  };
  let client: FateClientType<any, any>;
  const Capture = () => {
    client = useFateClient();
    return null;
  };
  const root = createRoot(document.createElement('div'));
  try {
    for (const streaming of [false, true]) {
      act(() => {
        root.render(
          <VoidFateClient batchAcrossTasks fetch={fetch} streaming={streaming}>
            <Capture />
          </VoidFateClient>,
        );
      });
      const viewer = client!.request({ viewer: { view: PostView } });
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      const featured = client!.request({ featured: { view: PostView } });
      await Promise.all([viewer, featured]);
    }
    expect(types).toEqual([
      'application/json; charset=utf-8',
      'application/x-ndjson; charset=utf-8',
    ]);
  } finally {
    act(() => root.unmount());
  }
});

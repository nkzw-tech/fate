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
import type { ConnectLiveStreamOptions } from 'void/live/client';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type PostRow = { id: string; title: string };
type Post = PostRow & { __typename: 'Post' };

// Void's live stream client, recording how fate connects and subscribes.
const live = vi.hoisted(() => ({
  connect: vi.fn<(url: URL, options: ConnectLiveStreamOptions) => void>(),
  generatedClient: '',
}));

vi.mock('void/live/client', () => ({
  connectLiveStream: (url: URL, options: ConnectLiveStreamOptions) => {
    live.connect(url, options);
    return {
      close() {},
      connectionId: 'connection-1',
      async subscribe() {
        return async () => {};
      },
    };
  },
}));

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
class TestEventSource {
  addEventListener() {}
  close() {}
}

const options = {
  eventSource: TestEventSource,
  fetch,
  releaseHiddenAfter: 5000,
} satisfies VoidClientOptions;

const checkLiveOptions = (client: FateClientType<any, any>, releaseHiddenAfter: number | false) => {
  const unsubscribe = client.subscribeLiveView(
    PostView,
    client.ref<Post>('Post', 'post-1', PostView),
  );
  try {
    expect(live.connect.mock.calls.at(-1)?.[1]).toMatchObject({
      eventSource: TestEventSource,
      releaseHiddenAfter,
      withCredentials: true,
    });
  } finally {
    unsubscribe();
  }
};

test('the generated Void client forwards live options', () => {
  checkLiveOptions(createFateClient(options), 5000);
});

test('VoidFateClient forwards live options and recreates the client only when they change', () => {
  let client: FateClientType<any, any>;
  const Capture = () => {
    client = useFateClient();
    return null;
  };
  const root = createRoot(document.createElement('div'));
  const render = (releaseHiddenAfter: number | false) =>
    act(() => {
      root.render(
        <VoidFateClient {...options} releaseHiddenAfter={releaseHiddenAfter}>
          <Capture />
        </VoidFateClient>,
      );
    });
  try {
    render(0);
    const initial = client!;
    checkLiveOptions(initial, 0);
    render(0);
    expect(client!).toBe(initial);
    render(false);
    expect(client!).not.toBe(initial);
    checkLiveOptions(client!, false);
  } finally {
    act(() => root.unmount());
  }
});

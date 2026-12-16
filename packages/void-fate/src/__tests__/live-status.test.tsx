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
import { afterAll, afterEach, expect, test, vi } from 'vite-plus/test';
import {
  type ConnectLiveStreamOptions,
  type LiveSubscribeOptions,
  LiveSubscriptionError,
  type LiveSubscriptionStatus,
} from 'void/live/client';
import type { VoidFateClientProps } from '../react.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

type PostRow = { id: string; title: string };
type Post = PostRow & { __typename: 'Post' };

// Void's live stream client, recording how fate connects and subscribes.
const live = vi.hoisted(() => ({
  connect: [] as Array<[url: URL, options: ConnectLiveStreamOptions]>,
  generatedClient: '',
  subscriptions: [] as Array<LiveSubscribeOptions>,
}));

vi.mock('void/live/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('void/live/client')>()),
  connectLiveStream: (url: URL, options: ConnectLiveStreamOptions) => {
    live.connect.push([url, options]);
    return {
      close() {},
      connectionId: 'connection-1',
      async subscribe(subscription: LiveSubscribeOptions) {
        live.subscriptions.push(subscription);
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
const generatedDir = await mkdtemp(path.join(import.meta.dirname, '.fate/live-status-'));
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

afterEach(() => {
  live.connect.length = 0;
  live.subscriptions.length = 0;
});

afterAll(() => rm(generatedDir, { force: true, recursive: true }));

const PostView = view<Post>()({ title: true });
const fetch = vi.fn(async () => Response.json({ results: [] }));

class TestEventSource {
  close() {}
  addEventListener() {}
  removeEventListener() {}
}

const render = (props: Omit<VoidFateClientProps, 'children'>) => {
  let client: FateClientType<any, any> | undefined;
  const Capture = () => {
    client = useFateClient();
    return null;
  };
  act(() => {
    createRoot(document.createElement('div')).render(
      <VoidFateClient {...props}>
        <Capture />
      </VoidFateClient>,
    );
  });
  return client!;
};

const watch = async (client: FateClientType<any, any>, id: string) => {
  const count = live.subscriptions.length;
  const unsubscribe = client.subscribeLiveView(PostView, client.ref<Post>('Post', id, PostView));
  await vi.waitFor(() => expect(live.subscriptions.length).toBeGreaterThan(count));
  return { subscription: live.subscriptions.at(-1)!, unsubscribe };
};

// What Void reports to each subscription.
const statusOf = (state: LiveSubscriptionStatus['state']): LiveSubscriptionStatus => {
  switch (state) {
    case 'live':
      return { missed: false, state };
    case 'retrying':
      return {
        error: new LiveSubscriptionError('CONNECTION_CLOSED', 'Network error'),
        retryAt: Date.now() + 1000,
        state,
      };
    case 'refused':
      return { error: new LiveSubscriptionError('FORBIDDEN', 'Live subscription refused.'), state };
    default:
      return { state };
  }
};

const report = (
  state: LiveSubscriptionStatus['state'],
  ...subscriptions: Array<LiveSubscribeOptions>
) =>
  act(async () => {
    for (const subscription of subscriptions) {
      subscription.onStatus?.(statusOf(state));
    }
    await new Promise<void>((resolve) => setTimeout(resolve));
  });

const statesOf = (onLiveStatus: ReturnType<typeof vi.fn>) =>
  onLiveStatus.mock.calls.map(([status]) => (status as { state: string }).state);

const releaseHiddenAfter = 5000;

test.fails.each([
  [
    'createFateClient',
    () =>
      createFateClient({
        // @ts-expect-error Remove this directive once fixed: the generated Void client has no `eventSource` or `releaseHiddenAfter` option yet.
        eventSource: TestEventSource,
        fetch,
        releaseHiddenAfter,
      }),
  ],
  [
    'VoidFateClient',
    () =>
      render({
        // @ts-expect-error Remove this directive once fixed: VoidFateClient has no `eventSource` or `releaseHiddenAfter` prop yet.
        eventSource: TestEventSource,
        fetch,
        releaseHiddenAfter,
      }),
  ],
])('%s passes eventSource and releaseHiddenAfter to Void live stream', async (_, create) => {
  await watch(create(), 'post-1');

  expect(live.connect).toHaveLength(1);
  expect(live.connect[0]![1]).toMatchObject({
    eventSource: TestEventSource,
    releaseHiddenAfter,
  });
});

test.fails('reports one status for the live connection that all subscriptions share', async () => {
  const onLiveStatus = vi.fn();
  // @ts-expect-error Remove this directive once fixed: VoidFateClient has no `onLiveStatus` prop yet.
  const client = render({ fetch, onLiveStatus });
  const { subscription: first } = await watch(client, 'post-1');
  const { subscription: second } = await watch(client, 'post-2');

  await report('connecting', first, second);
  await report('live', first);
  // The connection is already live.
  await report('live', second);
  // The tab was hidden for `releaseHiddenAfter`.
  await report('paused', first, second);
  // The tab is visible again, but the network is down.
  await report('retrying', first, second);
  await report('live', first, second);

  expect(statesOf(onLiveStatus)).toEqual(['connecting', 'live', 'paused', 'retrying', 'live']);
});

test.fails('reports idle once the last live subscription closes', async () => {
  const onLiveStatus = vi.fn();
  // @ts-expect-error Remove this directive once fixed: VoidFateClient has no `onLiveStatus` prop yet.
  const client = render({ fetch, onLiveStatus });
  const { subscription, unsubscribe } = await watch(client, 'post-1');

  await report('connecting', subscription);
  await report('live', subscription);
  await act(async () => {
    unsubscribe();
    await new Promise<void>((resolve) => setTimeout(resolve));
  });

  expect(statesOf(onLiveStatus)).toEqual(['connecting', 'live', 'idle']);
});

test.fails('keeps a refused subscription out of the connection status', async () => {
  const onLiveError = vi.fn();
  const onLiveStatus = vi.fn();
  // @ts-expect-error Remove this directive once fixed: VoidFateClient has no `onLiveStatus` prop yet.
  const client = render({ fetch, onLiveError, onLiveStatus });
  const { subscription: first } = await watch(client, 'post-1');
  const { subscription: second } = await watch(client, 'post-2');

  await report('connecting', first, second);
  await report('live', first);
  await report('refused', second);

  expect(onLiveError).toHaveBeenCalledWith(expect.objectContaining({ code: 'FORBIDDEN' }));
  expect(statesOf(onLiveStatus)).toEqual(['connecting', 'live']);
});

// Control: a refused subscription is already reported as an error.
test('reports a refused subscription through onLiveError', async () => {
  const onLiveError = vi.fn();
  const client = render({ fetch, onLiveError });
  const { subscription } = await watch(client, 'post-1');

  await report('connecting', subscription);
  await report('refused', subscription);

  expect(onLiveError).toHaveBeenCalledTimes(1);
  expect(onLiveError.mock.calls[0]![0]).toBeInstanceOf(Error);
  expect(onLiveError.mock.calls[0]![0]).toMatchObject({ code: 'FORBIDDEN' });
});

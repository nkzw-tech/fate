/**
 * @vitest-environment happy-dom
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FateClient as FateClientType, type RequestMode, view } from '@nkzw/fate';
import { createClientSource, type VoidClientOptions } from '@nkzw/fate/codegen';
import { createFateServer, dataView } from '@nkzw/fate/server';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useFateClient } from 'react-fate';
import { afterAll, expect, test, vi } from 'vite-plus/test';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

// A client-wide `requestMode` only helps a Void app if the generated client and
// `VoidFateClient` pass it to `createClient`. Both list their options
// explicitly today, so a new option is dropped unless they forward it.

type PostRow = { id: string; title: string };
type Post = PostRow & { __typename: 'Post' };

const generated = vi.hoisted(() => ({ client: '' }));

// The client the fate Vite plugin generates for a Void app.
vi.mock('react-fate/client', () => import(/* @vite-ignore */ generated.client));

const postDataView = dataView<PostRow>('Post')({ id: true, title: true });
const Root = { viewer: postDataView };
const fateServer = createFateServer({
  queries: { viewer: { resolve: () => ({ id: 'post-1', title: 'Saved' }) } },
  roots: Root,
  sources: { getSource: () => ({ id: 'id', view: postDataView }), registry: new Map() },
});
await mkdir(path.join(import.meta.dirname, '.fate'), { recursive: true });
const generatedDir = await mkdtemp(path.join(import.meta.dirname, '.fate/request-mode-'));
generated.client = path.join(generatedDir, 'client.ts');
// The client imports the server module only during SSR without `fetch`.
await writeFile(path.join(generatedDir, 'server.ts'), 'export {};');
await writeFile(
  generated.client,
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
} = await import(/* @vite-ignore */ generated.client);

afterAll(() => rm(generatedDir, { force: true, recursive: true }));

const PostView = view<Post>()({ id: true, title: true });
const request = { viewer: { view: PostView } };
// `{ staleAfter: 0 }` revalidates every complete cached read, so a second
// request reaches the server only if the client uses it.
const requestMode: RequestMode = { staleAfter: 0 };

const createFetch = () =>
  vi.fn<typeof fetch>(async (input, init) => fateServer.handleRequest(new Request(input, init)));

const requestTwice = async (client: FateClientType<any, any>) => {
  await client.request(request);
  const pending = client.request(request);
  await pending;
  await pending.revalidation;
};

test.fails('the generated Void client passes requestMode to createClient', async () => {
  const fetch = createFetch();
  // @ts-expect-error `requestMode` does not exist yet. Remove this directive once fixed.
  const client = createFateClient({ fetch, requestMode });
  await requestTwice(client);
  // Today the option is dropped, the second request is `cache-first`, and the
  // server is called once.
  expect(fetch).toHaveBeenCalledTimes(2);
});

test.fails('VoidFateClient passes requestMode to the generated client', async () => {
  const fetch = createFetch();
  let client: FateClientType<any, any>;
  const Capture = () => {
    client = useFateClient();
    return null;
  };
  const root = createRoot(document.createElement('div'));
  act(() => {
    root.render(
      // @ts-expect-error `requestMode` does not exist yet. Remove this directive once fixed.
      <VoidFateClient fetch={fetch} requestMode={requestMode}>
        <Capture />
      </VoidFateClient>,
    );
  });
  try {
    await requestTwice(client!);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
  }
});

test('control: the generated Void client honors a per-request mode today', async () => {
  const fetch = createFetch();
  const client = createFateClient({ fetch });
  await client.request(request);
  const pending = client.request(request, { mode: requestMode });
  await pending;
  await pending.revalidation;
  expect(fetch).toHaveBeenCalledTimes(2);
});

/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, createHTTPTransport, view } from '@nkzw/fate';
import { createFateServer, dataView, list } from '@nkzw/fate/server';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'vite-plus/test';
import { FateClient } from '../context.tsx';
// @ts-expect-error Proposed: `useRequestMeta(request)` returns `client.getRequestMeta(request)`.
import { useRequestMeta } from '../index.tsx';
import { useRequest } from '../useRequest.tsx';

// @ts-expect-error React 🤷‍♂️
global.IS_REACT_ACT_ENVIRONMENT = true;

type Post = { __typename: 'Post'; id: string; title: string };
type ServerContext = { needs?: Set<string> };
type OperationResult = Readonly<{ id: string; ok: boolean }>;

const PostView = view<Post>()({ id: true, title: true });
const serverView = dataView<Post>('Post')({ id: true, title: true });
const source = { id: 'id', view: serverView };

const server = createFateServer({
  context: (): ServerContext => ({}),
  roots: { posts: list(serverView) },
  // @ts-expect-error `runOperation` doesn't exist yet.
  runOperation: async ({
    ctx,
    run,
  }: {
    ctx: ServerContext;
    run: (ctx: ServerContext) => Promise<OperationResult>;
  }) => {
    const needs = new Set<string>();
    const result = await run({ ...ctx, needs });
    return { meta: needs.size ? { needs: [...needs] } : undefined, result };
  },
  sources: {
    getSource: () => source as never,
    registry: new Map([
      [
        source as never,
        {
          byIds: async ({ ctx, ids }: { ctx: ServerContext; ids: Array<string> }) => {
            ctx.needs?.add('external');
            return ids.map((id) => ({ __typename: 'Post', id, title: `Post ${id}` }));
          },
        },
      ],
    ]),
  },
});

const flushAsync = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// A section reads its request's meta next to its data, e.g. to show a connect prompt.
test.fails('useRequestMeta returns the meta of the request', async () => {
  const client = createClient({
    roots: { post: clientRoot('Post') },
    transport: createHTTPTransport({
      fetch: (input, init) => server.handleRequest(new Request(input, init)),
      live: false,
      url: 'http://fate.test/',
    }),
    types: [{ fields: { title: 'scalar' }, type: 'Post' }],
  });
  const request = { post: { id: '1', view: PostView } };
  const Section = () => {
    useRequest(request);
    return <span>{JSON.stringify(useRequestMeta(request))}</span>;
  };
  const container = document.createElement('div');
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(
        <FateClient client={client}>
          <Suspense fallback={<span>Loading</span>}>
            <Section />
          </Suspense>
        </FateClient>,
      );
      await flushAsync();
    });
    expect(container.textContent).toBe('[{"needs":["external"]}]');
  } finally {
    await act(async () => root.unmount());
  }
});

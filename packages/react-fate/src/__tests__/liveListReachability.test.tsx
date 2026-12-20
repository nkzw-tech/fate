/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, createHTTPTransport, mutation, view } from '@nkzw/fate';
import { createFateServer, createLiveEventBus, dataView, list } from '@nkzw/fate/server';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { FateClient } from '../context.tsx';
import type { LoadMoreFn } from '../listView.ts';
import { useLiveListView } from '../useLiveListView.tsx';
import { useRequest } from '../useRequest.tsx';

// @ts-expect-error React
global.IS_REACT_ACT_ENVIRONMENT = true;

type Comment = { __typename: 'Comment'; id: string; text: string };

const CommentView = view<Comment>()({ id: true, text: true });
const CommentList = { args: { first: 3 }, items: { node: CommentView } } as const;
const request = { comments: { list: CommentList } } as const;
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup();
  }
});

const waitFor = (assertion: () => void) =>
  act(async () => vi.waitFor(assertion, { interval: 5, timeout: 2000 }));

/** Renders a live list of up to three comments, backed by a real server and its event stream. */
const renderComments = async (stored: ReadonlyArray<string>) => {
  const rows = stored.map((id) => ({ id, text: id }));
  const commentView = dataView<{ id: string; text: string }>('Comment')({ id: true, text: true });
  const source = { id: 'id', view: commentView };
  const live = createLiveEventBus();
  const server = createFateServer({
    live,
    mutations: {
      'comment.add': {
        resolve: async ({ input }: { input: { id: string } }) => {
          const row = { id: input.id, text: input.id };
          rows.unshift(row);
          return row;
        },
        type: 'Comment',
      },
    },
    roots: { comments: list(commentView) },
    sources: {
      getSource: () => source as never,
      registry: new Map([
        [
          source,
          {
            byIds: async ({ ids }) => rows.filter(({ id }) => ids.includes(id)),
            connection: async ({ cursor, direction, take }) => {
              const index = rows.findIndex(({ id }) => id === cursor);
              return direction === 'forward'
                ? rows.slice(index + 1).slice(0, take)
                : rows.slice(0, index === -1 ? undefined : index).slice(-take);
            },
          },
        ],
      ]),
    },
  });

  let received = 0;
  class ServerEventSource extends EventTarget {
    private readonly abort = new AbortController();
    constructor(url: string) {
      super();
      cleanups.push(() => this.close());
      void this.open(url);
    }
    private async open(url: string) {
      const { signal } = this.abort;
      const response = await server.handleLiveRequest(new Request(url, { signal }));
      const decoder = new TextDecoder();
      for await (const chunk of response.body!) {
        for (const message of decoder.decode(chunk).split('\n\n')) {
          const [, type, data] = /^event: (.+)\ndata: (.+)$/m.exec(message) ?? [];
          if (type) {
            this.dispatchEvent(new MessageEvent(type, { data }));
            received += type === 'ready' ? 0 : 1;
          }
        }
      }
    }
    close() {
      this.abort.abort();
    }
  }

  let subscribed = false;
  const roots = { comments: clientRoot<Comment, 'Comment'>('Comment') };
  const mutations = { 'comment.add': mutation<Comment, { id: string }, Comment>('Comment') };
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: createHTTPTransport({
      eventSource: ServerEventSource,
      fetch: async (url, init) => {
        const incoming = new Request(url, init);
        if (incoming.url.endsWith('/live')) {
          const response = await server.handleLiveRequest(incoming);
          subscribed = true;
          return response;
        }
        return server.handleRequest(incoming);
      },
      url: 'http://fate.test/fate',
    }),
    types: [{ fields: { text: 'scalar' }, type: 'Comment' }],
  });

  let loadNext: LoadMoreFn | null = null;
  let loadPrevious: LoadMoreFn | null = null;
  const Comments = () => {
    const { comments } = useRequest<typeof request, typeof roots>(request);
    const [items, next, previous] = useLiveListView(CommentList, comments);
    loadNext = next;
    loadPrevious = previous;
    return items.map(({ node }) => node.id).join(',');
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  cleanups.push(() => act(async () => root.unmount()));
  await act(async () =>
    root.render(
      <FateClient client={client}>
        <Suspense fallback="loading">
          <Comments />
        </Suspense>
      </FateClient>,
    ),
  );
  await waitFor(() => expect(subscribed).toBe(true));

  const connection = live.connection('comments');
  const publish = async (type: 'appendNode' | 'prependNode', id: string) => {
    const previous = received;
    connection[type]('Comment', id);
    await waitFor(() => expect(received).toBe(previous + 1));
  };
  return {
    /** The user adds a comment at the start. Its live event is published separately. */
    add: (id: string) =>
      act(async () => {
        await client.mutations.comment.add({
          input: { id },
          insert: { into: client.getRequestResult(request).comments, position: 'before' },
          view: CommentView,
        });
      }),
    /** Someone else adds a comment at the end. */
    append: (id: string) => {
      rows.push({ id, text: id });
      return publish('appendNode', id);
    },
    /** Someone else adds a comment at the start. */
    prepend: (id: string) => {
      rows.unshift({ id, text: id });
      return publish('prependNode', id);
    },
    publish,
    /** Presses the load buttons that are offered until the list shows `expected`. */
    reach: (expected: string) =>
      vi.waitFor(async () => {
        await act(async () => (loadNext ?? loadPrevious)?.());
        expect(container.textContent).toBe(expected);
      }),
    text: () => container.textContent,
  };
};

test('a live item past a page loaded from the server waits for "Load more"', async () => {
  const comments = await renderComments(['1', '2', '3']);
  await comments.append('4');
  expect(comments.text()).toBe('1,2,3');
  await comments.reach('1,2,3,4');
});

// The fourth comment may show at once or wait for a load button, but it has to be reachable.
test.fails('live items stay reachable in a list that started empty', async () => {
  const comments = await renderComments([]);
  for (const id of ['1', '2', '3', '4']) {
    await comments.append(id);
  }
  await comments.reach('1,2,3,4');
});

test.fails('live items stay reachable in a newest-first list shorter than a page', async () => {
  const comments = await renderComments(['2', '1']);
  await comments.prepend('3');
  await comments.prepend('4');
  await comments.reach('4,3,2,1');
});

test("the user's own item stays visible until its live event arrives", async () => {
  const comments = await renderComments(['3', '2', '1']);
  await comments.add('4');
  expect(comments.text()).toBe('4,3,2,1');
});

test.fails("the user's own item stays visible after its live event arrives", async () => {
  const comments = await renderComments(['3', '2', '1']);
  await comments.add('4');
  await comments.publish('prependNode', '4');
  expect(comments.text()).toBe('4,3,2,1');
});

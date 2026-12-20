/** @vitest-environment happy-dom */
import { createClient, defer, getSelectionPlan, view, type ViewSelection } from '@nkzw/fate';
import { expect, test } from 'vite-plus/test';
import { createApp, defineComponent, h, nextTick, shallowRef } from 'vue';
import { FateClient } from '../index.ts';

const mount = (Component: any, client: any) => {
  const container = document.createElement('div');
  const app = createApp({
    render: () => h(FateClient, { client: client.value }, { default: () => h(Component) }),
  });
  app.mount(container);
  return { app, container };
};

test('deferred connections observe a null-to-list transition and clear on a client switch', async () => {
  const { useListView } = await import('../useListView.ts');
  type Comment = { __typename: 'Comment'; content: string; id: string };
  type PostWithComments = { __typename: 'Post'; comments: Array<Comment> | null; id: string };
  const CommentView = view<Comment>()({ content: true, id: true });
  const connection = {
    args: { first: 1 },
    items: { cursor: true, node: CommentView },
    pagination: { hasNext: true, hasPrevious: true, nextCursor: true, previousCursor: true },
  } as const;
  const PostView = view<PostWithComments>()({ comments: defer(connection), id: true });
  const plan = getSelectionPlan(view<PostWithComments>()({ comments: connection, id: true }), null);
  const client = createClient({
    roots: {},
    transport: { fetchById: async () => [] },
    types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
  });
  client.write('Post', { comments: null, id: 'p' }, plan.paths, plan);
  const parent = await client.readView<
    PostWithComments,
    ViewSelection<typeof PostView>,
    typeof PostView
  >(PostView, client.ref('Post', 'p', PostView));
  let resource: any;
  const Component = defineComponent({
    setup() {
      resource = useListView(connection, parent.data.comments);
      return () =>
        h('span', resource[0].value?.map(({ node }: any) => node.id).join(',') ?? 'empty');
    },
  });
  const current = shallowRef(client);
  const { app, container } = mount(Component, current);
  try {
    await resource.ready();
    await nextTick();
    expect(container.textContent).toBe('empty');
    client.write(
      'Post',
      {
        comments: {
          items: [{ cursor: 'c1', node: { content: 'Hi', id: '1' } }],
          pagination: { hasNext: true, hasPrevious: false, nextCursor: 'c1' },
        },
        id: 'p',
      },
      plan.paths,
      plan,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    expect(container.textContent).toBe('1');
    expect(resource[1].value).toBeTypeOf('function');

    const response = Promise.withResolvers<never>();
    current.value = createClient({
      roots: {},
      transport: { fetchById: () => response.promise },
      types: [{ fields: { comments: { listOf: 'Comment' } }, type: 'Post' }, { type: 'Comment' }],
    });
    const ready = resource.ready();
    await nextTick();
    expect(container.textContent).toBe('');
    expect(resource[1].value).toBeNull();
    response.reject(new Error('Forbidden'));
    await expect(ready).rejects.toThrow('Forbidden');
    expect(container.textContent).toBe('');
  } finally {
    app.unmount();
  }
});

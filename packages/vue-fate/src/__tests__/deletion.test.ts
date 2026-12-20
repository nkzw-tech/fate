/** @vitest-environment happy-dom */

import { clientRoot, createClient, mutation, view, type ViewRef } from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { createApp, defineComponent, h, nextTick, type PropType } from 'vue';
import { FateClient, useListView, useRequest, useView, useViews } from '../index.ts';

type Todo = { __typename: 'Todo'; id: string; title: string };
const TodoView = view<Todo>()({ id: true, title: true });
const selection = { items: { node: TodoView } } as const;
const roots = { todos: clientRoot<Todo, 'Todo'>('Todo') };
const mutations = { deleteTodo: mutation<Todo, { id: string }, Partial<Todo>>('Todo') };
const request = { todos: { list: selection } };

const flush = async () => {
  await nextTick();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

const setup = () => {
  const fetchById = vi.fn(async (): Promise<Array<Todo>> => []);
  const response = Promise.withResolvers<Partial<Todo>>();
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: {
      fetchById,
      fetchList: async () => ({
        items: ['1', '2', '3'].map((id) => ({
          cursor: id,
          node: { __typename: 'Todo', id, title: id },
        })),
        pagination: { hasNext: false, hasPrevious: false },
      }),
      mutate: vi.fn().mockReturnValue(response.promise),
    },
    types: [{ fields: { title: 'scalar' }, type: 'Todo' }],
  });
  const container = document.createElement('div');
  return {
    client,
    container,
    deleteTodo: () =>
      client.mutations.deleteTodo({ delete: true, input: { id: '2' } }).catch(() => {}),
    fetchById,
    mount: async (component: ReturnType<typeof defineComponent>) => {
      const app = createApp({
        render: () => h(FateClient, { client }, { default: () => h(component) }),
      });
      app.mount(container);
      await flush();
      return app;
    },
    response,
  };
};

const TodoRow = defineComponent({
  props: { todo: { required: true, type: Object as PropType<ViewRef<'Todo'>> } },
  setup(props) {
    const todo = useView(TodoView, () => props.todo);
    return () => h('li', todo.value?.title);
  },
});

const TodoList = defineComponent({
  setup() {
    const { data } = useRequest<typeof request, typeof roots>(request);
    const [items] = useListView(selection, () => data.value?.todos);
    return () => (items.value ?? []).map(({ node }) => h(TodoRow, { key: node.id, todo: node }));
  },
});

// The Vue counterpart of react-fate's useListView-deletion.test.tsx.
test.fails.each([
  { afterResponse: '13', commit: true },
  { afterResponse: '123', commit: false },
])('a deleted row is not fetched again (commit: $commit)', async ({ afterResponse, commit }) => {
  const { container, deleteTodo, fetchById, mount, response } = setup();
  const app = await mount(TodoList);
  try {
    expect(container.textContent).toBe('123');
    const deletion = deleteTodo();
    await flush();
    expect(container.textContent).toBe('13');
    if (commit) {
      response.resolve({ id: '2' });
    } else {
      response.reject(new Error('Cannot delete'));
    }
    await deletion;
    await flush();
    expect(container.textContent).toBe(afterResponse);
    expect(fetchById).not.toHaveBeenCalled();
  } finally {
    response.resolve({ id: '2' });
    app.unmount();
  }
});

test.fails.each(['useView', 'useViews'] as const)(
  'deleting a record that %s still shows does not fetch it or set an error',
  async (composable) => {
    const { client, deleteTodo, fetchById, mount, response } = setup();
    client.write('Todo', { id: '2', title: '2' }, new Set(['id', 'title']));
    const todo = client.ref('Todo', '2', TodoView);
    let error: unknown;
    const app = await mount(
      defineComponent({
        setup() {
          const resource =
            composable === 'useView' ? useView(TodoView, todo) : useViews(TodoView, [todo]);
          return () => {
            error = resource.error.value;
            return null;
          };
        },
      }),
    );
    try {
      response.resolve({ id: '2' });
      await deleteTodo();
      await flush();
      expect({ error, fetches: fetchById.mock.calls.length }).toEqual({ error: null, fetches: 0 });
    } finally {
      app.unmount();
    }
  },
);

test('a record that is missing but was not deleted is still fetched', async () => {
  const { client, container, fetchById, mount } = setup();
  fetchById.mockResolvedValueOnce([{ __typename: 'Todo', id: '4', title: '4' }]);
  const app = await mount(
    defineComponent(() => () => h(TodoRow, { todo: client.ref('Todo', '4', TodoView) })),
  );
  try {
    await flush();
    expect(container.textContent).toBe('4');
    expect(fetchById).toHaveBeenCalledOnce();
  } finally {
    app.unmount();
  }
});

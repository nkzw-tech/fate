/** @vitest-environment happy-dom */

import { clientRoot, createClient, defer, mutation, view, type ViewRef } from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { createApp, defineComponent, h, nextTick, type PropType, shallowRef } from 'vue';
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
  const provider = shallowRef(client);
  const container = document.createElement('div');
  return {
    client,
    container,
    deleteTodo: () =>
      client.mutations.deleteTodo({ delete: true, input: { id: '2' } }).catch(() => {}),
    fetchById,
    mount: async (component: ReturnType<typeof defineComponent>) => {
      const app = createApp({
        render: () => h(FateClient, { client: provider }, { default: () => h(component) }),
      });
      app.mount(container);
      await flush();
      return app;
    },
    provider,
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
test.each([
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

test.each(['useView', 'useViews'] as const)(
  'deleting a record that %s still shows does not fetch it or set an error',
  async (composable) => {
    const { client, container, deleteTodo, fetchById, mount, response } = setup();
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
            const value = resource.value;
            return h('p', 'title' in value ? value.title : value[0].title);
          };
        },
      }),
    );
    try {
      response.resolve({ id: '2' });
      await deleteTodo();
      await flush();
      expect(container.textContent).toBe('2');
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

test('a mounted deletion keeps siblings, rollback and provider changes reactive', async () => {
  const { client, container, deleteTodo, fetchById, mount, provider, response } = setup();
  const write = (id: string, title: string) =>
    client.write('Todo', { id, title }, new Set(['id', 'title']));
  write('1', 'A');
  write('2', 'B');
  const first = client.ref('Todo', '1', TodoView);
  const second = client.ref('Todo', '2', TodoView);
  const app = await mount(
    defineComponent(() => {
      const single = useView(TodoView, second);
      const siblings = useViews(TodoView, [first, second, second]);
      return () =>
        h('span', single.value?.title + siblings.value.map(({ title }) => title).join(''));
    }),
  );
  try {
    expect(container.textContent).toBe('BABB');
    const deletion = deleteTodo();
    await flush();
    write('1', 'C');
    await flush();
    expect(container.textContent).toBe('BCBB');
    expect(fetchById).not.toHaveBeenCalled();
    response.reject(new Error('Cannot delete'));
    await deletion;
    write('2', 'D');
    await flush();
    expect(container.textContent).toBe('DCDD');
    const next = setup();
    next.client.write('Todo', { id: '1', title: 'E' }, new Set(['id', 'title']));
    next.client.write('Todo', { id: '2', title: 'F' }, new Set(['id', 'title']));
    provider.value = next.client;
    await flush();
    expect(container.textContent).toBe('FEFF');
    expect(next.fetchById).not.toHaveBeenCalled();
  } finally {
    response.resolve({ id: '2' });
    app.unmount();
  }
});

test('deferred views keep observing a deleted owner through rollback', async () => {
  type User = { __typename: 'User'; friend: User; id: string; name: string };
  const Friend = view<User>()({ id: true, name: true });
  const Parent = view<User>()({ friend: defer(Friend) });
  const mutations = { deleteUser: mutation<User, { id: string }, Partial<User>>('User') };
  const response = Promise.withResolvers<Partial<User>>();
  const fetchById = vi.fn(async (): Promise<Array<User>> => []);
  const client = createClient<[Record<never, never>, typeof mutations]>({
    mutations,
    roots: {},
    transport: { fetchById, mutate: vi.fn().mockReturnValue(response.promise) },
    types: [{ fields: { friend: { type: 'User' }, name: 'scalar' }, type: 'User' }],
  });
  client.write(
    'User',
    { friend: { id: '2', name: 'Ada' }, id: '1' },
    new Set(['friend.id', 'friend.name']),
  );
  const { data } = await client.readView(Parent, client.ref('User', '1', Parent));
  const Reader = defineComponent(() => {
    const friend = useView(Friend, data.friend);
    const friends = useViews(Friend, [null, data.friend, undefined]);
    return () =>
      h(
        'p',
        friend.error.value || friends.error.value
          ? 'failed'
          : friend.value?.name + '/' + friends.value[1]?.name,
      );
  });
  const app = createApp(() => h(FateClient, { client }, { default: () => h(Reader) }));
  const container = document.createElement('div');
  app.mount(container);
  try {
    await flush();
    expect(container.textContent).toBe('Ada/Ada');
    const deletion = client.mutations
      .deleteUser({ delete: true, input: { id: '1' } })
      .catch(() => {});
    await flush();
    expect(fetchById).not.toHaveBeenCalled();
    expect(container.textContent).toBe('Ada/Ada');
    response.reject(new Error('Cannot delete'));
    await deletion;
    client.write('User', { id: '2', name: 'Grace' }, new Set(['name']));
    await flush();
    expect(container.textContent).toBe('Grace/Grace');
    expect(fetchById).not.toHaveBeenCalled();
  } finally {
    response.resolve({ id: '1' });
    app.unmount();
  }
});

test('view getters track reactive inputs while their record is deleted', async () => {
  const { client, container, deleteTodo, fetchById, mount, provider, response } = setup();
  client.write('Todo', { id: '1', title: 'A' }, new Set(['id', 'title']));
  client.write('Todo', { id: '2', title: 'B' }, new Set(['id', 'title']));
  const id = shallowRef('2');
  const getTodo = () => provider.value.ref('Todo', id.value, TodoView);
  const app = await mount(
    defineComponent(() => {
      const todo = useView(TodoView, getTodo);
      const todos = useViews(TodoView, () => [getTodo()]);
      return () => h('p', todo.value?.title + '/' + todos.value[0]?.title);
    }),
  );
  try {
    expect(container.textContent).toBe('B/B');
    response.resolve({ id: '2' });
    await deleteTodo();
    await flush();
    expect(fetchById).not.toHaveBeenCalled();
    expect(container.textContent).toBe('B/B');
    id.value = '1';
    await flush();
    expect(container.textContent).toBe('A/A');
    const next = setup();
    next.client.write('Todo', { id: '1', title: 'C' }, new Set(['id', 'title']));
    provider.value = next.client;
    await flush();
    expect(container.textContent).toBe('C/C');
    expect(next.fetchById).not.toHaveBeenCalled();
  } finally {
    app.unmount();
  }
});

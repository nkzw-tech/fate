/** @vitest-environment happy-dom */

import { clientRoot, createClient, mutation, view } from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { createApp, defineComponent, h, nextTick } from 'vue';
import { FateClient, useRefetch, useRequest } from '../index.ts';

type Todo = { __typename: 'Todo'; id: string; title: string };
const TodoView = view<Todo>()({ id: true, title: true });
const roots = { todos: clientRoot<Todo, 'Todo'>('Todo') };
const mutations = { addTodo: mutation<Todo, { title: string }, Todo>('Todo') };
const request = { todos: { list: TodoView } };

const page = (...ids: ReadonlyArray<string>) => ({
  items: ids.map((id) => ({ cursor: id, node: { __typename: 'Todo', id, title: id } })),
  pagination: { hasNext: false, hasPrevious: false },
});

const flush = async () => {
  await nextTick();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

const setup = () => {
  const fetchList = vi.fn(async () => page('1'));
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: {
      fetchById: async () => [],
      fetchList,
      mutate: vi.fn().mockResolvedValue({ __typename: 'Todo', id: '2', title: '2' }),
    },
    types: [{ fields: { title: 'scalar' }, type: 'Todo' }],
  });
  let refetch!: ReturnType<typeof useRefetch<typeof request, typeof roots>>;
  let resource!: ReturnType<typeof useRequest<typeof request, typeof roots>>;
  const List = defineComponent({
    setup() {
      refetch = useRefetch<typeof request, typeof roots>(request);
      resource = useRequest<typeof request, typeof roots>(request);
      return () =>
        h(
          'p',
          resource.error.value && !resource.data.value
            ? 'failed'
            : resource.data.value?.todos.map(({ id }) => id).join(','),
        );
    },
  });
  const container = document.createElement('div');
  const app = createApp({
    render: () => h(FateClient, { client }, { default: () => h(List) }),
  });
  return {
    addTodo: () =>
      client.mutations.addTodo({ input: { title: '2' }, insert: 'after', view: TodoView }),
    app,
    container,
    fetchList,
    mount: async () => {
      app.mount(container);
      await flush();
      return { refetch, resource };
    },
  };
};

test('a request shows an added item after a successful refresh', async () => {
  const { addTodo, app, container, mount } = setup();
  try {
    const { resource } = await mount();
    expect(container.textContent).toBe('1');
    await resource.refresh();
    await addTodo();
    await flush();
    expect(container.textContent).toBe('1,2');
  } finally {
    app.unmount();
  }
});

test.fails('a request shows an added item after a failed refresh', async () => {
  const { addTodo, app, container, fetchList, mount } = setup();
  try {
    const { resource } = await mount();
    fetchList.mockRejectedValueOnce(new Error('Offline'));
    await resource.refresh().catch(() => {});
    await addTodo();
    await flush();
    expect(container.textContent).toBe('1,2');
  } finally {
    app.unmount();
  }
});

test.fails('a request shows an added item while a refresh is pending', async () => {
  const { addTodo, app, container, fetchList, mount } = setup();
  const response = Promise.withResolvers<ReturnType<typeof page>>();
  try {
    const { resource } = await mount();
    fetchList.mockReturnValueOnce(response.promise);
    void resource.refresh();
    await addTodo();
    await flush();
    expect(container.textContent).toBe('1,2');
  } finally {
    response.resolve(page('1', '2'));
    app.unmount();
  }
});

test("the request's own refresh recovers from a failed first load", async () => {
  const { app, container, fetchList, mount } = setup();
  fetchList.mockRejectedValueOnce(new Error('Offline'));
  try {
    const { resource } = await mount();
    expect(container.textContent).toBe('failed');
    await resource.refresh();
    await flush();
    expect(container.textContent).toBe('1');
  } finally {
    app.unmount();
  }
});

test.fails('useRefetch recovers a request whose first load failed', async () => {
  const { app, container, fetchList, mount } = setup();
  fetchList.mockRejectedValueOnce(new Error('Offline'));
  try {
    const { refetch } = await mount();
    await refetch();
    await flush();
    expect(container.textContent).toBe('1');
  } finally {
    app.unmount();
  }
});

/** @vitest-environment happy-dom */

import {
  clientRoot,
  clientValueRoot,
  createClient,
  createGraphQLTransport,
  errorBoundary,
  mutation,
  view,
} from '@nkzw/fate';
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

test('a request shows an added item after a failed refresh', async () => {
  const { addTodo, app, container, fetchList, mount } = setup();
  try {
    const { resource } = await mount();
    const error = new Error('Offline');
    fetchList.mockRejectedValueOnce(error);
    await expect(resource.refresh()).rejects.toBe(error);
    await addTodo();
    await flush();
    expect(container.textContent).toBe('1,2');
    expect(resource.error.value).toBe(error);
  } finally {
    app.unmount();
  }
});

test('a request shows an added item while a refresh is pending', async () => {
  const { addTodo, app, container, fetchList, mount } = setup();
  const response = Promise.withResolvers<ReturnType<typeof page>>();
  try {
    const { resource } = await mount();
    fetchList.mockReturnValueOnce(response.promise);
    void resource.refresh();
    await addTodo();
    await flush();
    expect(container.textContent).toBe('1,2');
    expect(resource.pending.value).toBe(true);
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

test('useRefetch recovers a request whose first load failed', async () => {
  const { app, container, fetchList, mount } = setup();
  fetchList.mockRejectedValueOnce(new Error('Offline'));
  try {
    const { refetch, resource } = await mount();
    expect(container.textContent).toBe('failed');
    await refetch();
    await flush();
    expect(resource.error.value).toBeNull();
    expect(await resource.ready()).toBe(resource.data.value);
    expect(container.textContent).toBe('1');
  } finally {
    app.unmount();
  }
});

test('a cached field failure reaches the request resource', async () => {
  const roots = { profile: clientValueRoot<{ bio: string }>() };
  const client = createClient({
    roots,
    transport: createGraphQLTransport({
      fetch: async () =>
        Response.json({
          data: { f1: { bio: null } },
          errors: [{ message: 'Unavailable', path: ['f1', 'bio'] }],
        }),
      live: false,
      roots: { profile: { embedded: true, type: 'User' } },
      types: [{ fields: { bio: 'scalar' }, type: 'User' }],
      url: '/graphql',
    }),
    types: [],
  });
  await client.request({ profile: { value: { bio: errorBoundary(true) } } });
  const strict = { profile: { value: { bio: true } } } as const;
  let resource!: ReturnType<typeof useRequest<typeof strict, typeof roots>>;
  const Reader = defineComponent(() => {
    resource = useRequest<typeof strict, typeof roots>(strict);
    return () => null;
  });
  const app = createApp(() => h(FateClient, { client }, { default: () => h(Reader) }));
  app.mount(document.createElement('div'));
  try {
    await expect(resource.ready()).rejects.toThrow('Unavailable');
    expect(resource.error.value).toMatchObject({ message: 'Unavailable' });
    expect(resource.data.value).toBeNull();
  } finally {
    app.unmount();
  }
});

test('a refetch recovers from a cached field failure on a strict entity request', async () => {
  const roots = {
    viewer: clientRoot<{ __typename: 'User'; bio: string; id: string }, 'User'>('User'),
  };
  const types = [{ fields: { bio: 'scalar' }, type: 'User' }] as const;
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({
        data: { f1: { __typename: 'User', bio: null, id: '1' } },
        errors: [{ message: 'Unavailable', path: ['f1', 'bio'] }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: { f2: { __typename: 'User', bio: 'Available', id: '1' } },
      }),
    );
  const client = createClient({
    roots,
    transport: createGraphQLTransport({
      fetch,
      live: false,
      roots: { viewer: { type: 'User' } },
      types,
      url: '/graphql',
    }),
    types,
  });
  type User = { __typename: 'User'; bio: string; id: string };
  await client.request({ viewer: { view: view<User>()({ bio: errorBoundary(true) }) } });
  const strict = { viewer: { view: view<User>()({ bio: true }) } };
  let resource!: ReturnType<typeof useRequest<typeof strict, typeof roots>>;
  let refetch!: ReturnType<typeof useRefetch<typeof strict, typeof roots>>;
  const Reader = defineComponent(() => {
    resource = useRequest<typeof strict, typeof roots>(strict);
    refetch = useRefetch<typeof strict, typeof roots>(strict);
    return () => null;
  });
  const app = createApp(() => h(FateClient, { client }, { default: () => h(Reader) }));
  app.mount(document.createElement('div'));
  try {
    await expect(resource.ready()).rejects.toThrow('Unavailable');
    expect(resource.error.value).toMatchObject({ message: 'Unavailable' });
    expect(resource.data.value).toBeNull();
    await refetch();
    await flush();
    expect(resource.error.value).toBeNull();
    expect((await resource.ready()).viewer?.id).toBe('1');
  } finally {
    app.unmount();
  }
});

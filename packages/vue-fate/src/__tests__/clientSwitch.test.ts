/** @vitest-environment happy-dom */

import { clientRoot, createClient, view, type ViewRef } from '@nkzw/fate';
import { expect, test, vi } from 'vite-plus/test';
import { createApp, defineComponent, h, nextTick, shallowRef } from 'vue';
import { FateClient, useLiveView, useRequest, useView, useViews } from '../index.ts';

type User = { __typename: 'User'; id: string; name: string };
const UserView = view<User>()({ id: true, name: true });
const roots = { viewer: clientRoot<User | null, 'User'>('User') };
const request = { viewer: { view: UserView } };
const ada: User = { __typename: 'User', id: '1', name: 'Ada' };
const grace: User = { __typename: 'User', id: '2', name: 'Grace' };
// A ref that isn't part of the request, such as one built from a route parameter.
const profile: ViewRef<'User'> = createClient({
  roots: {},
  transport: { fetchById: async () => [] },
  types: [{ type: 'User' }],
}).ref('User', '1', UserView);

const flush = async () => {
  await nextTick();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

const createUserClient = (viewer: Promise<User>) =>
  createClient({
    roots,
    transport: {
      fetchById: async () => {
        throw new Error('Forbidden');
      },
      fetchQuery: async () => viewer,
    },
    types: [{ type: 'User' }],
  });

const Viewer = defineComponent({
  setup() {
    const { data } = useRequest<typeof request, typeof roots>(request);
    const user = useView(UserView, () => data.value?.viewer ?? null);
    return () => h('p', user.value ? user.value.name : 'nobody');
  },
});

const Profile = defineComponent({
  setup() {
    const user = useView(UserView, profile);
    return () => h('p', user.value ? user.value.name : 'nobody');
  },
});

const Profiles = defineComponent({
  setup() {
    const users = useViews(UserView, [profile]);
    return () => h('p', users.value.length ? users.value[0].name : 'nobody');
  },
});

/** Shows Ada's data, then switches the provider to a client whose viewer is still loading. */
const switchAccount = async (component: typeof Viewer, keyed = false) => {
  const response = Promise.withResolvers<User>();
  const first = createUserClient(Promise.resolve(ada));
  first.write('User', ada, new Set(['id', 'name']));
  const client = shallowRef(first);
  const container = document.createElement('div');
  const app = createApp({
    render: () => {
      const key = keyed ? (client.value === first ? 'ada' : 'grace') : undefined;
      return h(FateClient, { client }, { default: () => h(component, { key }) });
    },
  });
  app.mount(container);
  await flush();
  expect(container.textContent).toBe('Ada');
  client.value = createUserClient(response.promise);
  await flush();
  return { app, client, container, response };
};

test("the next account's data replaces the previous account's once it loads", async () => {
  const { app, container, response } = await switchAccount(Viewer);
  try {
    response.resolve(grace);
    await flush();
    expect(container.textContent).toBe('Grace');
  } finally {
    app.unmount();
  }
});

test("the previous account's data is hidden while the next account loads", async () => {
  const { app, container } = await switchAccount(Viewer);
  try {
    expect(container.textContent).toBe('nobody');
  } finally {
    app.unmount();
  }
});

test("the previous account's data is hidden when the next account fails to load", async () => {
  const { app, container, response } = await switchAccount(Viewer);
  try {
    response.reject(new Error('Unavailable'));
    await flush();
    expect(container.textContent).toBe('nobody');
  } finally {
    app.unmount();
  }
});

test.each([
  ['useView', Profile],
  ['useViews', Profiles],
])(
  "%s hides a record from the previous account when the next one can't read it",
  async (_, component) => {
    const { app, container } = await switchAccount(component);
    try {
      expect(container.textContent).toBe('nobody');
    } finally {
      app.unmount();
    }
  },
);

test("keying the content by account hides the previous account's data", async () => {
  const { app, container, response } = await switchAccount(Viewer, true);
  try {
    expect(container.textContent).toBe('nobody');
    response.reject(new Error('Unavailable'));
    await flush();
    expect(container.textContent).toBe('nobody');
  } finally {
    app.unmount();
  }
});

test('a late request cannot restore the previous viewer ref', async () => {
  const ViewerId = defineComponent({
    setup() {
      const { data } = useRequest<typeof request, typeof roots>(request);
      return () =>
        h('p', data.value?.viewer ? (data.value.viewer.id === ada.id ? 'Ada' : 'Grace') : 'nobody');
    },
  });
  const { app, client, container, response } = await switchAccount(ViewerId);
  try {
    expect(container.textContent).toBe('nobody');
    client.value = createUserClient(Promise.resolve(grace));
    await flush();
    expect(container.textContent).toBe('Grace');
    response.resolve(ada);
    await flush();
    expect(container.textContent).toBe('Grace');
  } finally {
    app.unmount();
  }
});

test('live views release the old client before the next viewer loads', async () => {
  const first = createUserClient(Promise.resolve(ada));
  const unsubscribe = vi.fn();
  vi.spyOn(first, 'subscribeLiveView').mockReturnValue(unsubscribe);
  const client = shallowRef(first);
  const container = document.createElement('div');
  const LiveViewer = defineComponent({
    setup() {
      const { data } = useRequest<typeof request, typeof roots>(request);
      const user = useLiveView(UserView, () => data.value?.viewer ?? null);
      return () => h('p', user.value?.name);
    },
  });
  const app = createApp({
    render: () => h(FateClient, { client }, { default: () => h(LiveViewer) }),
  });
  app.mount(container);
  try {
    await flush();
    expect(container.textContent).toBe('Ada');
    const next = createUserClient(Promise.withResolvers<User>().promise);
    const subscribe = vi.spyOn(next, 'subscribeLiveView');
    client.value = next;
    await nextTick();
    expect(container.textContent).toBe('');
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(subscribe).not.toHaveBeenCalled();
  } finally {
    app.unmount();
  }
});

test.each(['ref', 'prop'])('ready follows a client %s switch', async (source) => {
  let viewer!: () => Promise<string | number | undefined>;
  let name!: () => Promise<string | undefined>;
  let names!: () => Promise<ReadonlyArray<User>>;
  const Component = defineComponent({
    setup() {
      const resource = useRequest<typeof request, typeof roots>(request);
      const user = useView(UserView, profile);
      const users = useViews(UserView, [profile]);
      viewer = async () => (await resource.ready()).viewer?.id;
      name = async () => (await user.ready())?.name;
      names = users.ready;
      return () => h('p');
    },
  });
  const first = createUserClient(Promise.resolve(ada));
  first.write('User', ada, new Set(['id', 'name']));
  const client = shallowRef(first);
  const app = createApp({
    // Vue templates unwrap refs before passing them to the provider.
    render: () =>
      h(
        FateClient,
        { client: source === 'prop' ? client.value : client },
        { default: () => h(Component) },
      ),
  });
  app.mount(document.createElement('div'));
  try {
    expect(await viewer()).toBe(ada.id);
    expect(await name()).toBe(ada.name);
    expect((await names())[0].name).toBe(ada.name);
    client.value = createUserClient(Promise.resolve(grace));
    await Promise.all([
      expect(viewer()).resolves.toBe(grace.id),
      expect(name()).rejects.toThrow('Forbidden'),
      expect(names()).rejects.toThrow('Forbidden'),
    ]);
  } finally {
    app.unmount();
  }
});

/** @vitest-environment happy-dom */

import { clientRoot, createClient, view, type ViewRef } from '@nkzw/fate';
import { expect, test } from 'vite-plus/test';
import { createApp, defineComponent, h, nextTick, shallowRef } from 'vue';
import { FateClient, useRequest, useView, useViews } from '../index.ts';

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
  return { app, container, response };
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

test.fails("the previous account's data is hidden while the next account loads", async () => {
  const { app, container } = await switchAccount(Viewer);
  try {
    expect(container.textContent).toBe('nobody');
  } finally {
    app.unmount();
  }
});

test.fails("the previous account's data is hidden when the next account fails to load", async () => {
  const { app, container, response } = await switchAccount(Viewer);
  try {
    response.reject(new Error('Unavailable'));
    await flush();
    expect(container.textContent).toBe('nobody');
  } finally {
    app.unmount();
  }
});

test.fails.each([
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

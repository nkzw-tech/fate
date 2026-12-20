import { expect, test, vi } from 'vite-plus/test';
import { z } from 'zod';
import { clientSchema } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { dataView } from '../data-view.ts';
import { mutation } from '../mutation.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Post = { __typename: 'Post'; id: string; likes: number };

const roots = { post: clientRoot('Post') };
const mutations = { 'post.like': mutation<Post, { id: string }, Post>('Post') };
const PostView = view<Post>()({ id: true, likes: true });
const schema = clientSchema({
  roots: { draft: { id: 'main', type: 'Draft' }, editor: { id: 'main', type: 'Editor' } },
  typeExtensions: {
    Post: {
      defaults: () => ({ bookmarked: false, note: '' }),
      view: dataView<{ bookmarked: boolean; note: string }>('Post')({
        bookmarked: true,
        note: true,
      }),
    },
  },
  types: {
    Draft: {
      defaults: (id) => ({ body: '', id }),
      view: dataView<{ body: string; id: string }>('Draft')({ body: true, id: true }),
    },
    Editor: {
      defaults: (id) => ({ draft: null, id }),
      view: dataView<{ draft: { body: string; id: string } | null; id: string }>('Editor')({
        draft: dataView<{ body: string; id: string }>('Draft')({ body: true, id: true }),
        id: true,
      }),
    },
  },
});

/** Bookmarks a post in one tab, where the server doesn't answer the like until `respond()`. */
const startLike = async (
  persist: boolean,
  change?: 'update' | 'create' | 'nested update' | 'nested create',
) => {
  const { subscribe: _, ...storage } = memoryStorage();
  const response = Promise.withResolvers<void>();
  const like = vi.fn(async (): Promise<any> => {
    await response.promise;
    return { __typename: 'Post', id: '1', likes: 1 };
  });
  const tabs: Array<{ persistence?: { dispose(): void } }> = [];
  const openTab = () => {
    const tab = createClient<[typeof roots, typeof mutations]>({
      mutations,
      persistence: persist ? createPersistence({ key: 'account:1', storage }) : undefined,
      roots,
      transport: {
        fetchById: async () => [{ __typename: 'Post', id: '1', likes: 0 }],
        mutate: like,
      },
      types: [{ fields: { likes: 'scalar' }, type: 'Post' }],
    }).registerClientSchema(schema, ({ mutation }) => ({
      // From "Combining Client and Server Updates" in the client state guide.
      createDraft: mutation('Draft', {
        resolve: ({ store }) => store.create('Draft', { body: 'Keep me', id: 'other' }),
      }),
      deleteDraft: mutation('Draft', {
        resolve: ({ store }) => store.delete('Draft', 'main'),
      }),
      edit: mutation('Post', {
        resolve: ({ store }) => store.update('Post', '1', { note: 'Keep me' }),
      }),
      likeAndBookmark: mutation('Post', {
        input: z.object({ id: z.string() }),
        resolve: async ({ input, mutateRemote, store }) => {
          store.update('Post', input.id, { bookmarked: true });
          if (change === 'update') {
            store.update('Draft', 'main', { body: 'Late' });
          }
          if (change === 'create') {
            store.create('Draft', { body: 'Late', id: 'other' });
          }
          if (change === 'nested update' || change === 'nested create') {
            store.patch('Editor', 'main', {
              draft: { body: 'Late', id: change === 'nested update' ? 'main' : 'other' },
            });
          }
          await mutateRemote('post.like', input);
        },
      }),
      saveDraft: mutation('Draft', {
        resolve: ({ store }) => store.update('Draft', 'main', { body: 'Hello' }),
      }),
    }));
    tabs.push(tab);
    return tab;
  };

  const tab = openTab();
  await tab.request({ post: { id: '1', view: PostView } });
  const liked = tab.mutations.likeAndBookmark({ input: { id: '1' } });
  await vi.waitFor(() => expect(like).toHaveBeenCalledOnce());
  return {
    fail: response.reject,
    liked,
    openTab,
    respond: response.resolve,
    async [Symbol.asyncDispose]() {
      response.resolve();
      await liked.catch(() => {});
      for (const { persistence } of tabs) {
        persistence?.dispose();
      }
    },
    tab,
  };
};

test('without persistence, a draft saves while a client action waits for the server', async () => {
  await using like = await startLike(false);
  await like.tab.mutations.saveDraft();
  expect(like.tab.store.read('Draft:main')?.body).toBe('Hello');
});

test('a client action saves its change once the server answers', async () => {
  await using like = await startLike(true);
  like.respond();
  await like.liked;
  const reopened = like.openTab();
  await reopened.persistence!.ready;
  await reopened.request({ post: { id: '1', view: PostView } });
  expect(reopened.store.read('Post:1')).toMatchObject({ bookmarked: true });
});

test('with persistence, a draft saves while a client action waits for the server', async () => {
  await using like = await startLike(true);
  const saved = vi.fn();
  void like.tab.mutations.saveDraft().then(saved, () => {});
  await vi.waitFor(() => expect(saved).toHaveBeenCalledOnce());
});

test('a new tab loads server data while a client action waits for the server', async () => {
  await using like = await startLike(true);
  const loaded = vi.fn();
  void like
    .openTab()
    .request({ post: { id: '1', view: PostView } })
    .then(loaded, () => {});
  await vi.waitFor(() => expect(loaded).toHaveBeenCalledOnce());
});

test('mutateRemote merges a staged change with another tab’s edit without notifications', async () => {
  await using like = await startLike(true);
  const other = like.openTab();
  await other.request({ post: { id: '1', view: PostView } });
  expect(other.store.read('Post:1')?.bookmarked).toBe(false);
  await other.mutations.edit();
  like.respond();
  await like.liked;
  const reopened = like.openTab();
  await reopened.request({ post: { id: '1', view: PostView } });
  for (const tab of [like.tab, reopened]) {
    expect(tab.store.read('Post:1')).toMatchObject({ bookmarked: true, note: 'Keep me' });
  }
});

test('a remote failure discards only the pending action', async () => {
  await using like = await startLike(true);
  await like.tab.mutations.edit();
  like.fail(new Error('Unavailable'));
  await expect(like.liked).rejects.toThrow('Unavailable');
  const reopened = like.openTab();
  await reopened.request({ post: { id: '1', view: PostView } });
  expect(reopened.store.read('Post:1')).toMatchObject({ bookmarked: false, note: 'Keep me' });
});

test('erasing the account during mutateRemote prevents a late commit', async () => {
  await using like = await startLike(true);
  const other = like.openTab();
  await other.persistence!.ready;
  await other.persistence!.erase();
  like.respond();
  await expect(like.liked).rejects.toThrow(/disposed|erased/);
});

test.each(['update', 'create', 'nested update', 'nested create'] as const)(
  'rechecks a pending %s when a different tab changes record existence',
  async (change) => {
    const updating = change === 'update' || change === 'nested update';
    await using like = await startLike(true, change);
    const other = like.openTab();
    if (updating) {
      await other.mutations.deleteDraft();
    } else {
      await other.mutations.createDraft();
    }
    like.respond();
    await expect(like.liked).rejects.toThrow(updating ? /missing client record/ : /already exists/);
    const reopened = like.openTab();
    await reopened.request({ post: { id: '1', view: PostView } });
    expect(reopened.store.read('Post:1')?.bookmarked).toBe(false);
    if (updating) {
      expect(reopened.store.read('Draft:main')).toBeUndefined();
    } else {
      expect(reopened.store.read('Draft:other')?.body).toBe('Keep me');
    }
  },
);

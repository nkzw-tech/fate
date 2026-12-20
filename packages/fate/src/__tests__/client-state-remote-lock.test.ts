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
  roots: { draft: { id: 'main', type: 'Draft' } },
  typeExtensions: {
    Post: {
      defaults: () => ({ bookmarked: false }),
      view: dataView<{ bookmarked: boolean }>('Post')({ bookmarked: true }),
    },
  },
  types: {
    Draft: {
      defaults: (id) => ({ body: '', id }),
      view: dataView<{ body: string; id: string }>('Draft')({ body: true, id: true }),
    },
  },
});

/** Bookmarks a post in one tab, where the server doesn't answer the like until `respond()`. */
const startLike = async (persist: boolean) => {
  const storage = memoryStorage();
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
      likeAndBookmark: mutation('Post', {
        input: z.object({ id: z.string() }),
        resolve: async ({ input, mutateRemote, store }) => {
          store.update('Post', input.id, { bookmarked: true });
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
    liked,
    openTab,
    respond: response.resolve,
    async [Symbol.asyncDispose]() {
      response.resolve();
      await liked;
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

test.fails('with persistence, a draft saves while a client action waits for the server', async () => {
  await using like = await startLike(true);
  const saved = vi.fn();
  void like.tab.mutations.saveDraft().then(saved, () => {});
  await vi.waitFor(() => expect(saved).toHaveBeenCalledOnce());
});

test.fails('a new tab loads server data while a client action waits for the server', async () => {
  await using like = await startLike(true);
  const loaded = vi.fn();
  void like
    .openTab()
    .request({ post: { id: '1', view: PostView } })
    .then(loaded, () => {});
  await vi.waitFor(() => expect(loaded).toHaveBeenCalledOnce());
});

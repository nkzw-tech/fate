import { clientRoot, createClient, mutation, view, type Transport } from '@nkzw/fate';

type Post = {
  __typename: 'Post';
  author: string;
  id: string;
  liked: boolean;
  likes: number;
  photo: string;
  saved: boolean;
  title: string;
};

export const post: Post = {
  __typename: 'Post',
  author: 'Mina Tanaka',
  id: '42',
  liked: false,
  likes: 128,
  photo: '/tour/dawn.svg',
  saved: false,
  title: 'Fuji at dawn',
};

const types = [{ type: 'Post' }];
const roots = { post: clientRoot('Post') };

type Change = { fail?: boolean; field: 'saved' | 'liked'; id: string; value: boolean };
const mutations = { update: mutation<Post, Change, Partial<Post>>('Post') };
export const Reaction = view<Post>()({ liked: true, likes: true });
export const Bookmark = view<Post>()({ saved: true });
export type City = 'Tokyo' | 'Vienna';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Each browser owns its own store. Only the simulated server shares the like count.
export function createTour() {
  const liked = { Tokyo: false, Vienna: false };
  const events = new Map<City, () => void>();
  const reaction = (city: City) => ({
    id: post.id,
    liked: liked[city],
    likes: post.likes + Number(liked.Tokyo) + Number(liked.Vienna),
  });
  function connect(city: City) {
    let saved = false;
    const transport: Transport<{ update: { input: Change; output: Partial<Post> } }> = {
      async fetchById() {
        return [{ ...post, ...reaction(city), saved }];
      },
      async mutate(_key, change) {
        const { id } = change;
        if (change.field === 'saved') {
          await wait(700);
          if (change.fail) {
            throw new Error('Save failed');
          }
          saved = change.value;
          return { id, saved };
        }
        await wait(320);
        liked[city] = change.value;
        return reaction(city);
      },
      subscribeById(_type, _id, _select, _args, handlers) {
        events.set(city, () => handlers.onData(reaction(city)));
        return () => events.delete(city);
      },
    };
    const client = createClient<[typeof roots, typeof mutations]>({
      mutations,
      roots,
      transport,
      types,
    });
    client.write('Post', { ...post }, new Set(Object.keys(post)));
    return client;
  }
  const clients = { Tokyo: connect('Tokyo'), Vienna: connect('Vienna') };
  return {
    ...clients,
    async like(city: City, next: boolean, count: number) {
      const { error } = await clients[city].mutations.update({
        input: { field: 'liked', id: post.id, value: next },
        optimistic: { liked: next, likes: count + (next ? 1 : -1) },
        view: Reaction,
      });
      if (error) {
        throw error;
      }
      await wait(260);
      events.get(city === 'Tokyo' ? 'Vienna' : 'Tokyo')?.();
    },
    previewLike() {
      liked.Tokyo = !liked.Tokyo;
      for (const notify of events.values()) {
        notify();
      }
    },
    async save(saved: boolean, fail: boolean) {
      const { error } = await clients.Tokyo.mutations.update({
        input: { fail, field: 'saved', id: post.id, value: saved },
        optimistic: { saved },
        view: Bookmark,
      });
      if (error) {
        throw error;
      }
    },
  };
}

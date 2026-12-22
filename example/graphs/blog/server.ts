import { createFateServer, dataView, type Entity, list, reference } from '@nkzw/fate/server';
import { directory } from '../directory/.fate/graph.generated.ts';
import { memory } from '../memory.ts';

const posts = [
  { authorId: 'ada', id: '1', location: 'Nagano', title: 'Above the tree line' },
  { authorId: 'kai', id: '2', location: 'Naoshima', title: 'The last ferry home' },
  { authorId: 'ada', id: '3', location: 'Yakushima', title: 'A walk through the cedars' },
];

const post = dataView<(typeof posts)[number]>('Post')({
  author: reference(directory.User, { from: 'authorId' }),
  id: true,
  location: true,
  title: true,
});
export type Post = Entity<typeof post, 'Post'>;
export const Root = { posts: list(post) };

type Context = { directoryUrl: string; token: string };
export const fate = createFateServer({
  context({ adapterContext }: { adapterContext?: Context }) {
    if (!adapterContext) {
      throw new Error('Missing Directory connection.');
    }
    return adapterContext;
  },
  graphs: [
    {
      byId: ['User'],
      fetch(request, ctx) {
        request.headers.set('authorization', 'Bearer ' + ctx.token);
        return fetch(new Request(ctx.directoryUrl, request));
      },
      graph: directory,
      mutations: ['user.rename'],
    },
  ],
  roots: Root,
  sources: memory(post, posts),
});

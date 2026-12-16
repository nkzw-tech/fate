// oxlint-disable-next-line workspaces/no-absolute-imports -- Check the declarations that consumers import.
import {
  dataView,
  type FateRecord,
  reference,
  type SourceDefinition,
  type SourceRegistry,
} from '@nkzw/fate/server';

type User = { id: string; name: string };
type Post = { authorId: string | null; id: string };

const users: SourceDefinition<User> = {
  id: 'id',
  view: dataView<User>('User')({ id: true, name: true }),
};
const posts: SourceDefinition<Post> = {
  id: 'id',
  view: dataView<Post>('Post')({
    author: reference(users.view, { from: 'authorId' }),
    id: true,
  }),
};

export const source: SourceDefinition<FateRecord> = posts;
export const view: SourceDefinition<FateRecord>['view'] = posts.view;

const registry: SourceRegistry<unknown> = new Map();
registry.set(users, { byIds: async () => [] });
registry.set(posts, { byIds: async () => [] });

dataView<Post>('Post')({
  // @ts-expect-error The foreign key must exist on Post.
  author: reference(users.view, { from: 'typo' }),
});

/* __SERVER_TYPE__ */
import { view, type ViewRef } from '@nkzw/fate';
import { createFateClient } from '@nkzw/fate/client';
/* __TRPC_IMPORT__ */
import { Effect, Schema } from 'effect';
import { mutate, toAtom } from 'effect-fate';
import { Atom } from 'effect/reactivity';
import { Command, UiAtom, UiSchema } from 'effect/ui';
import { Html } from 'effect/ui/html';
/* __ENV_IMPORT__ */
/* __LOCAL_TYPE__ */

const client = createFateClient(__CREATE_FATE_OPTIONS__);
const PostView = view<Post>()({ author: { name: true }, id: true, likes: true, title: true });
const post = Atom.family((ref: ViewRef<'Post'>) =>
  toAtom(client.observeView(PostView, ref, { live: __LIVE__ })),
);

const pages = Atom.family((after: string) => {
  const request = toAtom(
    client.observeRequest({
      posts: {
        list: {
          args: { ...(after && { after }), first: 10 },
          items: { node: PostView },
          pagination: { hasNext: true, nextCursor: true },
        },
      },
    }),
  );
  return Atom.readable((get) => {
    const state = get(request);
    if (!state.data) {
      return state.status === 'error' ? 'error' : 'loading';
    }

    const { items = [], pagination } = state.data.posts ?? {};
    const posts = [];
    for (const { node } of items) {
      const row = get(post(node));
      if (row.status !== 'ready') {
        return row.status === 'error' ? 'error' : 'loading';
      }
      posts.push(row.data);
    }
    return { next: pagination?.hasNext && pagination.nextCursor, posts };
  });
});

const Like = { id: Schema.String };
const Message = UiSchema.TaggedEnum({
  Finished: { error: Schema.String },
  Liked: Like,
  Page: { after: Schema.String },
});
const like = Command.make('Like', { args: Like }, (input) =>
  mutate(() => client.mutations.post.like({ input, view: PostView })).pipe(
    Effect.match({
      onFailure: (error) =>
        Message.Finished({
          error: error._tag === 'Rejected' ? error.error.message : 'Could not like this post.',
        }),
      onSuccess: () => Message.Finished({ error: '' }),
    }),
  ),
);

export const App = Html.component({
  message: Message,
  model: Schema.Struct({ after: Schema.String, error: Schema.String }),
  name: 'Feed',
  reads: {
    page: { provider: UiAtom.family(pages, { name: 'Posts' }), select: (model) => model.after },
  },
}).make({
  init: () => ({ after: '', error: '' }),
  update: {
    Finished: ($, { error }) => ({ ...$.model, error }),
    Liked: ($, { id }) => $.run(like.make({ id })),
    Page: (_, { after }) => ({ after, error: '' }),
  },
  view: (h, { after, error }) => {
    const page = h.reads.page;
    if (typeof page === 'string') {
      return h.p(page === 'loading' ? 'Loading posts…' : 'Could not load posts. Reload to retry.');
    }
    const pending = h.isRunning(like);
    return h.div
      .class('nkzw-stack')
      .attr('data-nkzw-gap', '16')
      .children(
        h.div.class('intro').children(h.h1('A modern data client for the web.')),
        h.h2('Latest posts'),
        error && h.p.attr('role', 'alert').children(error),
        !page.posts.length && h.p('No posts yet.'),
        page.posts.map(({ author, id, likes, title }) =>
          h.article
            .class('nkzw-panel')
            .key(id)
            .children(
              h.div(h.h2(title), author?.name && h.small(author.name)),
              h.div
                .class('nkzw-row')
                .children(
                  h.span.class('nkzw-badge').children(likes + (likes === 1 ? ' like' : ' likes')),
                  h.button
                    .class('nkzw-button')
                    .disabled(pending)
                    .on('click', Message.Liked({ id }))
                    .children('Like'),
                ),
            ),
        ),
        page.next &&
          h.button
            .class('nkzw-button')
            .disabled(pending)
            .on('click', Message.Page({ after: page.next }))
            .children('Next page'),
        after &&
          h.button
            .class('nkzw-button')
            .disabled(pending)
            .on('click', Message.Page({ after: '' }))
            .children('First page'),
      );
  },
});

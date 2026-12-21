# Writing fate docs

Write as if you're building an app with the reader. In [Views](https://github.com/nkzw-tech/fate/blob/v1.3.1/docs/guide/views.md), we start with a `PostCard` that displays the title and content of a blog post. By the time we get to [Requests](https://github.com/nkzw-tech/fate/blob/v1.3.1/docs/guide/requests.md), we already have everything we need to display a list of posts.

Use the June 2026 guides as writing samples. Check the current APIs against the [example apps](./example/).

## Build on the same example

Let's say we want to show the author's name below the title. We can add `author: { name: true }` to `PostView` and render `post.author.name` in `PostCard`.

Now we want to show the author's name and profile picture next to each comment, too. That's a good time to introduce [view composition](./docs/guide/views.md#composing-views). Show how to define a `UserView` once and use it in both `PostView` and `CommentView`.

Give the reader enough code to try the first example. Include the imports and show which file you're editing when you move between components or from the client to the server. If the next example only changes the arguments to `useRequest`, show just that call.

Use headings like “Resolving a View with `useView`” so readers can find the example even if they don't know the name of the hook yet.

## Explain what happens

Talk to the reader directly. Use “you” for choices they can make and “we” when you're walking through an example together. Write fate in lowercase, even at the beginning of a sentence.

Be specific about what changes on screen. If you edit the title of a post, `PostCard` re-renders. What happens when someone likes the post? As long as `PostView` only selects `id`, `title` and `content`, the card won't re-render for that change.

Explain the return value where the reader uses it. For example, right after showing the button in [List Views](./docs/guide/list-views.md), you could write “When there are no more comments to load, `loadNext` is `null`, so we can hide the button.”

## Before you finish

1. Follow the guide from the beginning. Run the commands, type-check the examples and try the result in the app. Check that the links take you to the right section.
2. Read it again. Cut repeated setup and explanations that only restate the code. Keep the details that help someone decide what to do next.

Preview the docs with `vp run dev:docs`. If you change a page listed in the [README generator](./scripts/generate-readme.ts), run `vp run generate-readme` to update the README.

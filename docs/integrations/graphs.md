# Connecting fate Servers

Our blog stores an `authorId` on each post. Another fate app, Directory, knows which users we can see and how to display their names. We want to show the author's name below each post, reuse Directory's user card and load the whole page with one request from the browser.

We'll publish a graph from Directory and bind it to the blog's server. Both servers use the native fate protocol. The blog can use a native or Void client. If the other API doesn't run fate, use a [custom source](/integrations/server#references-between-custom-sources) instead.

## Try the example

Run the [two-server example](https://github.com/nkzw-tech/fate/tree/main/example/graphs) from the root of the fate repo with Node.js 26.12+ and Vite+.

```sh
vp install
vp run dev:graphs
```

Open Field Notes at `http://localhost:6011`. Change Ada's display name and click **Save name**. The first and third bylines update together. Kai's stays the same. In your browser's Network panel, you'll see one request to the blog's `/fate` endpoint to load the page and one to save the name.

The command generates Directory's graph first and then the blog's client. Both servers run in one Node process and communicate over HTTP. The [blog server](https://github.com/nkzw-tech/fate/blob/main/example/graphs/blog/server.ts) imports the generated contract. The [Directory server](https://github.com/nkzw-tech/fate/blob/main/example/graphs/directory/server.ts) owns the users and the rename mutation.

The demo gives every visitor Ada's temporary session and keeps changes in memory until you restart it. In your app, use each viewer's own credentials.

## Publishing a graph

In Directory's server entry, export the views that other apps can look up by ID. Here we're using the same `user` object we registered with `createFateServer`.

```ts
// directory/src/server.ts
import { dataView, list, type Entity } from '@nkzw/fate/server';

export const user = dataView<{ id: string; name: string }>('User')({
  id: true,
  name: true,
});
export type User = Entity<typeof user, 'User'>;
export const Root = { users: list(user) };
export const Graph = { User: user };
```

Register `Root` and your sources as usual. Every published view needs a stored `id` and an ID lookup. If `User` links to a team, include that team's view in `Graph` too. Directory still runs its own resolvers, argument validation and access checks.

```ts
// directory/vite.config.ts
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    fate({
      graph: { name: 'directory', types: './src/server.ts' },
      module: './src/server.ts',
      transport: 'native',
    }),
  ],
});
```

Run `pnpm exec fate generate`. Export `.fate/graph.generated.ts` from your package as `@acme/directory/graph`. Set `graph.file` to change the output path. The generated module imports the entity types from `graph.types` at compile time. For a separate package, point it at a public module that exports the types you ship. Rebuild the package when the views change. The blog never loads Directory's server code at runtime.

## Loading the author

On the blog server, use the published `User` in a `reference`. Keep the blog's existing adapter for posts.

```ts
// blog/src/views.ts
import { directory } from '@acme/directory/graph';
import { dataView, list, reference, type Entity } from '@nkzw/fate/server';

export const post = dataView<{ authorId: string; id: string; title: string }>('Post')({
  author: reference(directory.User, { from: 'authorId' }),
  id: true,
  title: true,
});
export type Post = Entity<typeof post, 'Post'>;
export const Root = { posts: list(post) };
```

Supply a function that sends each native request to Directory on behalf of the signed-in reader. Here our app's `context` provides a token for Directory.

```ts
// blog/src/server.ts
import { directory } from '@acme/directory/graph';
import { createFateServer } from '@nkzw/fate/server';
import { context, sources } from './app.ts';
import { Root } from './views.ts';

export * from './views.ts';

export const fate = createFateServer({
  context,
  fieldErrors: true,
  graphs: [
    {
      graph: directory,
      byId: ['User'],
      fetch(request, ctx) {
        const { pathname, search } = new URL(request.url);
        const target = new URL(pathname, 'https://directory.example');
        target.search = search;
        request.headers.set('authorization', 'Bearer ' + ctx.directoryToken);
        return fetch(new Request(target, request));
      },
    },
  ],
  roots: Root,
  sources,
});
```

The request has a placeholder origin and a path of `/fate`, `/fate/live` or `/fate-live`. Choose a fixed destination and preserve the query string, method, body, headers and abort signal. If both servers run together, you can pass the request to Directory's `createFateFetchHandler` with the appropriate viewer context.

**Each name in `byId` grants a direct lookup.** A reader can request any user ID through the blog, even without a post. Only bind types whose owner checks each viewer's access independently. Include every type reachable from the bound views. Loading a second page of a user's tickets or resolving a deferred field can start directly at that user.

If a page shows ten posts from three authors, fate groups matching selections into a lookup for three IDs. Selecting only the titles skips Directory entirely. Field arguments belong on the selected fields, such as `author.name`. The reference itself only uses the ID. Directory owns the order and cursors of its lists. A mixed feed on the blog can include `directory.User` alongside local views.

## Reusing a user card

Use the blog's generated client and existing provider. A shared component can import the public types and accept a regular ref.

```tsx
import type { User } from '@acme/directory/graph';
import { errorBoundary, useView, view, type ViewRef } from 'react-fate';
import type { Post } from './views.ts';

const UserView = view<User>()({ name: true });
export const PostView = view<Post>()({ author: errorBoundary(UserView), title: true });

function UserCard({ user }: { user: ViewRef<'User'> }) {
  const { name } = useView(UserView, user);
  return <span>{name}</span>;
}

export function PostCard({ post }: { post: ViewRef<'Post'> }) {
  const { author, title } = useView(PostView, post);
  return (
    <article>
      <h2>{title}</h2>
      {author.ok ? author.value && <UserCard user={author.value} /> : 'Author unavailable'}
    </article>
  );
}
```

When Directory omits a user, the title appears on its own. If Directory is offline, the card shows “Author unavailable” below the title. Enable `fieldErrors: true` on both servers to preserve individual [field errors](/guide/views#handling-field-errors) within an author.

## Choosing what belongs to each server

- Give each entity type one owner. Two unrelated `User:42` records would share the same ref. Use distinct public type names. You can bind multiple graphs in `graphs`.
- Publish concrete views and their ordinary relationships. Keep mixed lists on the host. Publishing a mixed list inside an imported view isn't supported.
- The blog owns its queries and root lists. Pass the complete resolver `input` to your adapter for a custom read. When a **local** mutation reads back a post, use `resolve({ ctx, selection })` and pass `input: selection` to the adapter. This carries the graph binding and transaction context.
- The host applies its `maxIds` and `maxOperations` limits to delegated reads across the request. Each server enforces its own limits. Delegation stops after eight hops. A request has a 30-second deadline starting at its first delegated read.

## Renaming an author

Let's let authors edit their own names from the blog. Directory already has a `user.rename` mutation that checks the viewer, updates the user and returns a `User` with its ID. Publish the mutation alongside the view.

```ts
// directory/vite.config.ts, inside fate({ ... })
graph: {
  name: 'directory',
  types: './src/server.ts',
  mutations: ['user.rename'],
},
```

Run `pnpm exec fate generate` in Directory. The generated graph uses the type of your server export to infer the mutation's input and result. If `graph.types` points at a separate public module, include `export type { fate, User } from './server.ts'` there. Use `fateServer` if that's your server's export name.

Add `mutations: ['user.rename']` next to `byId: ['User']` in the blog's Directory binding. Only mutations listed on both sides are available. Each must return a bound entity type. Keep names distinct across graphs and local mutations.

Regenerate the blog's client. Use the same [mutation or action](/guide/actions) you would use for a local edit.

```tsx
import type { User } from '@acme/directory/graph';
// blog/src/RenameButton.tsx
import { useFateClient, view } from 'react-fate';

const UserView = view<User>()({ name: true });

export function RenameButton({ name }: { name: string }) {
  const client = useFateClient();
  return (
    <button onClick={() => client.mutations.user.rename({ input: { name }, view: UserView })}>
      Save name
    </button>
  );
}
```

The blog returns the ID and selected fields. Every card showing that author now sees the new name. Without a selection you get the ID. Directory runs the mutation and controls who may write. A failed result field can still belong to a committed write. The blog preserves that distinction and the owner's optimistic revision.

### Retrying a saved edit

For [persisted mutations](/guide/persistence), configure idempotency in Directory. The blog's persistence key must match the scope Directory derives from the authenticated viewer. Directory stores the receipt in the same transaction as the name change. If the reply gets lost, retries and receipt lookups go back to Directory with the same mutation ID. The blog doesn't need a receipt store for those writes.

If the apps use different scopes, omit this mutation from the client's `durableMutations` list. You can still call it online. A mutation belongs to one server. There is no transaction across the two databases.

## Receiving live updates

Configure [subscription authorization](/guide/live-views#authorizing-subscriptions) on both servers. The blog checks each subscription before forwarding it. Directory checks it again as the viewer.

A Void host keeps local subscriptions on `/fate-live`. For imported subscriptions, mount the same `defineVoidFateRoute` handlers at `/fate/live` too. With the [standard Void routes](/integrations/void), add the following file.

```ts
// blog/routes/fate/live.ts
export { GET, POST } from '../fate.ts';
```

### Directory uses native live streams

Add `live: true` to the Directory binding. Subscriptions share one upstream stream per connected viewer. The native stream and its control requests must reach the same server instance. If Directory loses events, the client refreshes the affected selections on reconnect.

### Directory uses Void live streams

Upgrade Void in both the blog server and its browser bundle to the release that includes `forwardLiveStream`. If the blog accepts fewer subscriptions per request than Directory, the updated browser client retries an oversized request in smaller batches. Older clients can lose those subscriptions. If you deploy the browser separately, update it before enabling forwarding.

Generate Directory's graph with `transport: 'void'` and configure the [Void live route](/integrations/void) in Directory. In the blog's server, import the helper and set it on the binding.

```ts
// blog/src/server.ts
import { forwardLiveStream } from 'void/live';

// Inside createFateServer({ ... }), using the viewer-aware fetch above
graphs: [
  {
    graph: directory,
    byId: ['User'],
    fetch: fetchDirectory,
    live: forwardLiveStream,
  },
],
```

The blog needs a live bus and a `live.authorize` policy. The browser opens one stream per active Void owner through `/fate/live?graph=directory`. The blog forwards it to Directory's `/fate-live` with the connection ID. The host can serve the stream and its control requests on different workers. The browser uses EventSource, so the host must be able to identify the viewer on the initial GET without custom headers.

Directory publishes IDs and changed field names. When a selected field changes, the client reads the record through the blog. An unrelated change or a deletion needs no extra read. Revoke existing subscriptions in Directory. A Void host's `onLiveStatus` describes its local stream. Imported streams report failures through the usual live error handler.

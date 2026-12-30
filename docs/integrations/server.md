# Server Integration

Now that we have defined our client views, let's connect them to a backend. fate supports three approaches:

- Native HTTP with any Fetch-compatible server.
- tRPC for an existing tRPC backend.
- [GraphQL](/integrations/graphql) for an existing GraphQL API.

The Prisma and Drizzle adapters turn your server data views into database queries. Both work with native HTTP and tRPC.

## Conventions & Object Identity

fate expects that data is served by a backend that follows these conventions:

- A `byId` query for each data type to fetch individual objects by their unique identifier (`id`).
- A `list` query for fetching lists of objects with support for pagination.

Each object needs an ID and a type name (`__typename`, such as `Post` or `User`). fate uses them to share the object between views in the client cache.

> [!NOTE]
> You can adopt _fate_ incrementally in an existing tRPC codebase without changing your existing schema by adding these queries alongside your existing procedures.

## Data Views

Since clients can send arbitrary selection objects to the server, we need to implement a way to translate these selection objects into database queries without exposing raw database queries and private data to the client. On the client, we define views to select fields on each type. We can do the same on the server using fate data views and the `dataView` function from `@nkzw/fate/server`.

Create a `views.ts` file next to your server entry that exports the data views for each type. The same data view shape works with both Prisma model types and Drizzle row types:

::: code-group

```tsx [Prisma]
import { dataView, type Entity } from '@nkzw/fate/server';
import type { User as PrismaUser } from '../prisma/prisma-client/client.ts';

export const userDataView = dataView<PrismaUser>('User')({
  id: true,
  name: true,
  username: true,
});

export type User = Entity<typeof userDataView, 'User'>;
```

```tsx [Drizzle]
import { dataView, type Entity } from '@nkzw/fate/server';
import type { UserRow } from '../drizzle/schema.ts';

export const userDataView = dataView<UserRow>('User')({
  id: true,
  name: true,
  username: true,
});

export type User = Entity<typeof userDataView, 'User'>;
```

:::

Now that we apply `userDataView` to the `byId` query, the server limits the selection to the fields defined in the data view, keeping private fields hidden from the client, and providing type safety for client views:

```tsx
const UserData = view<User>()({
  // Type-error + ignored during runtime.
  password: true,
});
```

## Data View Composition

Similar to client-side views, data views can be composed of other data views:

```tsx
export const postDataView = dataView<PostItem>('Post')({
  author: userDataView,
  content: true,
  id: true,
  title: true,
});
```

## Data View Lists

Use the `list` helper to define list fields:

```tsx
import { list } from '@nkzw/fate/server';

export const commentDataView = dataView<CommentItem>('Comment')({
  content: true,
  id: true,
});

export const postDataView = dataView<PostItem>('Post')({
  author: userDataView,
  comments: list(commentDataView, { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
});
```

We can define extra root-level lists and queries by exporting a `Root` object from our `views.ts` file using the same view syntax as everywhere else:

```tsx
export const Root = {
  categories: list(categoryDataView, { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
  commentSearch: {
    procedure: 'search',
    view: list(commentDataView, { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
  },
  events: list(eventDataView, { orderBy: [{ startAt: 'asc' }, { id: 'asc' }] }),
  posts: list(postDataView, { orderBy: { createdAt: 'desc', id: 'desc' } }),
  viewer: userDataView,
};
```

Use `list(...)` for a list resolver and a plain data view for a standard query. In the native protocol, the root key is the operation name used by the client. In the tRPC adapter, `procedure` can point that root at a specific router procedure.

If you pass `after` or `before` without a page size, fate requests 20 items. This works for nested Prisma and Drizzle lists, too. The adapter reads one more row to find out if there's another page.

Each `list(...)` can have its own ordering. For example, the feed can show newest posts first while comments use oldest first. Without `orderBy`, fate sorts by `id asc`. It also adds `id asc` as a tie-breaker when your ordering doesn't include `id`. Use an array when ordering by several fields.

For the above `Root` definitions, you can make the following requests using `useRequest`:

```tsx
const query = 'Apple';

const { posts, categories, viewer } = useRequest({
  // Explicit Root queries:
  categories: { list: categoryView },
  commentSearch: { args: { query }, list: commentView },
  events: { list: eventView },
  posts: { list: postView },
  viewer: { view: userView },

  // Queries by id, if those entities have a `byId` query defined:
  post: { id: '12', view: postView },
  comment: { ids: ['6', '7'], view: commentView },
});
```

### Views that refer to each other

Let's give each category a parent and a list of children. In `views.ts`, use getters for both fields so fate reads them after `categoryDataView` exists.

```ts
import { dataView, list, type DefinedDataView, type Entity } from '@nkzw/fate/server';

type CategoryItem = {
  children?: Array<CategoryItem>;
  id: string;
  name: string;
  parent?: CategoryItem | null;
};
type CategoryView = DefinedDataView<CategoryItem, { id: true }>;

export const categoryDataView = dataView<CategoryItem>('Category')({
  get children(): CategoryView {
    return list(categoryDataView, { orderBy: { name: 'asc' } });
  },
  id: true,
  name: true,
  get parent(): CategoryView {
    return categoryDataView;
  },
});

export type Category = Entity<
  typeof categoryDataView,
  'Category',
  { children: Array<Category>; parent: Category | null }
>;
```

Give the getters a return type so TypeScript can infer the other fields on `categoryDataView`. The last argument to `Entity` gives the parent and each child the full `Category` type. A client view can now select `parent: { parent: { name: true } }` to show the grandparent's name.

When two views refer to each other, only the first one needs a getter for the view you define later.

### Lists with Several Types

Let's add a `search` list that returns both posts and users. Pass a data view for each type to `list`, along with a query that finds the results for each page. The data view keys match the type names, and each view selects `id`. The `typeName` gives the combined type its own name in the generated client.

Mixed-list membership grants access through the list query. Register an authorized standalone read for members that need direct by-ID lookups, including deferred reads.

```tsx
import { list } from '@nkzw/fate/server';

export const Root = {
  search: list(
    { Post: postDataView, User: userDataView },
    {
      query: querySearch,
      typeName: 'SearchResult',
    },
  ),
};
```

Your `querySearch` function receives `args`, `ctx`, `cursor`, `direction`, and `take`. Return up to `take` entries in display order, starting after the cursor for forward pagination or ending before it for backward pagination. Each entry has a `__typename`, a string `id`, and a unique nonempty string `cursor`. Include each `(__typename, id)` pair once across the results. `take` includes one extra entry so fate can tell whether there's another page. fate fetches the selected fields in batches for each type and applies the permissions from its data view.

For native HTTP, pass `Root` to `createFateServer`. For tRPC, use `fate.procedures` and register the router as `searchResult` in `appRouter`.

```tsx
const searchResultRouter = router(fate.procedures({ view: Root.search }));
```

To use a different router name, set `router` on the entry in `Root`, for example `search: { router: 'search', view: searchList }`. On the client, use [`viewFor` to compose the views](/integrations/graphql#views-on-unions-and-interfaces) for the search results.

Live membership events refresh mixed lists through the same scoped query. This applies the subscriber’s access rules and reloads the fields selected by each view.

### Custom lists on a record

Let's say anyone can look up a user's profile, but only you can see your open threads. We'd like to request `viewer.threads` without looking up our own user ID first. Use `queryByOwner` when you need to decide which items belong in a list or how to sort them yourself.

```tsx
import { dataView, list } from '@nkzw/fate/server';

const members = { Thread: threadDataView };

export const userDataView = dataView<User>('User')({
  id: true,
  threads: list<typeof members, AppContext>(members, {
    typeName: 'ThreadItem',
    async queryByOwner({ ctx, cursor, direction, ownerIds, take }) {
      // A public User record can still have private threads.
      if (!ownerIds.includes(ctx.userId)) {
        return new Map();
      }

      const rows = await findOpenThreads(ctx.userId, { cursor, direction, take });
      const entries = rows.map(({ cursor, id }) => ({
        __typename: 'Thread' as const,
        cursor,
        id: String(id),
      }));
      return new Map([[ctx.userId, entries]]);
    },
  }),
});
```

In this example, `ownerIds` contains the IDs of the users whose threads we're loading. We only look up threads for the signed-in user. Anyone we leave out of the map gets an empty list.

fate calls `queryByOwner` once for each selected list field with the distinct IDs as strings, the field's `args` and the same pagination arguments for each user. If you can read several users' lists, fetch them together and return the entries for each user in display order. Apply `take` **to each user**, including the extra row that tells fate whether there's another page.

fate groups the visible entries by type and loads them through the registered sources. Implement `byIds` on a custom source to load several threads at once.

Now we can define `viewer`. Pass the entire `input` along so the source gets the pagination arguments and can handle field errors.

```tsx
import type { SourceInput } from '@nkzw/fate/server';

const viewer = {
  type: 'User',
  resolve: ({ ctx, input }: { ctx: AppContext; input: SourceInput }) =>
    sources.resolveById({ ctx, id: ctx.userId, input, view: userDataView }),
};
```

When you load the next page or refresh the list, fate looks up the user by ID. Check access in `queryByOwner` every time. With tRPC, register a by-ID procedure for the user.

When someone closes a thread, call `live.connection('User.threads', { id: userId }).invalidate()` to refresh the list. [Check access to this user's threads](/guide/live-views#authorizing-subscriptions) separately from broadcasts. The generated transport knows this is a mixed list. If you wrote your own HTTP transport, include `mixedLists: ['User.threads']`.

#### Updating one thread in place

Suppose we sort open threads by creation date. Renaming a thread won't move it. With the native server or Void, we can add `lookup` next to `queryByOwner` to load just that thread when its title changes.

```ts
async lookup({ args, changed, ctx, id, ownerId }) {
  if (ownerId !== ctx.userId || args?.search || changed?.length !== 1 || changed[0] !== 'title') {
    return;
  }

  const thread = await findOpenThread(ctx.userId, id);
  return thread?.cursor;
},
```

Use the same permissions and filters as `queryByOwner`. Treat `id`, `nodeType` and `changed` as request input. Always verify that the signed-in user can still see the thread in this list. Return its current cursor only when you know its position is stable. For example, a rename could change the results of a search, so we skip the shortcut above.

After saving the title, publish to the matching list.

```ts
live.connection('User.threads', { id: userId }).updateNode('Thread', threadId, {
  changed: ['title'],
});
```

fate loads the selected fields through the thread source. The client updates the thread only if it's already on the page with the same cursor. Otherwise, or if `lookup` is missing or returns no cursor, fate refreshes the list. With Void, subscribers can see the ID and changed field names, so only publish to a topic whose readers may see them.

### References between custom sources

If a post stores its author's ID and another API serves the user, declare `author` as a `reference`. The client selects `author.name` like any other nested field.

```ts
import { dataView, reference, type SourceRegistry } from '@nkzw/fate/server';

const user = dataView<{ id: string; name: string }>('User')({ id: true, name: true });
const post = dataView<{ authorId: string | null; id: string; title: string }>('Post')({
  author: reference(user, { from: 'authorId' }),
  id: true,
  title: true,
});

const posts = { id: 'id', view: post };
const users = { id: 'id', view: user };
const registry: SourceRegistry<AppContext> = new Map();
registry.set(posts, {
  byIds: ({ ctx, ids }) => ctx.api.posts(ids),
});
registry.set(users, {
  byIds: ({ ctx, ids, plan }) => ctx.api.visibleUsers(ids, plan.root.selectedFields),
});
```

If three posts have the same `authorId`, fate only asks the user API for that ID once for this page. The post source can use `plan.root.selectedFields` to find the columns it needs, including `authorId`. The user source gets its own selection and arguments. fate groups IDs at each level as you follow more references.

What if your API returns a different shape?

- For `{ id: 'p1', author: { id: 'u1' } }`, use `author: reference(user)`.
- If the post already includes the author, use `author: user`.
- For a list of records, see [custom lists on a record](#custom-lists-on-a-record).

Register exactly one source for the referenced view in the same registry. Its `byIds` handler can return rows in any order as long as each has an `id`. Leave out users the viewer can't see. If the post has no author ID or the handler omits that user, `author` is `null`.

Even a request for just `author.id` goes through the handler. Adding the reference doesn't expose a separate query or subscription for users. Pass the whole resolver `input` along so compatible reads in a native request without mutations can share rows. Each selection still gets its own access checks.

A [memo](#data-view-resolvers) can follow several references. To show the author's team name, select `{ author: { team: { name: true } } }`. Select `id` if you only need the ID. You can't mix references with embedded relationships or lists along the same path in a memo.

### Returning a row with a failed field

Suppose the post API returns the title but couldn't look up the author's ID. With [field errors](/guide/views#handling-field-errors) enabled on the native server, return a `partialRow` from your source. The post can still render and the boundary on `author` can show a fallback.

```ts
import { FateFieldError, partialRow } from '@nkzw/fate/server';

registry.set(posts, {
  byIds: async ({ ctx, ids }) =>
    (await ctx.api.posts(ids)).map(({ id, title, authorId, authorLookupFailed }) =>
      authorLookupFailed
        ? partialRow(
            { id, title },
            { authorId: new FateFieldError('UNAVAILABLE', 'Author unavailable') },
          )
        : { id, title, authorId },
    ),
});
```

Put successful fields and the row's `id` in the first argument. Use the second for failed source fields. Here, fate skips the lookup for that row and reports the error at `author`. A post with no author still returns `authorId: null`. You can also return a partial row inside an embedded list.

Use `partialRow` whenever a loader reports a failure. Putting an error object directly in the data can give a resolver the wrong value. Reading a failed field on a partial row throws. A dependent resolver or memo gets a generic field error, so a hidden input's message stays private. A failed authorization input aborts the read. Use [declared authorization inputs](#authorizing-a-field) so unrelated failures can stay local to their fields.

### Batching reads by ID

If two components request different users with the same `UserView`, the native client can send both requests together. Prisma and Drizzle can then look up both IDs in one query. This works when the source, selection and arguments match and the request contains no mutations. Each operation still checks field permissions and gets the rows in the order it requested. Drizzle splits large SQLite queries to stay within D1's [parameter limit](https://developers.cloudflare.com/d1/platform/limits/).

Aliases on the same mixed-list member can also share a lookup when the source, selection, arguments and selected columns match. Each alias still runs its own field authorization and resolution. Dynamic selections with nested ORM filters run separately.

Custom sources can opt in when their backend supports bulk lookups.

```ts
registry.set(users, {
  batchByIds: true,
  byIds: ({ ctx, ids, plan }) => ctx.api.visibleUsers(ids, plan.root.selectedFields),
});
```

Return rows with an `id` in any order. Omit missing or inaccessible records. Throwing fails every operation sharing the lookup, so leave batching off if errors need to be isolated per operation. Direct calls to `resolveSourceByIds` keep the source's ordering and run independently.

## Native fate protocol

Create a source adapter for your ORM, pass it to `createFateServer`, and add a route for the HTTP handler:

```tsx
import { createFateServer, createHonoFateHandler, type SourceInput } from '@nkzw/fate/server';
import { createPrismaSourceAdapter } from '@nkzw/fate/server/prisma';
import { Hono } from 'hono';
import type { AppContext } from './context.ts';
import { prisma } from './prisma.ts';
import { Root, userDataView } from './views.ts';

export { Root } from './views.ts';

const sources = createPrismaSourceAdapter<AppContext>({
  prisma: (ctx) => ctx.prisma,
  views: Root,
});

export const fate = createFateServer({
  context: async ({ adapterContext }) => ({
    prisma,
    request: adapterContext.req.raw,
    sessionUser: await getSessionUser(adapterContext.req.raw),
  }),
  queries: {
    viewer: {
      resolve: ({ ctx, input }: { ctx: AppContext; input: SourceInput }) =>
        sources.resolveById({
          ctx,
          id: ctx.sessionUser.id,
          input,
          view: userDataView,
        }),
    },
  },
  roots: Root,
  sources,
});

const app = new Hono();
const handler = createHonoFateHandler(fate);

app.post('/fate', handler);
app.all('/fate/live', handler);
```

Configure the Vite plugin with the native transport:

::: code-group

```tsx [React]
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    fate({
      module: '@your-org/server/fate.ts',
      transport: 'native',
    }),
  ],
});
```

```ts [Vue]
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { fate } from 'vue-fate/vite';

export default defineConfig({
  plugins: [
    vue(),
    fate({
      module: '@your-org/server/fate.ts',
      transport: 'native',
    }),
  ],
});
```

:::

Client generation runs the server module in Node. It uses your Vite aliases, `ssr.noExternal` rules, and the `resolveId` and `load` hooks of active app plugins to load virtual modules. Keep runtime-only work such as [accessing Worker bindings](/integrations/cloudflare#worker-bindings-during-client-generation) inside request handlers.

With the native transport, the Vite plugin handles the HTTP transport setup. If you need to create a client manually, use `createFateClient` with the same route:

::: code-group

```tsx [React]
import { createFateClient } from 'react-fate/client';

const client = createFateClient({
  url: '/fate',
});
```

```ts [Vue]
import { createFateClient } from 'vue-fate/client';

const client = createFateClient({
  url: '/fate',
});
```

:::

When you like a post and fetch the feed at the same time, the native and Void clients send two separate requests. Either one can finish first. If the feed needs to include your like, `await` the mutation before requesting the posts. An expensive read can't cause the server to reject the mutation, but mutations sent together share a [complexity limit](#limiting-request-complexity).

Use the `/fate/live` route for [Live Views](/guide/live-views).

Native request batches and live control POSTs require `Content-Type: application/json`. The built-in client sets it automatically. A missing or unsupported media type returns HTTP 415 before fate reads the body. If your app uses cookies for authentication, restrict credentialed CORS to trusted origins and keep your [CSRF protection](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) in place.

### Batching reads across browser tasks

By default, fate sends queued reads in the next microtask. If separate Suspense boundaries hydrate in consecutive browser tasks, try `<VoidFateClient batchAcrossTasks streaming>` or pass `batchAcrossTasks: true` to the generated HTTP client or `createHTTPTransport`.

fate checks the queue in successive browser tasks. It sends the batch after two checks without new reads or at the first check 5 ms after the first read, whichever comes first. A busy browser can delay those checks. A mutation flushes waiting reads and goes out separately. Server rendering and live subscription controls are unaffected.

Leave this option off if your reads already batch together or if one read depends on another. Even a single read waits for the checks.

### Streaming batched reads

Suppose your home page shows the current user and a feed. If the feed takes a second to load, we can show the user menu as soon as the viewer query finishes. Put each component under its own `Suspense` boundary and call `useRequest` in each one. A single `useRequest` still waits for everything it asks for.

In the server example above, add `streaming: true` to `createFateServer`. In the app, enable it on the [generated client](#native-fate-protocol) too.

```ts
import { createFateClient } from 'react-fate/client';

const client = createFateClient({
  streaming: true,
  url: '/fate',
});
```

You can also set `streaming` on `createHTTPTransport` or use `<VoidFateClient streaming>`. Streaming is off by default on both sides.

When two or more reads share a POST, the client sends `Accept: application/x-ndjson, application/json`. The server creates one context and sends each complete result on its own line as it finishes. Reads that share a database lookup still wait for it together. Single reads, batches containing mutations and servers without streaming use ordinary JSON.

If a read fails, the other reads can still finish. If the stream ends early, completed results stay in the cache and unfinished reads reject. Canceling one read leaves the others running.

**Check your server setup before enabling streaming.** `handleRequest` can return while resolvers are still running. Keep database connections available until those reads finish, even if the browser disconnects. Make sure your proxy forwards each line as it arrives. A proxy that buffers the response makes the panels wait for the slowest read again.

### How large can a request be?

The native client sends reads and mutations separately. Each POST, including a request to change live subscriptions, has its own limits. You can adjust them on `createFateServer` with positive integers.

| Option          | Default | What counts                                                                    |
| --------------- | ------- | ------------------------------------------------------------------------------ |
| `maxBodyBytes`  | 1 MiB   | The size of the request body as it arrives.                                    |
| `maxOperations` | 250     | The number of operations in the request.                                       |
| `maxIds`        | 1,000   | All IDs across `byId` reads in a native or Void request, including duplicates. |

If we load 600 posts and 500 users together, the server rejects the batch with HTTP 413 before creating the context. The native HTTP and Void clients retry the two reads separately. Each request gets its own context.

The same happens when a batch exceeds the body or operation limit. The client halves the batch until each request fits, sending at most two retries at a time per original batch. A single read for 1,100 IDs still fails. Split the IDs yourself in that case. The client never splits a batch of mutations.

Generated tRPC procedures check `maxIds` for each `byId` call, even when several calls share an HTTP request. The default is also 1,000. You can change it on `createPrismaFate`, `createDrizzleFate` or `createSourceProcedures`.

### Validating query and list arguments

If someone searches for `"   "`, we can skip the database query. On native and Void servers, add an `args` schema to a custom query or list just like you'd add an `input` schema to a mutation. Here we'll trim the username and search term and require at least one character.

```ts
import { z } from 'zod';

const server = createFateServer({
  queries: {
    userByName: {
      args: z.strictObject({ username: z.string().trim().min(1) }),
      resolve: ({ input }) => findUser(input.args.username),
    },
  },
  lists: {
    search: {
      args: z.strictObject({ term: z.string().trim().min(1) }),
      resolve: ({ input }) => searchPosts(input),
    },
  },
  roots: Root,
  sources,
});
```

Searching for `"  fate  "` passes `"fate"` to `searchPosts` as `input.args.term`. Searching for spaces alone returns `VALIDATION_ERROR` without calling `searchPosts`. Other reads in the same batch can still succeed.

You can use any Standard Schema validator or an object with a `parse(value)` method. Both can be asynchronous. The schema gets the arguments you passed to the query or `{}` if you left them out. Return a plain object. `InferFateAPI` uses the input type of a typed Standard Schema, and the resolver receives its output, including defaults and transformations.

For a list, only include the filters in your schema. If you request ten search results, fate handles `first: 10` separately and adds it back after validating `term`. It applies [`maxPageSize`](#limiting-page-sizes) and handles `last`, `after`, `before` and `cursor` the same way. Leave those names out of the schema's output.

fate also validates filters before checking access to a live list. Void picks the channel before validation, so trim the search term on the client before subscribing. If applying a default or transforming a value changes the channel, Void refuses the subscription.

Without a schema, your resolver gets the original arguments. You can also [validate arguments on a field](#validating-field-arguments).

### Timing server operations

If the `viewer` query and the posts take 300 ms together, which one should we speed up? Pass `onOperation` to `createFateServer` to time each read and mutation separately, even when they share a request.

```ts
const fate = createFateServer({
  ...serverOptions,
  onOperation({ ctx, kind, name }) {
    const start = performance.now();
    return ({ committed, error }) => {
      const duration = performance.now() - start;
      ctx.timings.push(duration);
      logger.info({ committed, duration, error: error?.code, kind, name });
    };
  },
});
```

Create a fresh `timings` array in your request context. For a buffered response, the callbacks run before `handleRequest` resolves, so you can use the durations in a `Server-Timing` header. With streaming, each callback runs as its result becomes ready. The headers have already been sent.

For a by-ID read, `name` is the entity type. You also get the selected paths in `select`. Treat names and paths as user input and keep them out of response headers. The observer receives no arguments, record IDs or mutation inputs.

A successful operation has no `error`. If the write succeeded but its result failed, you get both `error.code` and `committed: true`. A saved mutation can replay a receipt, so a success doesn't imply a new write. fate ignores listener errors and doesn't wait for asynchronous logging.

### Reporting unexpected errors

If the posts load but the `viewer` query throws, the entire batch can still return HTTP 200. Pass `onError` to `createFateServer` to report the original error to your monitoring service without changing what the client sees.

```ts
const fate = createFateServer({
  ...serverOptions,
  onError(error, { kind, name, field }) {
    logger.error({ error, kind, name, field });
  },
});
```

The second argument is a `FateServerFailure` from `@nkzw/fate/server`. For a failed `viewer` query, `kind` tells you it was a query and `name` tells you which one. For a by-ID read, `name` is the type. `kind` can also identify a subscription or the entire `request`, for example if creating the context failed. With `fieldErrors: true`, `field` tells you which field failed.

Each failed operation or field is reported separately, even when two operations share a source read. The metadata omits requests, inputs, arguments and record IDs. The original error can still contain sensitive data.

fate skips `FateRequestError` and `FateFieldError`. It doesn't log by default, wait for the handler to finish or propagate errors from the handler. On runtimes that stop work after sending the response, use the runtime's `waitUntil` API to keep asynchronous reporting alive.

### Limiting request complexity

Even if we limit each page to 100 items, a request for 100 posts with 100 comments each could still load 10,000 comments. Set `complexity` on `createFateServer` to limit the work of the whole request. This works with native HTTP and [Void](/integrations/void#server-setup).

```ts
export const fate = createFateServer({
  complexity: {
    breadth: 300,
    complexity: 20_000,
    depth: 20,
  },
  maxPageSize: 120,
  roots: Root,
  sources,
});
```

Try a smaller example. Ask for two posts with three comments each and select just `comments.id`. We're asking for two posts, six comments and six comment IDs. That's a cost of **14**. If we add `comments.body`, we already counted the comments, so we only add six for the text.

| Limit        | What fate counts                                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `depth`      | The longest selection path. The operation root has depth 1.                                                                                     |
| `breadth`    | The total number of operation roots and selected fields in the batch. Shared paths count once per operation. Distinct aliases count separately. |
| `complexity` | The same roots and fields, weighted by the estimated number of records at each level.                                                           |

The three limits are optional. Use positive safe integers. If you leave out `complexity`, fate skips the estimate. New HTTP and Void apps use the settings above. The Prisma and Drizzle tRPC starters limit pages to 120 items, HTTP batches to 32 operations and bodies to 1 MiB. Set your own limits in existing apps.

fate uses the page size after applying [`maxPageSize`](#limiting-page-sizes), or the number of IDs for a by-ID read. It counts at least one item at each level. Without a page size or a maximum, fate estimates ten rows for a nested list even though the database can return more. For mixed lists it counts the fields you select on every type.

If a memo reads `title` and you also select `title` on the same view, fate counts it once. Fields that only the memo reads add to the cost but don't change the depth or breadth.

The estimate uses registered data views. For custom queries and lists, declare the result `type` when there is no matching root, and set `defaultSize` if a custom list uses a different default. Fields without a known view still count, but fate cannot infer the work inside a resolver. Limit expensive custom queries in the resolver too.

#### What happens when a request is too large?

Try opening your busiest page and reconnecting after a live update. If a batch exceeds `depth` or `breadth`, fate rejects it with `BAD_REQUEST` before creating the context or running a resolver. A batch of two or more reads gets HTTP 413 so the client can [retry smaller batches](#how-large-can-a-request-be). A single read or a batch containing a mutation gets HTTP 400.

The same usually happens when the estimated cost is too high. If you're retrying a [saved mutation](/guide/persistence#server-deduplication), fate can still create the context and check for a receipt. Returning a saved result doesn't run the resolver again. If the remaining operations still cost too much, fate returns the saved results and rejects the rest without running them.

For a live subscription, fate estimates the cost of reading one updated record, including any nested lists. It checks when you subscribe or reconnect, so individual updates don't have to repeat the calculation. On HTTP 400 or 413 the native client splits the batch so other subscriptions can still start. A single subscription that's too expensive gets HTTP 400. Unsubscribing is free.

Even with `complexity` turned off, native requests and live controls allow up to 64 fields in one path and 16,384 path segments per operation, including repeated paths. Mixed lists use the same limits. Each read can have up to 64 groups of fields that can be fetched together without conflicting aliases, across all mixed list members and nested reads. Selections without aliases don't use this limit. Split larger selections across requests.

### Limiting page sizes

If we set `maxPageSize: 500` on `createFateServer` and request `first: 1000`, we'll get up to 500 items. Check `hasNext` and use `nextCursor` to load the rest. For `last`, use `hasPrevious` and `previousCursor`.

The limit is optional and applies to each list separately, including nested lists, mixed lists and lists you load with `queryByOwner`. It works the same way when you request a list as part of a mutation result. Invalid arguments like a negative size or specifying both `first` and `last` still fail with `BAD_REQUEST`.

With a maximum configured, nested lists without pagination arguments get up to 20 items, or fewer if the maximum is smaller. Without a maximum those unpaginated nested relations still return all rows.

You can set the same option on the Prisma and Drizzle adapters, including `createPrismaFate` and `createDrizzleFate`. When both server and adapter specify a maximum, the smaller one applies. Standalone resolvers accept `createResolver({ maxPageSize, ... })` and tRPC procedures can use `withConnection(procedure, { maxPageSize })`.

#### Returning a list from a mutation

If we add a comment and ask for the updated list of comments, fate applies the limit before calling the mutation resolver. With `maxPageSize` enabled, register a data view for each native or Void mutation's result `type`. Registering it on the source adapter is enough. You don't have to expose a public by-ID query.

Forward `select` and `selectionArgs` together to your adapter. The latter contains the adjusted page sizes, including those for lists read by memos. When retrying a saved mutation, fate checks for a receipt first. New work still counts toward the [request limit](#limiting-request-complexity).

Forward the resolver's `input` when reading through a source. With a maximum configured, custom native list resolvers, `withConnection` queries and mixed list queries receive the effective `first` or `last` in their arguments, even if the caller omitted the size. For custom database queries, honor the supplied `take` (including the lookahead row) or enforce your own limit. A page limit does not bound the total work of an entire request.

#### Refreshing a live list

If you loaded three pages before going offline, fate tries to refresh all three together when you reconnect. If the server limits the page size, fate follows the new cursors in both directions from the starting cursor. A preview of the same list may need its own request to keep its cursors. You'll see the previous items until the refresh finishes.

The native HTTP client sends these larger reads separately so they don't count against another request's limit. If the server returns HTTP 400 or 413, fate goes back to the original page size for the rest of the refresh.

### Sharing a server context

Inline query, list and mutation resolvers infer `ctx` from the server's `context` callback. To use the same required context in data views defined in other modules, export a set of helpers for that server.

```ts
import { createFateServerTypes } from '@nkzw/fate/server';

type Context = { viewer: { id: string } };
export const { createFateServer, dataView, memo, resolver } = createFateServerTypes<Context>();

export const user = dataView<{ id: string }>('User')({
  id: true,
  isViewer: resolver<{ id: string }, boolean>({
    resolve: (user, ctx) => user.id === ctx.viewer.id,
  }),
});
```

Use the returned `createFateServer` to require a matching `context` callback. When calling `createResolver` or `createSourcePlan` directly, pass `ctx` too. A bound callback throws if the context is missing. The regular helpers still support context-free data views.

### Custom Queries

The `viewer` query above needs a resolver because only your app knows which user is signed in. Use `sources.resolveById` to return that user's selected fields.

For custom queries and lists, forward the resolver's `input` to the source adapter. It carries the selection, arguments and, when `fieldErrors: true` is enabled, the handler for [field errors](/guide/views#handling-field-errors). If you construct `{ select }` yourself, a failed field will reject the entire read.

#### Reusing a lookup

A query can include its `view`. This lets the same declaration supply both the root for code generation and the resolver for the server. A lookup by name first finds the canonical ID, then the source loads the selection.

```ts
const queries = {
  emojiByName: {
    view: emojiView,
    async resolve({ ctx, input }: { ctx: AppContext; input: SourceInput<{ name: string }> }) {
      const id = input.args && (await ctx.emojiId(input.args.name));
      return id == null ? null : sources.resolveById({ ctx, id, input, view: emojiView });
    },
  },
};

export const Root = { ...queries, posts: list(postView) };
export const fate = createFateServer({ context, queries, roots: Root, sources });
```

The [working example](https://github.com/nkzw-tech/fate/blob/main/packages/fate/src/server/__tests__/server-wiring.test.ts) factors this pattern into a `byKey` helper, combines a custom source with Prisma and reads back selected mutation results explicitly. A viewer lookup can get its ID directly from `ctx`.

A type used only in a mixed list or returned only by a mutation does not automatically get a by-ID endpoint. Declare a regular root with the appropriate access checks if the client needs to read that type independently.

### Row-Level Read Access

Suppose only the author of a post should be able to read it. A post should appear in the author's `posts` list, in a direct `byId` lookup, and under `Category.posts`. All three reads need the same database filter. A custom list resolver only applies to requests for that list.

In the Void template, replace the `source` declaration in `src/fate/server.ts` with a Drizzle adapter that scopes its reads to the signed-in user. Import `sql` alongside `db` from `void/db`.

```ts
const source = createDrizzleSourceAdapter<AppContext>({
  db: ({ sessionUser }) => {
    const visiblePosts = db
      .$with('Post', {})
      .as(sql`select * from main."Post" where "authorId" = ${sessionUser?.id ?? null}`);
    const visibleComments = db.$with('Comment', {}).as(sql`
      select * from main."Comment" where "postId" in (select "id" from "Post")
    `);
    return db.with(visiblePosts, visibleComments);
  },
  schema,
  views: Root,
});
```

The SQLite `WITH` clause scopes both tables for each adapter query. `main."Post"` names the stored rows. `"Post"` in the comment query names the posts visible to this viewer. A signed-out viewer matches neither. The same filters apply to direct IDs, `Category.posts`, comment search, nested lists and counts. Filtering posts alone would leave a separate query for comments unrestricted.

Use that same rule outside the adapter.

- **Writes** should check ownership in the write itself. For example, update likes with `where "id" = ? and "authorId" = ?` using the post ID and the authenticated viewer ID. For a comment insert, select its parent with both conditions in the same statement. Only publish a change if the write succeeded.
- **Live events** need their own permission check, including events that carry only IDs. In the Void starter, replace the public `live.authorize` callback with the following policy and remove `allowAnonymousControl: true` from the [stream configuration](/integrations/void#routes). Keep the `onSubscribe` hook.

```ts
authorize({ canRead, topic }) {
  if (topic.kind === 'entity') {
    return topic.type === 'Post' && canRead();
  }
  return topic.kind === 'connection' && topic.procedure === 'Post.comments' && canRead();
}
```

Here `canRead()` checks the post through the scoped source for either topic. Root lists and broadcasts are denied. Publish changes to `live.connection('Post.comments', { id: postId })` for that post only. If access changes, close affected streams. See [Authorizing subscriptions](/guide/live-views#authorizing-subscriptions).

Test with two authors. The second author should see no match for the first author's post or comments, no increase in their counts, no successful write and no live notification. For an individual field on a visible row, such as a user's email, use [`memo.authorize`](#data-view-resolvers).

### Custom Mutations

Mutations declare the entity type they return and receive the selected fields requested by the client. Resolve the updated record through the source adapter so the response has the same masking and relation behavior as regular view requests:

```tsx
export const fate = createFateServer({
  mutations: {
    'post.like': {
      input: likeInput,
      resolve: async ({ ctx, input, select, selectionArgs }) => {
        await ctx.prisma.post.update({
          data: { likes: { increment: 1 } },
          where: { id: input.id },
        });

        return sources.resolveById({
          ctx,
          id: input.id,
          input: { select, selectionArgs },
          view: postDataView,
        });
      },
      type: 'Post',
    },
  },
  roots: Root,
  sources,
});
```

### Optimistic Reconciliation

You like a post with five likes. The [optimistic update](/guide/actions#optimistic-updates) immediately shows six. Before the response arrives, a live update tells us the post has six likes. Is that your like or someone else's?

For an optimistic function or a saved mutation, the native HTTP resolver receives a `mutationId`. Save that ID with the change to the post. When you return the post from a mutation, a read or a live update, include the IDs of the changes you've already applied.

```ts
import { withOptimisticSnapshot } from '@nkzw/fate';

const result = withOptimisticSnapshot(post, {
  appliedMutationIds,
  revision: postRevision,
});
```

If `appliedMutationIds` includes your like, fate keeps the count at six. Otherwise, it applies your pending like on top of the six from the server and shows seven.

Increase `revision` each time you change the post so fate can ignore older responses. Read the post and its mutation IDs together from the same committed data. Only include IDs for the current viewer, and include any of their pending mutations that the result already reflects.

The IDs only apply to the fields you return. If your optimistic function updates two fields together, send both at the same revision. For custom transports, `mutate` receives the ID in `MutationContext`. Saved mutations reuse the ID from `MutationIdentity`.

When you delete a post, publish `live.delete('Post', id, { revision })`. A custom transport passes the revision as the second argument to `onDelete`. fate remembers it for pending mutations even if you reopen the app offline. If you reuse the post ID, give the new post a higher revision.

#### Versioning a list

For a [playlist membership mutation](/guide/actions#ordering-changes-to-a-list), return a `Playlist` from both the read and the mutation. Read the playlist revision and the complete, ordered song IDs together.

```ts
return withOptimisticSnapshot(
  { id: playlist.id, songs: songIds.map((id) => ({ id })) },
  { revision: playlist.revision },
);
```

Advance the playlist revision whenever membership or order changes. Two responses at the same revision must agree on the visible list. If visibility can change independently, invalidate and refresh the affected list when permissions change.

### Live Views

Follow the [Live Views server setup](/guide/live-views#server-setup) to add an event bus. After a mutation changes a post, emit an update:

```tsx
live.update('Post', post.id, { changed: ['likes'] });
```

The optional `changed` list limits the update to those fields.

## tRPC fate setup

The Prisma and Drizzle tRPC integrations connect your data views to your database, bind fate's standard tRPC procedures, and expose helpers for custom queries and mutations.

Pass the `Root` export from `views.ts` to the ORM helper in your tRPC `init.ts` file:

### Prisma

If two views load the same comments, fate can combine the columns they select when the filters, order and pagination match. Reuse the same `where` object for a shared filter. Separate objects tell fate to load the comments separately.

If you're checking whether someone belongs to a group, look up their membership separately. A filtered list or the first page of members might leave them out.

To show both the total number of comments and the number awaiting moderation, use two memos with different filters. The Prisma adapter loads both counts. A manual `createResolver` read with a single Prisma `_count` value throws because it can't supply both.

Use `createPrismaFate` from `@nkzw/fate/server/prisma` next to your tRPC helpers. By default, fate reads Prisma delegates from `ctx.prisma` using each data view's type name:

```tsx
import { createPrismaFate } from '@nkzw/fate/server/prisma';
import { initTRPC } from '@trpc/server';
import type { AppContext } from './context.ts';
import { Root } from './views.ts';

const t = initTRPC.context<AppContext>().create();

export const router = t.router;
export const procedure = t.procedure;

export const fate = createPrismaFate<AppContext, typeof procedure>({
  procedure,
  views: Root,
});
```

If your Prisma client is not stored at `ctx.prisma`, pass `prisma: (ctx) => ctx.db`.

For custom Prisma queries and mutations, use `fate.createPlan` with `toPrismaSelect`:

```tsx
import { toPrismaSelect } from '@nkzw/fate/server';

const plan = fate.createPlan({
  ...input,
  ctx,
  view: postDataView,
});

const post = await ctx.prisma.post.update({
  data: {
    likes: {
      increment: 1,
    },
  },
  select: toPrismaSelect(plan),
  where: { id: input.id },
});

return plan.resolve(post);
```

### Drizzle

Use `createDrizzleFate` from `@nkzw/fate/server/drizzle`. fate matches data view type names to Drizzle tables from your schema. The `db` option can be a Drizzle database object or a function that receives your tRPC context and returns a request-scoped database object:

```tsx
import { createDrizzleFate } from '@nkzw/fate/server/drizzle';
import { initTRPC } from '@trpc/server';
import db from '../drizzle/db.ts';
import schema from '../drizzle/schema.ts';
import type { AppContext } from './context.ts';
import { Root } from './views.ts';

const t = initTRPC.context<AppContext>().create();

export const router = t.router;
export const procedure = t.procedure;

export const fate = createDrizzleFate<AppContext, typeof procedure>({
  db,
  procedure,
  schema,
  views: Root,
});
```

If your database lives on the request context, pass a function instead:

```tsx
import schema from '../drizzle/schema.ts';
import { Root } from './views.ts';

export const fate = createDrizzleFate<AppContext, typeof procedure>({
  db: (ctx) => ctx.db,
  procedure,
  schema,
  views: Root,
});
```

Drizzle joins require one column on each side, including joins used for counts and both legs of a many-to-many relation. Registration fails if an inferred join uses a composite key. Use a custom source that matches all key columns for those relations.

If you load ten posts with the first three comments on each, Drizzle normally makes a separate query for the comments on each post. On databases that support window functions, set `nestedPaginationBatching: true` to load comments for several posts together. Each query reads at most four rows per post. The extra row tells us whether there's another page.

This also works with cursors and many-to-many relationships. Large groups of posts are split into smaller batches. Both approaches give you the same order, cursors and pagination information.

Drizzle can load independent relationships at the same time. By default, up to ten database queries can run at once within one source fetch. Set `nestedPaginationConcurrency` to match your connection pool. All levels share the limit, and each query frees its place before fate starts loading the next level.

Count filters can use equality objects or Drizzle predicates such as `(columns) => eq(columns.status, 'GOING')`.

For request-specific sorting, prefer a custom root query that validates and translates explicit sort args.

Define many-to-many joins in your Drizzle schema so fate can discover them. If several tables or columns match, registration fails. Specify the table and the columns for each role explicitly:

```tsx
{
  manyToMany: {
    tags: {
      foreignColumn: postToTag.tagId,
      localColumn: postToTag.postId,
      table: postToTag,
    },
  },
  relations: {
    tags: {
      foreignKey: 'id',
      localKey: 'id',
      through: {
        foreignKey: 'tagId',
        localKey: 'postId',
      },
    },
  },
  table: post,
  view: postDataView,
}
```

Drizzle writes should stay ordinary Drizzle code. After creating or updating a row, use `fate.resolveById` to return the selected shape that the client asked for:

```tsx
const postId = await createPostRecord({
  authorId: ctx.sessionUser.id,
  content: input.content,
  title: input.title,
});

const post = await fate.resolveById({
  ctx,
  id: postId,
  input,
  view: postDataView,
});

return post;
```

## tRPC Procedures

Use `fate.procedures` to build the standard `byId` and `list` procedures expected by fate's request APIs:

```tsx
import { fate, router } from '../init.ts';
import { postDataView } from '../views.ts';

export const postRouter = router({
  ...fate.procedures(postDataView),
});
```

You can disable the generated `list` procedure if a view should only be fetched by id:

```tsx
export const commentRouter = router({
  ...fate.procedures({
    list: false,
    view: commentDataView,
  }),
});
```

Even if comments only appear under `Post.comments`, we can still look up a single `Comment` by ID or edit it. Register the router as `comment` in `appRouter`. The generated client looks for the data view's type name with the first letter lowercased. Export the entity type for any router with mutations.

For a custom router name, set `router` on the entries in `Root`. If no view matches the router name, the generator can infer the type for `byId` and mutations only when all those entries return the same type.

## Custom Queries

You can add custom root queries next to generated procedures. Define the root in `Root`, implement a matching tRPC procedure, and call `fate.resolveConnection`:

```tsx
export const Root = {
  commentSearch: { procedure: 'search', view: list(commentDataView) },
};
```

```tsx
import { ilike } from 'drizzle-orm';
import { fate } from '../init.ts';

export const commentRouter = router({
  ...fate.procedures({
    list: false,
    view: commentDataView,
  }),
  search: fate.connection({
    input: z.object({
      query: z.string().min(1, 'Search query is required'),
    }),
    query: ({ ctx, cursor, direction, input, take }) =>
      fate.resolveConnection({
        ctx,
        cursor,
        direction,
        extra: {
          where: ilike(comment.content, `%${input.args.query}%`),
        },
        input,
        take,
        view: commentDataView,
      }),
  }),
});
```

For Prisma, pass Prisma query options such as `{ where: { ... } }` in `extra` instead of a Drizzle SQL expression.

## Data View Resolvers

Data views can define computed fields with their own data dependencies. Let's say we want to show a user's email only to that user, and include a comment count on each post. We can define both fields with `memo`:

```tsx
import { count, dataView, memo } from '@nkzw/fate/server';

export const userDataView = dataView<UserItem>('User')({
  email: memo({
    authorize: {
      check: ({ id }, context?: AppContext) => context?.sessionUser?.id === id,
    },
    select: {
      email: true,
    },
    resolve: (_item: UserItem, { email }) => email ?? null,
  }),
  id: true,
});

export const postDataView = dataView<PostItem>('Post')({
  commentCount: memo({
    select: {
      count: count('comments'),
    },
    resolve: (_item: PostItem, { count }) => count,
  }),
  id: true,
});
```

If you ask for your own email, `authorize.check` returns `true` and `resolve` gets your stored address. If you ask for someone else's, fate skips `resolve` and returns `null`. A `memo` or `resolver` always replaces the stored value with its result. If it returns `undefined`, JSON leaves the field out.

### Using one computed field in another

Let's add a `label` to `userDataView` that displays the email address in lowercase. Can we still read someone's email by requesting just `label`?

The `email` memo can read its own stored column with `email: true`. In another memo, the same selection gives us the result of the `email` memo, including its access check. We need to handle `null` even if the database always has an email address.

```tsx
const label = memo({
  select: { email: true },
  resolve: (_item: UserItem, { email }: { email: string | null }) =>
    email?.toLowerCase() ?? 'Hidden',
});
```

Add `label` next to `email` in `userDataView`. Requesting only `label` for another user gives us `'Hidden'`. If you ask for both fields, fate computes `email` once. Fields the client didn't ask for stay out of the response.

Read the selected fields from the second argument to `resolve`. TypeScript starts with the stored types. If another field computes a different type, annotate the second argument with the type you actually receive, as we did for `email`. `dataView` checks that your function accepts that value, even if you use optional chaining.

Independent resolvers run at the same time and see the same source record. Each one waits for its own access check. Use `memo` with `select` when you need the result of another field. Memos run after resolvers and can run together when they don't depend on each other.

For a related record, select the fields you need. For example, `select: { author: { name: true } }` lets you read `author.name`. TypeScript can flag `author: true` when it knows the view and selection. The server also checks the selection before running the request.

`field()` is deprecated and will be removed in fate 4.0. Replace `select: { name: field('author.name') }` with the nested selection above and read `author.name` instead of `name`. For a different result name, import `alias` from `@nkzw/fate/server` and use `select: { headline: alias('title', true) }`. The same syntax works for [client computed fields](/guide/client-state#computed-fields).

With `maxPageSize` enabled, a list dependency such as `select: { comments: { id: true } }` reads a [bounded page](#limiting-page-sizes), even when the client selects only the memo. The resolver receives an array of objects with an `id` each. Use `count('comments')` for the total.

### Validating field arguments

If a product costs $5, we can let the client ask for the total price of three units. How many units can someone order? Add an `args` schema to `total` to accept a whole number between 1 and 100.

```ts
import { dataView, resolver } from '@nkzw/fate/server';
import { z } from 'zod';

const product = dataView<Product>('Product')({
  id: true,
  total: resolver({
    args: z.strictObject({ units: z.int().min(1).max(100).default(1) }),
    select: { price: true },
    resolve: (row: Product, _ctx, { units }) => row.price * units,
  }),
});
```

If you select `total: { args: { units: 3 } }`, you get $15. If you omit `units`, you get $5. fate passes `{}` to the schema when the client omits the arguments. As with [query arguments](#validating-query-and-list-arguments), use a Standard Schema validator or an object with a `parse(value)` method and return a plain object.

The field's `select`, `authorize.check` and `resolve` all get the same validated arguments. Annotate the row as shown above so TypeScript can infer the output of the schema. In `memo.resolve`, the arguments come fourth, after `ctx`.

Without a schema, a field gets its own arguments or `undefined`. The arguments to the root query stay in `input.args`. Forward the entire `input` to source adapters so they get `input.selectionArgs`, too. See [Upgrading to fate 3.0](/guide/upgrading-to-3) for examples.

Native and Void servers validate each selected field once per path, including aliases and memo dependencies. Invalid arguments return `VALIDATION_ERROR` for that operation before a source read or mutation runs. Native live subscriptions validate when subscribing and reuse the result across events.

For custom operations, register the result view, declare the result type and forward `selectionArgs` unchanged to the source or `createResolver`. This lets fate prepare asynchronous schemas before calling your resolver. Standalone source plans and direct calls to `createResolver` without a prepared selection require synchronous schemas.

### Authorizing a field

Anyone can read a published post, but only the owner should see the draft. How do we know who owns the post if the client only asks for `draft`? Both `resolver` and `memo` let us select fields just for an access check.

```tsx
const postDataView = dataView<PostItem>('Post')({
  draft: resolver({
    authorize: {
      select: { ownerId: true },
      check: ({ ownerId }, ctx?: AppContext) =>
        ownerId !== null && ctx?.sessionUser?.id === ownerId,
    },
    select: { draft: true },
    resolve: (post: PostItem) => post.draft,
  }),
  id: true,
});
```

Try requesting just `draft` as the owner. You get the draft back. Sign in as someone else and make the same request. This time fate skips `resolve` and returns `null`. In both cases the check gets `{ id, ownerId }`, the context and the field's arguments. It always sees the stored owner ID, even if another field computes a different value for `ownerId`.

`authorize.select` gives the check the stored columns it needs. A field selected only for the check stays out of the response and the other callbacks. Use the resolver's own `select` for the data you want to read in `resolve`.

Use individual scalar columns, including dates, for the check. The source needs to return the stored ID and all the columns requested by the resolver and the check. A missing key or `undefined` fails the request before either callback runs. A database `null` is valid. That's why we check for it explicitly above.

For custom sources, read `plan.root.selectedFields` and the corresponding selections for nested records. Drizzle only accepts column selections. It checks them at setup, or before the query if `select` is a function.

#### Migrating existing checks

The callback form `authorize: (row, ctx) => …` is deprecated and still receives the existing source record, which can vary with the selection and include earlier field results. Because the callback can read any field, fate checks the whole row, including nested records, for failures before calling it. An incomplete row aborts the operation. Declaring the inputs avoids this scan. Development builds warn when a view declares a legacy callback.

Review each server `memo` and `resolver` with a callback. Move the function into `authorize.check` and list every stored column it reads except `id` in `authorize.select`. For a check that only needs the ID, use the email example above. If the decision needs related data, load the permissions in your server context.

When adding columns to a field with explicit type arguments such as `resolver<PostItem, string, AppContext>`, remove the type arguments and annotate the parameters as in the draft example. This lets TypeScript infer the selected keys and the nullable result. Test both allowed and denied reads with the protected field selected alone and alongside its siblings. The callback form is planned for removal in fate 4.0.

## Connecting the Client

Now that we have defined our client views and our server module, add fate's Vite plugin to the client app. The plugin reads your server exports and wires the typed fate APIs into your app.

For tRPC, make sure the `router.ts` file exports the `appRouter` object, `AppRouter` type and all the views we have defined:

```tsx
import { router } from './init.ts';
import { postRouter } from './routers/post.ts';
import { userRouter } from './routers/user.ts';

export const appRouter = router({
  post: postRouter,
  user: userRouter,
});

export type AppRouter = typeof appRouter;

export * from './views.ts';
```

Configure the fate Vite plugin with your server module:

::: code-group

```tsx [React]
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    fate({
      module: '@your-org/server/trpc/router.ts',
    }),
  ],
});
```

```ts [Vue]
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { fate } from 'vue-fate/vite';

export default defineConfig({
  plugins: [
    vue(),
    fate({
      module: '@your-org/server/trpc/router.ts',
    }),
  ],
});
```

:::

_Note: fate uses the specified server module name to find the server types it needs. Make sure that the module is available to the client package's Vite config._

The plugin updates the client when your server files change. For an app without React or Vue, use `@nkzw/fate/vite` and `@nkzw/fate/client` instead.

The plugin writes project-local types under `.fate/`. If your TypeScript config does not already include dot-directories, extend the generated config:

```json
{
  "extends": "./.fate/tsconfig.json"
}
```

### Generating a client without Vite

Call `createClientSource` from a Node script to write a TypeScript client that your app can import directly. For a native HTTP server in `server/fate.ts`, save the following as `scripts/generate-fate.mjs`.

```js
import { mkdir, writeFile } from 'node:fs/promises';
import { createClientSource } from '@nkzw/fate/codegen';
import * as moduleExports from '../server/fate.ts';

const output = new URL('../.fate/', import.meta.url);
const source = createClientSource({
  moduleExports,
  moduleName: '../server/fate.ts',
  transport: 'native',
});

await mkdir(output, { recursive: true });
await writeFile(new URL('client.generated.ts', output), source);
```

The generated file lives in `.fate/`, so `../server/fate.ts` points to the server module from there. If you move the generated file, update `moduleName` to match. Set `clientModule` to `'react-fate'` or `'vue-fate'` for those adapters. It defaults to `'@nkzw/fate'`.

Run the script before building your app and whenever the server schema changes.

```sh
node scripts/generate-fate.mjs
```

Then import the generated client in `src/client.ts`.

```ts
import { createFateClient } from '../.fate/client.generated.ts';

export const client = createFateClient({ url: '/fate' });
```

## Creating a _fate_ Client

Now that the Vite plugin has connected the types, create a fate client instance and provide it to your app with the `FateClient` provider:

::: code-group

```tsx [React]
import { httpBatchLink } from '@trpc/client';
import { FateClient } from 'react-fate';
import { createFateClient } from 'react-fate/client';

export function App() {
  const fate = useMemo(
    () =>
      createFateClient({
        links: [
          httpBatchLink({
            fetch: (input, init) =>
              fetch(input, {
                ...init,
                credentials: 'include',
              }),
            url: `${env('SERVER_URL')}/trpc`,
          }),
        ],
      }),
    [],
  );
  return <FateClient client={fate}>{/* Components go here */}</FateClient>;
}
```

```vue [Vue]
<script setup lang="ts">
import { httpBatchLink } from '@trpc/client';
import { computed } from 'vue';
import { FateClient } from 'vue-fate';
import { createFateClient } from 'vue-fate/client';
import AppRoutes from './AppRoutes.vue';

const fate = computed(() =>
  createFateClient({
    links: [
      httpBatchLink({
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            credentials: 'include',
          }),
        url: `${env('SERVER_URL')}/trpc`,
      }),
    ],
  }),
);
</script>

<template>
  <FateClient :client="fate">
    <AppRoutes />
  </FateClient>
</template>
```

:::

_And you are all set. Happy building!_

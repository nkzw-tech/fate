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

A cursor without a page size (`after` or `before`) requests 20 items by default, including on nested Prisma and Drizzle lists. The adapter reads one additional row to determine whether another page exists.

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

A viewer's open threads belong on the viewer. Use `queryByOwner` when an ordinary relation cannot express the membership or ordering. The client can request `viewer.threads` without knowing the viewer's ID.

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

fate calls the query once per selected field in a source plan, with distinct string `ownerIds`, the field's `args`, and the same pagination window for each owner. Return a map of owner IDs to entries in display order. Apply `take` **per owner**, including the extra entry for pagination. An omitted owner gets an empty list. For a list spanning several owners, batch the membership lookup across the authorized IDs. fate batches the visible members by type across owners using the registered sources. Provide `byIds` when writing a custom source to avoid individual reads.

Forward the full resolver input so the viewer query receives pagination arguments and field errors. Subsequent pages and live refreshes read the owner by ID, so enforce access in `queryByOwner` on every read. Register a by-ID procedure for the owner when using tRPC.

```tsx
import type { SourceInput } from '@nkzw/fate/server';

const viewer = {
  type: 'User',
  resolve: ({ ctx, input }: { ctx: AppContext; input: SourceInput }) =>
    sources.resolveById({ ctx, id: ctx.userId, input, view: userDataView }),
};
```

Publish changes with `live.connection('User.threads', { id: userId }).invalidate()`. Even an edge event refreshes the list through the subscriber's query. [Authorize the scoped topic](/guide/live-views#authorizing-subscriptions) separately from broadcasts. The generated transport marks the list as mixed automatically. For a hand-written transport, include `mixedLists: ['User.threads']`.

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

For a row like `{ id: 'p1', author: { id: 'u1' } }`, use `author: reference(user)`. If the post already includes the user data, keep using `author: user`. For a list of related records, see [custom lists on a record](#custom-lists-on-a-record).

Register exactly one source with the referenced view and a `byIds` handler in the same registry. Return rows with an `id` in any order. Enforce access in the handler and omit records the viewer can't read. A missing key or omitted row resolves to `null`. Even a selection of just `author.id` goes through the handler. Declaring a reference alone doesn't expose the user as a top-level by-ID or live operation.

fate batches distinct IDs from the visible page at each level. A source that chooses columns can read `plan.root.selectedFields` for local fields like `authorId`. The user source receives its own selection and arguments. Forward the full resolver `input` so compatible reads can share rows within a read-only native request. Each selection still runs its own field checks.

A server `memo` can select a field through a chain of references, such as `select: { author: { team: { name: true } } }`. Select a specific field, including `id` if that's all you need. Paths that mix references with embedded relations or lists aren't supported as memo dependencies.

### Batching reads by ID

When several components read individual records, the native client can send their operations in one HTTP request. Prisma and Drizzle combine matching `byId` operations into one `byIds` lookup per source, selection and set of arguments. Drizzle splits large SQLite lookups to stay within D1’s [parameter limit](https://developers.cloudflare.com/d1/platform/limits/). Each operation receives its rows in the requested order and runs its own field checks. Requests containing a mutation skip this optimization.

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

Native request batches and live control POSTs require `Content-Type: application/json`. The built-in client sets it automatically. A missing or unsupported media type returns HTTP 415 before fate reads the body. If your app uses cookies for authentication, restrict credentialed CORS to trusted origins and keep your [CSRF protection](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) in place.

By default, `createFateServer` accepts up to 1 MiB and 250 operations per POST, including native live control requests. Set `maxBodyBytes` and `maxOperations` to positive integers to adjust these limits. The server counts bytes as the body arrives and returns HTTP 413 before running any operations if either limit is exceeded. The native client batches reads and mutations separately. Each batch has its own limits.

A native or Void request can submit up to 1,000 IDs across all `byId` operations, including duplicates. Set `maxIds` on `createFateServer` to change this limit. The server rejects the whole request with HTTP 413 and `BAD_REQUEST` before creating context or running a resolver. Split larger reads at the call site. The server never truncates the list of IDs.

Generated tRPC procedures enforce the same default per `byId` call. Set `maxIds` on `createPrismaFate`, `createDrizzleFate` or `createSourceProcedures` to adjust it. A tRPC HTTP batch can contain multiple calls.

### Validating query and list arguments

On native and Void servers, add an optional `args` schema to a custom query or list in `createFateServer`. This uses the same validation as a mutation's `input`. You can use any Standard Schema validator or an object with a `parse(value)` method. Both can be asynchronous.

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

The schema receives the root arguments, or `{}` when omitted, and must return a plain object. The resolver receives that result as `input.args`, including defaults and transforms. With a typed Standard Schema, `InferFateAPI` uses the schema's input type and the resolver sees its output type. If validation fails, fate skips that resolver and returns `VALIDATION_ERROR` for the operation. Other reads in the batch can still succeed.

For lists, declare only the application filters. fate handles `first`, `last`, `after`, `before` and `cursor` separately and adds pagination back to the validated filters, honoring `maxPageSize`. Keep these keys out of the schema's output.

Live list subscriptions also validate filters before authorization. Void chooses its channel before the server checks the filters, so send filters in their final form. For example, trim the search term before subscribing. Void refuses a subscription if applying defaults or transforms would change its channel.

Omitting `args` keeps the existing behavior. Use a [field argument schema](#validating-field-arguments) to validate individual selections separately.

### Reporting unexpected errors

A batch can return HTTP 200 even when one operation fails. Pass `onError` to `createFateServer` to send the original error to your monitoring service. The response to the client stays the same.

```ts
const fate = createFateServer({
  ...serverOptions,
  onError(error, { kind, name, field }) {
    logger.error({ error, kind, name, field });
  },
});
```

The second argument is a `FateServerFailure` from `@nkzw/fate/server`. Its `kind` identifies the operation or live subscription, or is `request` for failures such as creating the context. The `name` is the procedure name or entity type when available. With `fieldErrors: true`, `field` identifies the failed field path.

Each failed operation or field is reported separately, even when two operations share a source read. The metadata omits requests, inputs, arguments and record IDs. The original error can still contain sensitive data.

fate skips `FateRequestError` and `FateFieldError`. It doesn't log by default, wait for the handler to finish or propagate errors from the handler. On runtimes that stop work after sending the response, use the runtime's `waitUntil` API to keep asynchronous reporting alive.

### Limiting request complexity

Even without a cost estimate, native requests and live controls allow at most 64 fields per path and 16,384 path segments per operation, counting repeated paths. Mixed lists enforce the same structural limits. Each read operation can use up to 64 alias groups across all mixed-list members and nested reads. A group contains fields that can be requested together without conflicting aliases. Selections without aliases don't use this budget. Split larger selections across requests.

A page size limit applies to each list separately. A request for 100 posts with 100 comments each can still return 10,000 comments. Set `complexity` on `createFateServer` to limit the combined work of a native HTTP request, including requests through [Void](/integrations/void#server-setup).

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

All three limits are optional positive safe integers. New HTTP and Void projects use the values above. The Prisma and Drizzle tRPC starters also cap pages at 120 items, HTTP batches at 32 operations and request bodies at 1 MiB. Existing applications need to set their own limits. When you omit `complexity`, fate skips the cost estimate.

| Limit        | What fate counts                                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `depth`      | The longest selection path. The operation root has depth 1.                                                                                     |
| `breadth`    | The total number of operation roots and selected fields in the batch. Shared paths count once per operation. Distinct aliases count separately. |
| `complexity` | The same roots and fields, weighted by the estimated number of records at each level.                                                           |

For example, requesting two posts with three comments each and selecting only `comments.id` has depth 3 and breadth 3. Its complexity is **14** — two posts, six comments and six comment IDs. Adding `comments.body` costs six more units because the two fields share the same comments.

The cost estimate uses the page size after applying `maxPageSize` to `first`, `last` or the default. A by-ID read uses the number of IDs. Each multiplier is at least one. For an unpaginated nested relation with no `maxPageSize`, fate estimates ten rows, and the actual result can be larger. Set [a page size limit](#limiting-page-sizes) to bound these relations. For mixed lists, fate counts all selected type branches conservatively.

The complexity estimate includes fields read by server memos. A memo and an explicit selection of the same field on the same view share that cost. Only explicit selections count toward depth and breadth.

The estimate uses registered data views. For custom queries and lists, declare the result `type` when there is no matching root, and set `defaultSize` if a custom list uses a different default. Fields without a known view still count, but fate cannot infer the work inside a resolver. Limit expensive custom queries in the resolver too.

Depth and breadth limits reject the entire batch with `BAD_REQUEST` before context or execution. Size the limits for the operations your busiest page batches together, including any live recovery reads.

If a batch exceeds its execution budget, fate normally rejects it before creating context. For durable mutations, fate can create context and look up receipts so a retry can recover an already committed result. Replayed results cost no new resolver work. The remaining operations must fit the budget together. If they exceed it, fate returns the recovered results and rejects the remaining work without running it.

Native live subscriptions are checked when registered or resumed. Each subscription selects one event record, including any nested lists. The server does no complexity accounting during event delivery. The native client splits live control batches rejected for size (HTTP 413) or validation (HTTP 400) so a valid subscription can still register. A single over-budget subscription receives HTTP 400. Unsubscribing is free.

### Limiting page sizes

Pass `maxPageSize: 500` to `createFateServer` to allow up to 500 items per page. The maximum is optional. It applies independently to each root or nested connection, including mixed lists and lists queried by owner. If a read or mutation requests `first: 1000` with a limit of 500, fate returns up to 500 items. Use `hasNext` and `nextCursor` to continue. The same rule applies to `last` with `hasPrevious` and `previousCursor`. Invalid arguments such as negative sizes or specifying both `first` and `last` still fail with `BAD_REQUEST`.

With a maximum configured, nested lists without pagination arguments get up to 20 items, or fewer if the maximum is smaller. Without a maximum those unpaginated nested relations still return all rows.

You can set the same option on the Prisma and Drizzle adapters, including `createPrismaFate` and `createDrizzleFate`. When both server and adapter specify a maximum, the smaller one applies. Standalone resolvers accept `createResolver({ maxPageSize, ... })` and tRPC procedures can use `withConnection(procedure, { maxPageSize })`.

With `maxPageSize`, each native or Void mutation needs a registered data view for its result `type`. A view registered only on the source adapter is enough. It does not need a public by-ID endpoint. Before calling the mutation resolver, fate caps list sizes in `selectionArgs`, including lists read by server memos. Forward `select` and `selectionArgs` together so the adapter uses the same defaults. Durable retries look up existing receipts before checking the result window. New work still counts toward the [batch complexity limit](#limiting-request-complexity).

Forward the resolver's `input` when reading through a source. With a maximum configured, custom native list resolvers, `withConnection` queries and mixed list queries receive the effective `first` or `last` in their arguments, even if the caller omitted the size. For custom database queries, honor the supplied `take` (including the lookahead row) or enforce your own limit. A page limit does not bound the total work of an entire request.

After a gap in live events, fate refreshes the rows loaded on each side of the list’s starting cursor. It requests the loaded range together where possible and follows fresh cursors if the server caps a page. Shared previews may need separate pages to preserve their pagination cursors. Readers keep the previous rows until the refresh completes.

The native HTTP transport sends enlarged recovery reads separately so they cannot consume another request’s complexity budget. If the server rejects a larger read with HTTP 400 or 413, fate retries at the original page size and uses that size for the rest of the recovery.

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

The native and Void clients group calls made in the same turn into one HTTP request for reads and another for mutations. An over-budget read cannot reject a simultaneous mutation. Mutations in the same batch share a complexity budget. The two requests can finish in either order, so await a mutation before issuing a read that depends on it. The `/fate/live` route is used for [Live Views](/guide/live-views).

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

Native HTTP mutation resolvers receive a `mutationId` for a [functional optimistic update](/guide/actions#optimistic-updates) or a durable mutation. Record the ID with the database write and use `withOptimisticSnapshot` from `@nkzw/fate` to attach metadata to the entity record returned by a mutation, a read, or a live source.

```ts
return withOptimisticSnapshot(post, {
  appliedMutationIds,
  revision: postRevision,
});
```

Use an increasing revision for each entity. Read the entity and its applied mutation IDs from the same committed state. Include the IDs of any operations the viewer might still have pending whose effects are already reflected in the snapshot. Scope those IDs to the authorized viewer. fate uses the revision to reject older values and the IDs to avoid replaying an operation already reflected in the cache.

An acknowledgement applies to the fields carried by the snapshot. Send dependent fields together when a multi-field updater needs them at the same revision. Custom transports can return the same versioned records and read immediate mutation IDs from the `MutationContext` argument to `mutate`. Durable delivery reuses the ID from `MutationIdentity`.

For deletes, publish the deletion's revision with `live.delete('Post', id, { revision })`. Custom transports pass it as the second argument to `onDelete`. fate retains the deletion revision for pending mutations, including across offline restart. A recreated record needs a higher revision.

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

fate combines columns from two selections of the same relation only when their filters, ordering and pagination agree. Reuse the same object for shared options such as `where`. Separate objects are treated as independent requirements. Check membership separately when a view also displays a filtered or paginated member list.

Use the Prisma adapter when two memos count the same relation with different filters. The adapter fetches separate counts. A manual `createResolver` read cannot satisfy both from one Prisma `_count` value and will throw.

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

The Drizzle adapter loads the selected fields and relations for you. By default,
nested pagination queries each parent separately. On databases that support
window functions, set `nestedPaginationBatching: true` to group parents into
window queries, including cursor-based and many-to-many pages. Each query
returns at most the requested page size plus one row per parent. Large parent
sets are split into bounded batches.

Independent sibling relations load concurrently. Nested hydration shares a limit
of 10 active database queries across sibling and recursive relations in each
source fetch; set `nestedPaginationConcurrency` to match your database pool. Query slots are released
before recursively hydrating children.

Both paths preserve the same ordering, cursors, and page metadata.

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

Register this router as `comment` in `appRouter`. The generated client matches the router name to the data view type with its first letter lowercased, so `Comment` can be read by ID and updated through its mutations even when it only appears under another view. Export the entity type for any router with mutations.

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

A resolver, its `authorize.check`, and its dynamic `select` receive only the arguments declared on that field. If the field has no arguments, `args` is `undefined`. The same rule applies to `memo`. Keep root filters on `input.args` and forward the entire `input` to source adapters so they receive `input.selectionArgs` too. See [Upgrading to fate 3.0](/guide/upgrading-to-3) for examples.

A source must return each input requested by a resolver's `select` before fate can run its authorization check or `resolve` callback. A database `null` is valid. A missing key or `undefined` is an error. Drizzle accepts column selections only and checks them at setup, or before the query for dynamic selections.

Independent resolver fields on a record run concurrently. Each field waits for its own authorization check. Sibling resolvers see the same source record, so use `memo` with an explicit `select` for computations that depend on other fields. Memos run after resolvers, and independent memos can run together.

The result of a server `memo` or `resolver` always replaces the stored value of the same name. JSON omits fields that resolve to `undefined`. For field-level access control, use `authorize.check`. Only `true` allows the field to resolve. On denial, fate skips `resolve` and sends an explicit `null`.

Data views can define computed fields with their own data dependencies. Let's say we want to show a user's email only to that user, and include a comment count on each post. We can define both fields with `memo`:

```tsx
import { memo, count } from '@nkzw/fate/server';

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

When a memo selects its own name, as in `email: true` above, it reads the stored column. In any other memo on that view, `email: true` reads the result of the `email` memo, including `null` when access is denied. This works even when the client never asks for `email`. Dependencies run once per record and stay out of the response unless selected.

Read dependencies from the second argument of `resolve`. TypeScript infers the initial dependency types from the stored item. When a sibling computes a different type, `dataView` checks that the memo accepts the resolved value. Annotate the second argument explicitly, even if the callback already uses optional chaining. For example, add this field alongside `email` above.

```tsx
const label = memo({
  select: { email: true },
  resolve: (_item: UserItem, { email }: { email: string | null }) =>
    email?.toLowerCase() ?? 'Hidden',
});
```

Select specific fields on a relationship. For example, `select: { author: { name: true } }` gives the resolver `author.name` and keeps other fields private. TypeScript flags whole relationships such as `author: true` when it can infer the view and selection. The server also checks dependencies when planning a request.

`field()` is deprecated and will be removed in fate 4.0. Replace `select: { name: field('author.name') }` with the nested selection above and read `author.name` instead of `name`. For a different result name, import `alias` from `@nkzw/fate/server` and use `select: { headline: alias('title', true) }`. The same syntax works for [client computed fields](/guide/client-state#computed-fields).

With `maxPageSize` enabled, a list dependency such as `select: { comments: { id: true } }` reads a [bounded page](#limiting-page-sizes), even when the client selects only the memo. The resolver receives an array of objects with an `id` each. Use `count('comments')` for the total.

### Validating field arguments

Add `args` to a server `resolver` or `memo` to validate arguments for that field. Use a Standard Schema validator or an object with a `parse(value)` method. The schema receives `{}` when the client omits the arguments and must return a plain object.

```ts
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

The resolver's dynamic `select`, the field's `authorize.check` and `resolve` share the parsed arguments. A memo receives them after `ctx`, as its fourth parameter. Let TypeScript infer the schema's output by annotating the row parameter as shown above. Fields without a schema still receive the original arguments.

Native and Void servers validate each selected field once per path, including aliases and memo dependencies. Invalid arguments return `VALIDATION_ERROR` for that operation before a source read or mutation runs. Native live subscriptions validate when subscribing and reuse the result across events.

For custom operations, register the result view, declare the result type and forward `selectionArgs` unchanged to the source or `createResolver`. This lets fate prepare asynchronous schemas before calling your resolver. Standalone source plans and direct calls to `createResolver` without a prepared selection require synchronous schemas.

### Authorizing a field

Both `memo` and `resolver` accept an `authorize` object. The check receives the stored `id`, the context and the field's arguments. If the decision also depends on a stored column such as the post's owner, declare it in `authorize.select`.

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

Here the check sees only `{ id, ownerId }`. It sees the stored owner even when another field computes a different `ownerId`. The client cannot change those inputs by selecting extra fields. A column requested only for authorization stays out of the response and other field callbacks. Declare dependencies for `resolve` separately in the field's own `select`.

Use flat scalar columns, including dates. A source must return the stored ID and every requested column. A missing or `undefined` value fails the request before the check runs. A nullable column can contain `null`, so handle it explicitly. Custom sources should read the fields in `plan.root.selectedFields` and the corresponding nested plans.

#### Migrating existing checks

The callback form `authorize: (row, ctx) => …` is deprecated and still receives the existing source record, which can vary with the selection and include earlier field results. Upgrading alone leaves those checks unchanged. Development builds warn when a view declares a legacy callback.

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

`moduleName` is the import specifier **from the generated file** to your server module. Set `clientModule` to `'react-fate'` or `'vue-fate'` for those adapters. It defaults to `'@nkzw/fate'`.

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

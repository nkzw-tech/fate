# Client State

**_fate_** can manage client state alongside data from your server. For example, you might want to keep a bookmark on a post, save a draft, or share a selection between components. You can also build an app entirely with client state.

Client state uses the same [Views](/guide/views), [Requests](/guide/requests), and [Actions](/guide/actions) as server data. Components declare which fields they need, and fate updates them when those fields change. A view can select client and server fields together, so components don't need to know where each field comes from.

## Client Setup

Let's start with a counter that we want to share between two components. We define its fields with `dataView`, then use `clientSchema` to give it an initial value and make it available through a root:

```ts
import { clientSchema, createClient, dataView, type EntityOf } from 'react-fate';

const counter = dataView<{ id: string; value: number }>('Counter')({
  id: true,
  value: true,
});

const schema = clientSchema({
  roots: { counter: { id: 'main', type: 'Counter' } },
  types: {
    Counter: { defaults: (id) => ({ id, value: 0 }), view: counter },
  },
});

export const createAppClient = () =>
  createClient().registerClientSchema(schema, ({ mutation }) => ({
    'counter.increment': mutation('Counter', {
      resolve: ({ store }) =>
        store.update('Counter', 'main', {
          value: (store.get('Counter', 'main')?.value ?? 0) + 1,
        }),
    }),
  }));

export type AppClient = ReturnType<typeof createAppClient>;
export type Counter = EntityOf<AppClient, 'Counter'>;

declare module '@nkzw/fate' {
  interface ClientRegistration {
    client: AppClient;
  }
}
```

The `counter` root refers to a `Counter` with ID `main`. Its `defaults` function gives it an initial value of `0`. The `counter.increment` mutation reads the current value and increases it by one.

`registerClientSchema` adds these definitions to the client and returns the same instance with the updated types. Call it before making requests or writing data. `ClientRegistration` makes those types available to the hooks, and `EntityOf` gives us the `Counter` type for our views. In a monorepo, keep each app's registration in its own TypeScript project.

Now we can pass the client to the `FateClient` provider and render two counter panels:

```tsx
import { Suspense } from 'react';
import { FateClient } from 'react-fate';
import { CounterPanel } from './CounterPanel.tsx';
import { createAppClient } from './state.ts';

const fate = createAppClient();

export function App() {
  return (
    <FateClient client={fate}>
      <Suspense fallback={<p>Loading…</p>}>
        <CounterPanel />
        <CounterPanel />
      </Suspense>
    </FateClient>
  );
}
```

This app runs entirely in the browser. It doesn't need a transport, fate's Vite plugin, or code generation. The definition helpers are shared with `@nkzw/fate/server` and are also available from `@nkzw/fate` and `vue-fate`. You can use the same definitions in a Vue app with the [Vue provider and hooks](/guide/vue).

## Reading and Updating State

Now that we have defined the counter, let's build `CounterPanel`. We select the counter's `value`, request it with `useRequest`, and read it with `useView`:

```tsx
import { useFateClient, useRequest, useView, view } from 'react-fate';
import type { Counter } from './state.ts';

const CounterView = view<Counter>()({ value: true });

export function CounterPanel() {
  const fate = useFateClient();
  const { counter } = useRequest({ counter: { view: CounterView } });
  const data = useView(CounterView, counter);

  return (
    <button type="button" onClick={() => fate.mutations.counter.increment()}>
      Count: {data.value}
    </button>
  );
}
```

Both panels refer to the same counter. Clicking either button increments its value and re-renders both components. As with server data, a component only re-renders when a field selected by its view changes.

Our mutation doesn't take any input, so we can call `fate.mutations.counter.increment()` without arguments. We can still pass options, such as `{ view: CounterView }`. Mutations that declare input fields require an `input` object, even when all of those fields are optional.

Without persistence, synchronous client mutations update the data immediately, before their returned promise settles. With [persistence](#persisting-client-state), fate saves the changes before making the confirmed state available to views.

You can also use `fate.actions.counter.increment` with `useFateAction` or React's `useActionState`. Dispatch it with `increment({})`, or pass options such as `increment({ view: CounterView })`. See [Actions](/guide/actions).

### Reading Without Suspense

Let's say we want our counter panel to show a placeholder when its data isn't available, without suspending. In React, we can pass `mode: 'cache-only'` to `useRequest`:

```tsx
export function CachedCounterPanel() {
  const result = useRequest({ counter: { view: CounterView } }, { mode: 'cache-only' });
  const data = useView(CounterView, result?.counter);

  if (!data) {
    return <p>Counter data is not available yet.</p>;
  }

  return <span>Count: {data.value}</span>;
}
```

The request returns `undefined` when the selected data is missing. We pass the optional ref to `useView` before checking the result, so both hooks run on every render. The panel updates when a mutation or persistence restoration supplies the data. For a root that looks up a task by ID, the root returns `null` when no task matches.

With `cache-only`, fate reads the cached data without fetching missing server fields or suspending. The default is still `cache-first`, which can suspend while restoring saved data or loading a server relationship. Wrap the panel in `Suspense` to show a loading state while keeping the rest of the app visible. See [Request Modes](/guide/requests#request-modes).

### Synchronous Reads Outside Components

We can also read the counter outside a component. For example, a keyboard handler can use `peekView` to read its current value synchronously:

```ts
const ref = fate.ref('Counter', 'main', CounterView);
const snapshot = fate.peekView(CounterView, ref);
const value = snapshot?.data.value;
```

If the counter is in memory, we get the same data as `readView`, including computed fields and optimistic updates. `peekView` returns `undefined` if the record or any selected field is missing, while fate is restoring saved data or after you dispose of the client. It never starts a request or reads from disk. If restoring fails, you can still read the records and relationships you already have in memory.

Let's say we want to show a little preview when you hover over an author's name. We might already have the name from the post, but the profile picture is still loading. We can use the [`UserView` we defined earlier](/guide/views#composing-views).

```ts
const authorRef = fate.ref('User', authorId, UserView);
const preview = fate.peekView(UserView, authorRef, { partial: true });
```

With `partial: true`, we can show the name right away. If the author is in memory, missing fields like `preview?.data.profilePicture` are `undefined`. This works for related records too. A saved `null` stays `null`. You only get the fields selected by `UserView`, and `readView` can still fetch the rest.

A peek doesn't subscribe to changes or keep the object in memory. Deferred fields stay deferred, and invalid refs or errors in a computation still throw. Use `await fate.readView(CounterView, ref)` when we want to load missing data.

## Typed Mutation Helpers

Let's move our counter's increment into a separate function. We can use `ClientStore` to type its store parameter and `ClientMutationBuilder` to define the mutations outside `registerClientSchema`:

```ts
import type { ClientMutationBuilder, ClientStore } from 'react-fate';

type Empty = Record<never, never>;
type CounterStore = ClientStore<{ Counter: Counter }, typeof schema>;
type Builder = ClientMutationBuilder<Empty, Empty, typeof schema>;

const increment = (store: CounterStore) =>
  store.update('Counter', 'main', {
    value: (store.get('Counter', 'main')?.value ?? 0) + 1,
  });

const defineMutations = ({ mutation }: Builder) => ({
  'counter.increment': mutation('Counter', {
    resolve: ({ store }) => increment(store),
  }),
});
```

`CounterStore` describes the counter records our helper can read. The schema determines which fields it can change. The builder's first two type parameters describe existing roots and mutations. Our app has no server data, so we pass empty records for both.

These types, along with `ClientMutationContext` for the full resolver context, are available from `@nkzw/fate`, `react-fate`, and `vue-fate`.

If we want to give `createAppClient` an explicit return type, we can use `ClientOf`:

```ts
import type { ClientOf } from 'react-fate';

type AppClient = ClientOf<typeof schema, ReturnType<typeof defineMutations>>;

export const createAppClient = (): AppClient =>
  createClient().registerClientSchema(schema, defineMutations);
```

Without added mutations, we can use `ClientOf<typeof schema>`. For a client with server data, pass the original client type as the third parameter: `ClientOf<typeof schema, ReturnType<typeof defineMutations>, BaseClient>`. The resulting type includes its server roots, mutations, and hydration scope alongside the client schema.

### Using a generated client

If you already generate a client for your server, we can add the counter to it. In `src/client-state.ts`, use the generated server roots and mutations for the builder above and export `fateOptions`.

```ts
import type { ClientMutations, ClientRoots } from 'react-fate/client';

type Builder = ClientMutationBuilder<ClientRoots, ClientMutations, typeof schema>;

export const fateOptions = { clientSchema: schema, clientMutations: defineMutations };
```

In `vite.config.ts`, add `clientSchema: './src/client-state.ts'` to your existing `fate({ ... })` options. The module runs wherever the client runs, so keep server-only imports out of it. You can omit `clientMutations` if you only need the schema.

Each call to `createFateClient` now registers the counter before returning. You can remove the manual call to `registerClientSchema` and the `ClientRegistration` declaration. Use `ReturnType<typeof createFateClient>` for the finished client outside the state module. Using that type to define its own mutations would create a circular reference.

## Client Queries

The counter above always refers to the same object. Let's say we are building a task list and want to look up a task by ID instead. We can define a root with `clientQuery.byId`:

```ts
import { clientQuery } from 'react-fate';

const task = clientQuery.byId('Task');
```

Add `task` to the schema's `roots`, alongside any fixed roots. Now a component can request an individual task and read its view:

```tsx
const { task } = useRequest({ task: { args: { id: taskId }, view: TaskView } });
const data = useView(TaskView, task);
```

The root accepts a string or finite number as its `id`. If the task doesn't exist, the request also returns `null`. Creating or deleting a matching task updates the request automatically.

We can still use `clientQuery` to define our own arguments and resolver. For example, to accept only string IDs:

```ts
import { z } from 'zod';

const task = clientQuery('Task', {
  args: z.object({ id: z.string() }),
  resolve: ({ args }) => args.id,
});
```

The resolver returns a task ID or `null`.

For a lookup by another field, such as a slug, the resolver can use `read(view, type, id)` to read a view of a client object. fate tracks the selected fields and reruns the lookup when they change. Query resolvers are synchronous. The view requested by the component can also include relationships to server objects, which fate loads when needed.

## Extending Server Data

Client state can also extend data from your server. Let's say we want to bookmark posts in our blog without adding a field to the database. We can add `bookmarked` to the existing `Post` type with `typeExtensions`:

```ts
import { clientSchema, dataView, type EntityOf } from 'react-fate';
import { createFateClient } from 'react-fate/client';
import { z } from 'zod';

const postState = dataView<{ bookmarked: boolean }>('Post')({
  bookmarked: true,
});

const schema = clientSchema({
  typeExtensions: {
    Post: { defaults: () => ({ bookmarked: false }), view: postState },
  },
});

const fate = createFateClient(options).registerClientSchema(schema, ({ mutation }) => ({
  'post.bookmark': mutation('Post', {
    input: z.object({ id: z.string() }),
    resolve: ({ input, store }) =>
      store.update('Post', input.id, {
        bookmarked: !store.get('Post', input.id)?.bookmarked,
      }),
  }),
}));

export type Post = EntityOf<typeof fate, 'Post'>;
```

The `Post` type now includes both the server fields and `bookmarked`. We can select `title` and `bookmarked` in the same view, and call `fate.mutations.post.bookmark({ input: { id: post.id } })` to toggle the bookmark. All components reading that post's bookmark update together. Register the extended client with `ClientRegistration` as in [Client Setup](#client-setup).

When a post first enters the cache, fate supplies the missing client fields from `defaults`. Refetching the post or receiving a live update preserves its bookmark. fate only requests server fields from the backend.

Choose field names that do not already exist on the server. The `input` parser can be any object with a `parse(unknown)` method, such as a Zod schema.

With Zod, we can give an input field a default. For example, `z.object({ amount: z.number().default(1) })` lets us call the mutation with `{ input: {} }`. The resolver receives `input.amount` as a number. Transforms work the same way: the caller passes the original value, and the resolver receives the parsed result.

fate uses Standard Schema input types when the parser provides them. For a parser with only a `parse` method, callers use the same type as its parsed result.

## Computed Fields

Let's extend our counter with a field that shows twice its value. We can define this with `memo` and select the fields it depends on:

```ts
import { memo, dataView } from 'react-fate';

type CounterData = { id: string; value: number };
const counter = dataView<CounterData>('Counter')({
  doubled: memo({
    resolve: (_item: CounterData, { value }) => value * 2,
    select: { value: true },
  }),
  id: true,
  value: true,
});
```

A component can now select `doubled: true` in its view. fate reads `value` for the computation, calculates `doubled`, and makes the result available to the component. Incrementing the counter updates components that select `doubled` too, even if they don't select `value` themselves.

Computed fields run when they are read. fate reuses the result until a dependency or field argument changes, so we don't need to keep the derived value in sync ourselves or provide a default for it. Computed fields can also depend on other computed fields.

What if we want to show how many tasks we've completed in a workspace? We can select `done` for each task, just like we would in a view.

```ts
progress: memo({
  resolve: (_item: WorkspaceData, { tasks }) =>
    `${tasks.filter(({ done }) => done).length} of ${tasks.length} complete`,
  select: { tasks: { done: true } },
}),
```

The second argument to `resolve` gives us one object per task. If we select `title` as well, we can read `task.title` and `task.done` together. For a single author, select `{ author: { name: true } }` and read `author.name`. You can't select a whole relationship with `author: true`.

The type of the first argument tells TypeScript which fields are available. For example, `CounterData` lets it infer that `value` is a number. This also works for nested fields, arrays and JSON objects. The return value keeps its type, even when you return an instance of a class. Treat both the inputs and the result as read-only since other components can share them.

`field()` is deprecated and will be removed in fate 4.0. When migrating a list, replace `select: { done: field('tasks.done') }` with the nested selection above. For a different result name, use `select: { headline: alias('title', true) }`.

### Field Arguments

Let's say our blog supports multiple languages and we want to display a post's title in English. We can pass arguments to the dependency just like we do in a view:

```ts
localizedTitle: memo({
  resolve: (_post: PostData, { title }) => title.toUpperCase(),
  select: { title: { args: { locale: 'en' } } },
}),
```

Now `localizedTitle` reads the English title, even if another component requests `title` in a different language. Without `args`, the dependency reads the title with its default arguments.

We can also let the component choose the language by passing the computed field's arguments through to `title`:

```ts
localizedTitle: memo({
  resolve: (_post: PostData, { title }) => title.toUpperCase(),
  select: { title: { args: ({ locale }) => ({ locale }) } },
}),
```

A component can now select `localizedTitle: { args: { locale: 'en' } }`. Components reading the same post with the same arguments share the result, including when they use different views. If a `network-only` request updates that title, components reading `localizedTitle` update too. The calculation runs when the field is read, so unused computed fields don't run just because data was fetched.

To get the author's name in English, put the arguments on `name`. You can also give it a different name with `alias`.

```ts
select: {
  author: {
    english: alias('name', { args: { locale: 'en' } }),
  },
},
```

Now we can read `author.english` in `resolve`. Keep functions that calculate arguments free of side effects. Only client schemas let you pass arguments to fields selected by a memo.

Client computations must be synchronous. Circular dependencies are rejected when the schema is registered. Server authorization, asynchronous resolvers, and filtered database counts are not supported in client computed fields.

## Relationships

Client objects can have relationships just like server objects. Use another data view for a single object and `list(childView)` for a list of related objects, and register each client type in `types`. A relationship can also point to a server object by ID. fate fetches any missing server fields selected by a view.

Inside a mutation, `store.create` creates a client object with its defaults, `store.update` changes its stored client fields, and `store.delete` removes it. For example, we can create a task and add it to a board in the same mutation:

```ts
store.create('Task', { id: taskId, title: 'Pack for the trip' });
store.append('Board', boardId, 'tasks', taskId);
```

`store.append` adds the task without requiring us to read and copy the board's task list. The task and its list membership commit together. Appends preserve additions from other mutations, and an ID already in the list keeps its position. The objects being appended must already exist or have been created earlier in the mutation.

To remove the task from the board, use `store.remove('Board', boardId, 'tasks', taskId)`. The task stays in the store, and the other tasks keep their order. We can pass several IDs; missing IDs and duplicates are ignored. Use `store.delete` to delete the task itself.

Later reads inside the mutation see the removal, and it commits together with the other changes. Like `append`, `remove` applies to the list when the mutation commits, preserving unrelated additions and removals from other mutations.

Use `store.has(type, id)` to check whether an object exists, or `store.get(type, id)` to read a copy of its stored fields. `store.get` includes changes made earlier in the mutation. It can return partial data or `undefined` for a missing object. It doesn't fetch missing fields or calculate computed values. Use views to read computed fields and remote mutations to change server fields.

Let's say our board has thousands of tasks and we just want to increment a counter. We can read and update `count` without copying any of the tasks.

```ts
const board = store.get('Board', 'main', ['count']);
store.patch('Board', 'main', { count: (board?.count ?? 0) + 1 });
```

The third argument to `get` tells fate which fields to copy. If you include `tasks`, you'll get a copy of the tasks, too. Without that argument you get a copy of the whole board and its related records.

`patch` checks and saves changes just like `update`, but returns `void`. Both let you read your changes inside the mutation before fate saves them all together. TypeScript infers the store type in a resolver. Use `ClientMutationStore` if you move this code into a helper, or `ClientStore` if you only need the basic methods.

Reads inside a mutation exclude optimistic updates. For example, an increment reads the confirmed count so it does not apply its own optimistic increment twice.

The resolver's return value becomes the action result. fate applies the changes made through the store and `mutateRemote`. Returning a copy of an object from earlier in the mutation won't overwrite later edits to that object.

## Combining Client and Server Updates

Now let's say we want to like a post on the server and bookmark it on the client with a single action. We can call the existing `post.like` server mutation through `mutateRemote`:

```ts
'post.likeAndBookmark': mutation('Post', {
  input: z.object({ id: z.string() }),
  resolve: async ({ input, mutateRemote, store }) => {
    store.update('Post', input.id, { bookmarked: true });
    const result = await mutateRemote('post.like', input);
    return { ...result, bookmarked: true };
  },
}),
```

The like and bookmark appear together after the mutation succeeds. If the resolver throws, fate discards its pending cache changes and follows the usual [mutation error handling](/guide/actions). We can use the same optimistic update, insertion, removal, and invalidation options as with other mutations.

This applies to the client cache. A failure cannot undo a server transaction that has already committed.

Calls to a remote mutation for the same entity inherit the action's selection and field arguments. Calls for a different entity do not. Pass a third argument to select the remote response explicitly, for example `mutateRemote('post.like', input, { select: { likes: true } })`. You can also pass `view` here. Put any arguments on the fields in `view` or `select`.

## State Lifetime

Each fate client has its own state. Client roots and the objects they reference stay in memory for that client's lifetime. Other objects, including client fields on server data, follow the usual [cache lifetime rules](/guide/requests#cache-lifetime).

For SSR, create a separate client for each request. `dehydrate()` and `hydrate()` include client data. Hydration replaces untouched defaults while preserving later client edits under the default merge policy. See [SSR and Hydration](/guide/requests#ssr-and-hydration).

fate checks schema metadata when restoring a hydration snapshot. Change `hydrationScope` for incompatible changes that aren't reflected in that metadata. For saved client data, use [migrations](#migrations) to carry existing values forward when the schema changes.

## Persisting Client State

Our counter resets when we reload the page. To keep its value, we can save client state in IndexedDB. Install the adapter with `vp add @nkzw/fate-indexeddb`, then add persistence when creating the client:

```ts
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import { createPersistence } from '@nkzw/fate/persistence';
import { createClient } from 'react-fate';

const fate = createClient({
  persistence: createPersistence({
    key: 'my-app',
    storage: createIndexedDBStorage(),
  }),
}).registerClientSchema(schema, defineMutations);
```

Use a stable `key` for each app or account. When we open the app again, fate restores the counter before its views render. The same setup also saves client fields on server objects, such as our post bookmarks.

### Editing in two tabs

With IndexedDB and [Web Locks](/guide/persistence#other-storage-backends), open the counter in two tabs and increment it once in each. Even if the second tab was asleep when you clicked in the first, it picks up the saved value before it increments the counter. fate usually only loads the records that changed. It restores everything when you start a new client, migrate the schema or miss more changes than fate remembers. Unrelated edits you kept in memory stay in that tab.

What if a mutation calls `mutateRemote`? Other tabs can keep saving while you wait for the server. Before fate saves your changes, it checks what the other tabs saved in the meantime.

- If you edit a task's title and someone marks it complete, you keep both changes. If you both edit the title, the last save wins.
- If the other tab deleted the task you're editing or created a record with the ID you were about to use, your local save fails.

Keep the counter increment in its own client mutation. That way another tab can't change the count between reading it and saving the new value.

Saved client state survives remote cache expiration and `clearCache()`. Adding fields with defaults preserves existing values. For other changes to saved data, we can define a [migration](#migrations). Server fields still follow the ordinary [read cache lifetime](/guide/persistence#cache-lifetime).

When a mutation changes client data, fate saves the changed objects and lists in a single transaction, including deletions. Views receive the confirmed state after the save succeeds. If saving fails, the mutation reports the error and keeps the previous confirmed state. We can still use optimistic updates to show a change while it is being saved.

Updating the counter writes the changed data rather than the entire saved graph. Tabs sharing the same persistence key coordinate their writes and check for newer saves before running a client mutation. Pass `persist: false` for a mutation whose changes should only stay in memory.

Set `clientState.maxBytes` to configure the saved graph's storage budget separately from the read cache. It defaults to the value of `maxBytes` (25 MiB by default). Use `clientState.limits` to adjust serialization limits per entry, such as `maxStringLength` for a long serialized document.

### Expiring saved records

By default, saved client records stay on disk until you delete them. To discard abandoned drafts after a week, set `maxAge` in milliseconds on the client type:

```ts
const schema = clientSchema({
  types: {
    Draft: {
      defaults: (id) => ({ body: '', id }),
      maxAge: 7 * 24 * 60 * 60 * 1000,
      view: dataView<{ body: string; id: string }>('Draft')({ body: true, id: true }),
    },
  },
});
```

If you save a draft on Monday and edit it on Friday, you get another week from Friday. Opening the draft, migrating it or editing it only in memory won't extend that time. Older drafts without a timestamp get a full week from the first time you restore them.

fate removes expired drafts and references to them when a new client restores the data. A fixed root goes back to its default value. Other tabs see the change just like a saved edit. Leaving a tab open won't start a timer. Set `maxAge` to `0` to discard the record on the next restore, or use `persist: false` to keep a change in memory.

If you're already over `clientState.maxBytes`, you can still delete drafts or make them smaller. fate can add missing timestamps when restoring the same schema version, even if the store is full. Writes and migrations that grow the stored data beyond the limit fail. Migrations include new timestamps in that calculation.

This option applies to `types` only. Fields added to server records through `typeExtensions` keep their existing lifetime.

### Migrations

Let's say our app originally stored a task's text in a `label` field, and we want to rename it to `title`. We can keep existing tasks by incrementing `clientState.version` and adding a migration. Versions start at 1, so our first upgrade is version 2:

```ts
const persistence = createPersistence({
  clientState: {
    migrations: {
      2(state) {
        state.renameField('Task', 'label', 'title');
        state.mapRecords('Task', (record) => ({
          ...record,
          title: String(record.title).trim(),
        }));
      },
    },
    version: 2,
  },
  key: 'my-app',
  storage: createIndexedDBStorage(),
});
```

This migration renames `label` to `title` and removes whitespace around each title. `mapRecords` lets us change saved values or remove old fields while keeping each object's identity. `renameField` also handles saved list membership when renaming a relationship.

fate runs migrations in order before views read the saved data, then saves the complete upgrade in one transaction. Migration functions must be synchronous. Adding a field with a default doesn't require a migration.

If a migration fails, the previous saved version stays on disk. A tab running an older version reports an error if it tries to open or write data that has already been upgraded. New installations start at the configured version.

## Client-only Template

You can start with a complete client-only app using `create-fate`:

```sh
vp create fate -- --template client-only
```

The template includes a task list saved in IndexedDB. Pick React (the default), `--framework vue` or `--framework effect`. Try adding or completing a task, then reload the page to see the saved state.

Run `vp run build` to create static files in `dist/client/`. You can deploy them to a static host or directly to [Cloudflare](/integrations/cloudflare#client-only-apps).

From the fate repository, run `vp run dev:state` and open `http://localhost:6011` to try the React starter.

## Example

To try client state alongside server data, run `vp run dev` from the repository root. Click **Bookmark** on a post and watch other views of that post update. **Like & bookmark** also changes the server's like count. Refetch the post to see that its bookmark stays in place.

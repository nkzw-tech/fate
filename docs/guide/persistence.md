# Persistence

fate can keep data across page reloads and save mutations while a user is offline. When they come back, their views can show previously loaded data and their pending changes continue where they left off.

The same persistence setup can save [Client State](/guide/client-state#persisting-client-state), such as drafts or bookmarks. Client data stays saved when the remote cache expires or is cleared. You can use [migrations](/guide/client-state#migrations) to update its shape as your app changes.

## Client Setup

For a browser app, install the IndexedDB adapter:

```sh
vp add @nkzw/fate-indexeddb
```

Then pass `persistence` when creating the client:

```tsx
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import { createPersistence } from '@nkzw/fate/persistence';
import { createFateClient } from 'react-fate/client';

const fate = createFateClient({
  persistence: createPersistence({
    key: `workspace:${workspaceId}:user:${userId}`,
    storage: createIndexedDBStorage(),
  }),
  url: '/api/fate',
});
```

By default, fate saves loaded data for **one day**, with a storage budget of **25 MiB**. Use `maxAge` (milliseconds) and `maxBytes` to change those defaults:

```tsx
persistence: createPersistence({
  key: `workspace:${workspaceId}:user:${userId}`,
  maxAge: 3 * 24 * 60 * 60 * 1000,
  maxBytes: 50 * 1024 * 1024,
  storage: createIndexedDBStorage(),
}),
```

Create the client after you know which user is signed in. Use a different `key` for each account and workspace, matching the authenticated scope in your [server setup](#server-deduplication). When switching accounts, dispose the old persistence session and create a new client.

> [!NOTE]
>
> Persistence saves data. To load the app itself while offline, you'll also need a service worker for its HTML, JavaScript, and other assets.

## Cache Lifetime

You can keep a screen's data longer by passing `persist` to its request. For example, to save posts for three days:

```tsx
const { posts } = useRequest(
  {
    posts: { list: PostView },
  },
  {
    persist: { maxAge: 3 * 24 * 60 * 60 * 1000 },
  },
);
```

The same option works with `fate.request(...)` and Vue's `useRequest`. Objects shared by several requests are saved once, and remain available while a saved request needs them.

`maxAge` starts when data is fetched successfully. Reading saved data does not extend it. Pass `persist: { maxAge: 0 }` to skip saving a request; other requests may still save data they share with it.

Saved data can outlive the [in-memory cache](/guide/requests#cache-lifetime). fate loads it when a request needs it, rather than restoring the whole cache at startup.

## Filtering Server Records

Let's say we're building an inbox. We'd like to show the list of messages as soon as you open the app, but keep private messages in memory only. By default, fate saves every server type. We can choose which ones to save when we create the client.

```tsx
persistence: createPersistence({
  filter: (type) => type !== 'PrivateMessage',
  key: `workspace:${workspaceId}:user:${userId}`,
  storage: createIndexedDBStorage(),
}),
```

Open a private message and reload the page. The inbox item can still tell us which message to open by ID, but fate has to fetch the message again. If we only want to save inbox items, we can use `filter: (type) => type === 'InboxItem'` instead.

fate calls `filter` once per server type when it creates the client. That choice applies to requests, fields you load later, live updates and mutation results. With a generated client, TypeScript knows the type names in your project. If you define the function separately, import `ServerTypeName` from `@nkzw/fate`. Without a generated client, the type is `string`.

### What still gets saved?

The filter stops at the excluded record. Fields embedded in an inbox item stay with that item. IDs, request arguments, cursors, value roots and anything you copy into [client state](/guide/client-state) can still end up on disk.

For example, if you send a private message while offline, the queued mutation still contains the text you typed and any optimistic changes. Pass [`persist: false`](#skipping-persistence) if you want to send it without saving a copy on the device.

A client state field that points to an excluded record keeps only its ID. This happens for all server records if `maxBytes` can't fit the cache metadata. If you need more than the ID to fetch a record again, load it through its root query first.

When you exclude any type, fate skips saving raw entity selections made with `value` and raw entity mutation responses. Both can include nested records. If another tab sends a queued mutation, your tab can still get the result from the server's [receipt](#server-deduplication) without repeating the write.

### Changing the filter

If you start excluding private messages, fate clears the saved read cache, including messages you saved before adding the filter. The same happens when you change the set of saved types, remove the last exclusion or upgrade a filtered cache from 3.1.0 or earlier. Saved client state and compatible queued edits survive. Reload older tabs before saving more changes.

You can add, remove or rename types you only keep in memory without clearing the cache, as long as tabs sharing a key still save the same types and use the same `hydrationScope`. The default and generated scopes can change with your schema.

## Refreshing Data

How long would you like to keep the posts on disk? Set `maxAge` to choose when to discard them. To show saved posts right away and refresh them if they're at least a minute old, set `requestMode: { staleAfter: 60_000 }` on the client. fate remembers when it fetched them, even after you reload.

To refresh saved posts in the background on every mount, override the client default for this request.

```tsx
const { posts } = useRequest(
  {
    posts: { list: PostView },
  },
  {
    mode: 'stale-while-revalidate',
    persist: { maxAge: 3 * 24 * 60 * 60 * 1000 },
  },
);
```

Use `cache-first` to fetch only missing data, or `network-only` to require a fresh response. Expiration affects saved data, not data already displayed by a mounted view. See [Request Modes](/guide/requests#request-modes) and [Live Views](/guide/live-views).

Imagine you liked a post offline and then reloaded the page. Even a `network-only` request for that post waits for fate to restore pending edits before it fetches. It skips loading the saved response. Setting `persist.maxAge` to zero changes what gets saved and leaves this startup order in place.

If another tab holds the storage lock, the request can still be waiting when the server is available. Check the [persistence state](#persistence-state) before showing a connection error. A request's `timeout` includes the wait for storage. Timing out or aborting that read leaves the shared restore running.

## Cache Size

When you reach `maxBytes`, fate removes expired data and then the saved requests you used least recently. If a post also appears in another saved request, fate keeps it. The limit includes account information. Even with a tiny limit, fate remembers when you erased the account so an old tab can't bring it back.

Strings in saved reads and queued mutations count toward `maxBytes`. The separate limit on string length for server-rendered pages doesn't apply here. If fate can't save a post with its full content, it can still save a request for just the title.

Pending mutations are never evicted to make room for cached data. If a new mutation cannot fit, it fails before being applied optimistically or sent to the server. Already accepted mutations can still finish, even if their saved results temporarily exceed the budget.

## Actions & Mutations

Let's make the [Like button](/guide/actions#optimistic-updates) work offline. What happens if you like a post and close the tab before you're back online? fate can't save the function we passed to `like`. We could pass `optimistic: { likes: post.likes + 1 }` to save a fixed count. If we started with five likes, we'd see six when we reopen the app, even if someone else liked the post in the meantime.

To add one to the latest count instead, we can register the function with the client. Let's set up the client by hand, like we do in the [persistence example](https://github.com/nkzw-tech/fate/blob/main/example/persistence/main.tsx). Move the `createPersistence` call from [Client Setup](#client-setup) into a `persistence` variable.

```ts
import { mutation } from '@nkzw/fate';
import { clientRoot, createClient, createHTTPTransport } from 'react-fate';

const roots = { posts: clientRoot('Post') };
const mutations = {
  'post.like': mutation<Post, { id: string }, Post>('Post', {
    optimistic: ({ likes }) => (likes === undefined ? undefined : { likes: likes + 1 }),
  }),
};

const fate = createClient<[typeof roots, typeof mutations]>({
  mutations,
  persistence,
  roots,
  transport: createHTTPTransport({ url: '/api/fate' }),
  types: [{ fields: { likes: 'scalar', title: 'scalar' }, type: 'Post' }],
});
```

Once we've [set up the server](#server-deduplication) to handle retries, we can pass `optimistic: true` to use the function we registered. Make sure `PostView` selects `likes`.

```tsx
await fate.mutations.post.like({
  input: { id: post.id },
  optimistic: true,
  view: PostView,
});
```

Try going offline, liking a post and reloading the page. fate saves the mutation before showing the extra like or sending it to the server. When you reload, fate starts with the last confirmed count and adds your like again. Once you're back online with the app open, fate sends the mutation with the original ID.

By default, fate pauses delivery only when `navigator.onLine` is `false`. If your runtime doesn't provide that signal, fate tries to send queued mutations. To use your own connectivity check, pass `online: () => isConnected()` to `createPersistence`. If your runtime doesn't emit an `online` event, call `fate.persistence?.retry()` when connectivity returns.

### What if a mutation fails?

If you like a post and then add a comment, fate sends the like first. With Web Locks, tabs sharing a persistence key send one mutation at a time in the order you saved them.

- If the server is temporarily unavailable, fate keeps the like and waits to send the comment. It retries HTTP 401, 408 and 429, as well as failures of the entire request, like a proxy serving a 404 page during a deploy.
- If the request is invalid (HTTP 400) or too large (HTTP 413), sending the same request again won't help. fate marks it as failed.

On native HTTP and Void, throw a `FateRequestError` with `UNAUTHORIZED` if the user needs to sign in again. If they no longer have permission to like this post, throw `FORBIDDEN` in the mutation resolver. fate rolls back the like, keeps the failed input so you can inspect it and moves on to the comment.

If you set a custom HTTP status on a `FateRequestError`, fate uses that status to decide whether to retry. For example, a 429 keeps the like queued and a 409 rolls it back. An `INTERNAL_ERROR` with a 5xx status counts toward the [repeated server error limit](#repeated-server-errors) if you set one.

Upgrade servers before clients. Older versions of `createMutationIdempotency` report a missing or mismatched account as `FORBIDDEN`, which newer clients treat as a final refusal. The updated helper returns `UNAUTHORIZED` so delivery can resume with the original account. Custom idempotency adapters must do the same.

The promise you get back from the mutation stays pending until the server confirms the change, which might be when you come back online. [`useFateAction`](/guide/actions) lets you leave the page, but later calls on the same hook wait in memory. To save several offline edits, call `fate.mutations` directly for each one and [wait for the local save](#waiting-for-local-persistence). After a reload, use [Persistence State](#persistence-state) to show pending or failed edits.

### What can I read while I'm offline?

Liking a post saves enough of that post to undo the change. It doesn't save the entire feed. fate keeps the previous values of fields the mutation selects or changes, along with fields from saved reads of the post. If you add or remove a list item, fate also keeps the affected lists so it can undo that change.

A field you read with `persist: { maxAge: 0 }` can still be saved if the mutation selects or changes it. Include the fields your optimistic function needs in the mutation's view. Use `persist: false` to keep the mutation itself out of storage.

Once you're back online, the detail page can fetch missing fields even if your like is still queued. For a brand new post, fate waits for the server to confirm its ID first. It doesn't wait for later edits.

We can add client fields or change computations without invalidating saved server mutations. Their recovery data contains server fields. Saved client fields use [migrations](/guide/client-state#migrations). If you change the server schema or remove a mutation, see [how to recover pending edits](#recovering-edits-after-an-upgrade).

### Waiting for Local Persistence

Let's say we want to close our post editor once the change is saved on the device, even while offline. Each mutation promise has a `locallyPersisted` promise that we can wait for:

```tsx
const pending = fate.mutations.post.edit({
  input: { id: post.id, title },
  optimistic: { title },
});

void reportResult(pending);
await pending.locallyPersisted;
closeEditor();
```

Our editor closes after fate saves the mutation and the data needed to restore it after a reload. If the mutation is still waiting to be sent, it is also available in the [persistence state](#persistence-state) at this point. Awaiting `pending` waits for the server response instead.

The server can still reject the change after it was saved locally. Replace `reportResult` with your app's handler for the eventual result, including returned errors and rejected promises. A later rejection doesn't change the resolved `locallyPersisted` promise.

For [client mutations](/guide/client-state#reading-and-updating-state), `locallyPersisted` waits for the client data to be saved. The same property is available when calling `fate.actions` directly, including actions bound with `.with()`.

If validation or storage fails, `locallyPersisted` rejects, so our editor can stay open and show the error. It also rejects if the mutation isn't saved: when using `persist: false`, without persistence configured, or for a server mutation without durable delivery. Each mutation is saved separately; waiting for one save doesn't combine it with a later mutation.

### Skipping Persistence

For a call that should not be saved or retried, pass `persist: false`:

```tsx
await fate.mutations.analytics.record({
  input: { event: 'opened-settings' },
  persist: false,
});
```

The same option works with `fate.actions`. The call still waits for startup. If you stop waiting for the result during startup, fate can still send the mutation once storage is ready.

### Creating Objects Offline

Use client-generated IDs when creating objects that later offline mutations depend on. For example, creating a comment and then editing it can use the same ID for both calls.

If the server assigns IDs, wait for the creation result before sending a dependent mutation. fate does not rewrite IDs inside mutation inputs or cancel later mutations when a creation fails.

Inputs and fixed optimistic patches must be serializable. Inline callbacks require `persist: false`. For uploads, save the content first and queue a reference to it, or use `persist: false`.

## Choosing Which Mutations to Save

Let's say we only want to save likes and unlikes. With native HTTP or Void, pass `durableMutations` to the generated `createFateClient` or to `createHTTPTransport`.

```ts
const client = createFateClient({
  durableMutations: ['post.like', 'post.unlike'],
  persistence,
  url: '/fate',
});
```

With this setup, posting a comment skips the queue, even through `fate.actions`. If you leave out `durableMutations`, fate queues all server mutations when persistence is enabled. Pass `[]` to save just the read cache and client state.

You can always skip the queue for a single mutation with `persist: false`. Asking fate to save a mutation outside the list with `persist: true` fails before sending it. Only queued mutations need the server setup below.

## Server Deduplication

A connection can fail after the server has applied a mutation. Retrying a lost response must not increment a like count twice.

fate gives each saved mutation an identity and reuses it on retries. Your server must save the result and the database changes in **the same transaction**, then return that result if the mutation arrives again.

For the native HTTP transport, use `createMutationIdempotency`:

```ts
import { createMutationIdempotency } from '@nkzw/fate/persistence/server';
import { createFateServer } from '@nkzw/fate/server';

const server = createFateServer({
  // ...roots, sources, mutations, context...
  idempotency: createMutationIdempotency({
    scope: (ctx) => `workspace:${ctx.workspace.id}:user:${ctx.user.id}`,
    store: {
      transaction: (ctx, scope, id, run) =>
        database.transaction(async (tx) => {
          await lockMutationIdentity(tx, scope, id);
          return run({
            context: { ...ctx, db: tx },
            read: () => readReceipt(tx, scope, id),
            write: (receipt) => insertReceipt(tx, scope, id, receipt),
          });
        }),
    },
  }),
});
```

Your app supplies the database and receipt helpers. Lock each `(scope, id)` across server processes, and use `ctx.db` for mutation writes so they share the receipt's transaction. See the [complete SQLite example](https://github.com/nkzw-tech/fate/blob/main/example/persistence/server.ts). In a Void app, use the store from `void-fate`; see the [Void integration](/integrations/void#persistence).

Keep receipts for as long as an offline client might retry. For mutations with an expiry, we can clean up their receipts as described in [Receipt Retention](#receipt-retention). For effects outside the database, such as payments or emails, use the destination's idempotency support and a transactional outbox.

### Receipt fingerprints

Let's say you liked post `7`. If you retry that mutation, the server needs to know that you're still liking post `7`. A receipt stores the original result and a fingerprint that fate uses to compare requests. Within the same account or workspace, retrying with the same mutation ID, input and selection returns the original result, even if the count has since changed. Reusing that ID to like post `8` fails.

By default, fate uses SHA-256. No secret is required. To prevent someone with only a database copy from checking guesses against the fingerprint, pass `receiptKeys` to `createMutationIdempotency` or [`createVoidMutationIdempotency`](/integrations/void#server). This switches new receipts to HMAC-SHA-256.

```ts
const idempotency = createMutationIdempotency({
  receiptKeys: [{ id: 'v1', key: config.receiptKey }],
  scope: (ctx) => `workspace:${ctx.workspace.id}:user:${ctx.user.id}`,
  store,
});
```

The full-stack starters generate a development `FATE_RECEIPT_KEY` in `server/.env` or, for Void, the root `.env`. For production, generate a dedicated random secret, for example with `openssl rand -hex 32`. Keep it outside the database and share it across server instances. fate only uses keys you pass explicitly. Omit `receiptKeys` to use SHA-256. An empty list, duplicate IDs or secrets shorter than 32 UTF-8 bytes fail at setup.

**The result remains readable, and the offline queue stores the input on the device.** Keep passwords, tokens and other secrets out of durable mutations. Use [`durableMutations`](#choosing-which-mutations-to-save) to list only operations safe to save, or send an individual call with `persist: false`.

#### Rotating keys

Let's rotate the key from `v1` to `v2` without losing the ability to retry a like.

1. Add `v2` after `v1` on every server. The first key still signs new receipts.
2. Once every server knows both keys, put `v2` first.
3. Keep `v1` until clients can no longer retry mutations signed with it.

Give each secret its own ID using letters, digits, dots, dashes or underscores. Replacing the secret under the same ID makes a retry look like a different request. If the key is missing, fate returns a retryable error and leaves the original write alone.

## Receipt Retention

Let's say a user likes a post, but closes the app before receiving the server response. When they return, fate retries the mutation with the same ID. The server reads its saved receipt and returns the result without adding another like.

By default, a queued mutation expires after **30 days**, including time spent offline. We can change this with `mutationMaxAge` on `createPersistence`. The server's `createMutationIdempotency` also defaults to 30 days through its `maxAge` option. To allow a longer lifetime, configure both sides.

The mutation ID includes its creation time and expiry. Retries and page reloads keep the same ID, so changing the configuration only affects new mutations. The server rejects mutations from a client clock more than five minutes ahead. A clock that is behind gives the mutation less time to reach the server.

### Repeated Server Errors

What if the resolver for `post.like` keeps throwing? By default, the comment you wrote after liking the post has to wait until the like succeeds, fails permanently or expires.

If you'd rather let the comment through after an hour of server errors, add this option to `createPersistence` in every tab.

```ts
const persistence = createPersistence({
  key: `workspace:${workspaceId}:user:${userId}`,
  mutationServerErrorMaxAge: 60 * 60 * 1000,
  storage: createIndexedDBStorage(),
});
```

The hour starts with the first internal error for that like. It includes time offline and survives reloads. If the like returns another internal error after the hour is up, fate asks for the receipt without sending the like again.

- The server has a receipt. fate uses it to confirm the like.
- The server confirms there's no receipt. fate rolls back the like, rejects the promise, keeps the input with `failureReason: 'server-error'` and sends the comment.
- The server can't tell us. fate keeps retrying with the original mutation ID.

Network errors and failures of the entire request never start the clock or trigger this check.

Choose a limit only if the app can handle a failed write during a prolonged service outage. The limit applies to `INTERNAL_ERROR` and `INTERNAL_SERVER_ERROR` responses for a specific mutation. For GraphQL, return the code on the mutation field itself. For tRPC, preserve the procedure path and error code. Make sure your [adapter](#trpc-graphql-and-custom-transports) honors `replayOnly`.

`createMutationIdempotency` returns `NOT_FOUND` with `issues.fateReceiptMissing: true` after checking the receipt store. Forward this flag in GraphQL error `extensions` or tRPC error `data`. A missing route can also return `NOT_FOUND`, so a receipt lookup without this flag leaves the write queued.

### Cleaning Up Receipts

Save the receipt's optional `expiresAt` timestamp with its result. We can delete expired receipts once every server handling these mutations enforces expiry. Allow some extra time for differences between server clocks. For example, a daily job could delete receipts that expired more than a day ago.

This is why mutations have a fixed deadline. If we deleted a receipt while its mutation could still be retried, the server would have no way to know that it had already applied the change. Rejecting expired mutations lets us clean up receipts without applying the same mutation again.

Native HTTP delivery uses protocol version 4 for all mutations. Older native servers reject these requests before executing them. Custom durable transports must also enforce expiry and preserve the `MUTATION_EXPIRED` error (HTTP 410).

### Handling Expired Mutations

When a mutation expires, the server returns `MUTATION_EXPIRED`, even if its receipt has already been deleted. fate rolls back the optimistic update and keeps the input in persistence with `status: 'failed'` and `failureReason: 'expired'`.

For our like button, the server may have applied the like before the user closed the app. We should refresh the post before deciding whether to offer another attempt. fate doesn't assign a new ID or retry the expired mutation automatically. After handling the failure, call `session.discard(id)` to remove it from the queue.

When the receipt and database changes share a transaction, the server applies each mutation ID at most once within its lifetime. A mutation can still expire before reaching the server. Effects outside that transaction need their own idempotency support.

### Existing Receipts

Upgrade all servers sharing a receipt table together. Older servers can't read the new fingerprints. You can keep the same clients and database schema. Store `fingerprint` exactly as fate gives it to you.

**Keep the receipts you already have.** Deleting one too early could let a retry add a second like. fate can still use older receipts after you enable `receiptKeys`. It leaves existing rows untouched, so they can still contain the original input until you remove them.

Older mutation IDs have no expiry. `createMutationIdempotency` accepts them by default, so their receipts need to stay saved. After retiring older clients, set `allowLegacyIdentities: false` to reject these mutations with the same expiry error. Once all server instances use that setting, their receipts can be deleted too.

## tRPC, GraphQL, and Custom Transports

For other transports, provide `mutateDurably(name, input, select, identity)` with the same server deduplication. One option is to use a native fate endpoint alongside your existing backend:

```tsx
const durableHTTP = createHTTPTransport<MyAPI>({
  url: '/api/fate',
});

const fate = createFateClient({
  // ...your generated tRPC or GraphQL client options...
  persistence: createPersistence({ key: accountKey, storage: createIndexedDBStorage() }),
  mutateDurably: durableHTTP.mutateDurably,
});
```

Use the same authentication, mutation names, inputs, results, and IDs on both endpoints. A GraphQL adapter must decode global IDs and return the unwrapped result. It also receives selected field arguments as a fifth parameter; forward them when needed.

You can use the idempotency helper inside an existing resolver too:

```ts
return idempotency.execute({
  ctx,
  identity: input.identity,
  input: input.update,
  name: 'post.update',
  select: input.select,
  resolve: (transactionContext) => updatePost(transactionContext, input.update),
});
```

Forward the entire identity on every attempt. When `identity.replayOnly` is true, the endpoint must return the saved result or a `NOT_FOUND` error for that mutation without running it again. `createMutationIdempotency` handles this for you.

For tRPC, throw `UNAUTHORIZED` when the user needs to sign in again. A `FORBIDDEN` error from `createContext` looks the same as one from the procedure, so both permanently refuse the mutation. If the tRPC link cannot parse a response and drops its HTTP status, fate retries the request.

We can also send saved mutations through an existing GraphQL route. Set `durableMutations` to the supported mutation names without passing a custom `mutateDurably` adapter. fate sends each listed mutation separately, adding `@fateDurable` to the operation and its identity to `extensions.fateMutation`.

Set up the server before enabling this option. Declare `directive @fateDurable on MUTATION`, then wrap the single mutation with `createMutationIdempotency` in your execution middleware. For requests with `identity.replayOnly`, return the saved GraphQL result or a GraphQL error with `extensions.code: 'NOT_FOUND'` without running the mutation. A server without the directive rejects the operation during GraphQL validation.

For a custom GraphQL adapter that supports only some mutations, pass `durableMutations: ['setLocale', 'updateSettings']` alongside `mutateDurably`. Other mutations skip the queue. Explicit `persist: true` fails for an unsupported mutation, and previously queued calls remain saved if the adapter stops supporting them. Omitting the list means the adapter supports every mutation.

You can use persistence for cached reads and client state before adding a durable mutation adapter. Server mutations skip the queue by default in that setup. Pass `persist: true` when a call must be saved before delivery. It fails before sending if persistence or the adapter is missing.

Keep the same `durableMutations` list in every tab sharing a key. If the adapter is temporarily unavailable, your pending changes stay saved.

What if you remove `post.like` from the list? If fate never sent the like, it marks it as failed, keeps the input and moves on. If fate already tried to send it, the post might have been updated. Delivery pauses until a client that supports `post.like` can look up the result with the original mutation ID.

For GraphQL, return a standard `extensions.code` or numeric `extensions.http.status` for terminal client errors. Unrecognized execution errors remain retryable for saved mutations.

To refuse a saved GraphQL mutation permanently, return HTTP 200 with a null mutation result and a single error on the mutation field with `extensions.code: 'FORBIDDEN'`. Use `UNAUTHENTICATED` or `UNAUTHORIZED` when the user needs to sign in again. A 403 for the whole request or a `FORBIDDEN` error on a nested field keeps the mutation queued because the write may already have succeeded.

## Persistence State

To show “Restoring changes…” during startup, read the current state and subscribe before waiting for `session.ready`.

```tsx
const session = fate.persistence!;
const update = () => {
  const { status, error, mutations } = session.getSnapshot();
  // Show progress while status === 'restoring', then show pending edits or an error.
};
const unsubscribe = session.subscribe(update);
update();
```

Each mutation exposes its ID, name, input, status (`queued`, `sending`, or `failed`), and last error. `getSnapshot()` also works with React's `useSyncExternalStore`.

If you open the app and see an empty draft, check `session.getSnapshot().status` before you assume the draft is gone. If fate couldn't restore your data, `session.ready` rejects and the status is `'error'`. You may be seeing the default value.

You can still open posts and send immediate mutations. fate can read what's in memory and fetch missing data. It rejects mutations that need to be saved before sending them and leaves your saved client state untouched.

Create a new client to try restoring again. If the initial restore succeeded and a later read from disk fails, fate can fetch that data from the server and keep using persistence.

Read-cache writes are batched. Before a reload you control, call `flush()` to save the latest data:

```tsx
await session.flush();
window.location.reload();
```

Mutations are saved automatically before delivery. You can retry delivery or discard an unsent or failed mutation:

```tsx
session.retry();
await session.discard(mutationId);
```

`retry()` respects the retry delay. Once a mutation has been attempted, it cannot be discarded until its outcome is known: it may have committed on the server.

A framework integration can pass `autoConnect: false` to `createPersistence` and call `session.setConnected?.(true)` on mount. Reads can restore saved data before mount. Disconnecting stops subscriptions and background delivery. Pending mutation promises reject, and saved mutations remain queued for the next connection.

When leaving an account, dispose its session and unsubscribe:

```tsx
session.dispose();
unsubscribe();
```

Disposal stops delivery and removes optimistic updates from memory. Saved mutations remain available to the next client using the same key.

## Clearing Saved Data

To remove the saved read cache, call `clearCache()`:

```tsx
await fate.persistence!.clearCache();
```

This leaves in-memory data, queued mutations, and saved client state intact. For example, clearing cached posts keeps the bookmarks defined in your client schema.

What if someone wants to remove their account from a shared computer? Give each account and workspace its own key, like `account:42:workspace:7`. Keep your own storage keys separate from the JSON arrays fate uses as keys. To remove the saved posts, bookmarks and queued mutations together, call `erase` on the [persistence session](#persistence-state).

```tsx
await session.erase();
```

After the erase succeeds, fate disposes of the session. Drop the old client and create a new one the next time someone signs in. You still need to sign the user out and clear any data your app keeps in memory. Their posts on the server are unchanged.

If there are pending or failed edits, `erase()` refuses to delete them. Ask the user whether they want to discard those changes before calling `session.erase({ discardPending: true })`. If a write might already have succeeded on the server, both calls fail. Reconnect and check the result first.

Other tabs using the same key stop using their old sessions when they see the change or next check storage, even if someone has already signed back in. This requires a shared lock across tabs. Close tabs running versions of fate that don't support `erase` first.

### Recovering edits after an upgrade

Change `hydrationScope` if your new data model or mutation inputs can't read the old data. fate discards incompatible saved reads. A mutation that was never sent can fail locally. If the previous version tried to send it, the queue pauses until you know what happened.

Open a compatible version of the app with the original key and scope. It can retry with the same mutation ID and recover the receipt. Until then you can't discard the mutation or erase the account.

## Other Storage Backends

To use storage other than IndexedDB, implement `PersistenceStorage`:

```ts
interface PersistenceStorage {
  deleteRanges?(ranges: {
    keys: ReadonlyArray<string>;
    prefixes: ReadonlyArray<string>;
  }): Promise<void>;
  read(key: string): Promise<unknown>;
  readMany?(keys: ReadonlyArray<string>): Promise<Array<unknown>>;
  scan(
    prefix: string,
    after?: string,
    limit?: number,
  ): Promise<Array<{ key: string; value: unknown }>>;
  writeBatch(entries: ReadonlyArray<readonly [string, unknown]>): Promise<void>;
  exclusive<T>(key: string, run: () => Promise<T>): Promise<T>;
  subscribe?(key: string, listener: () => void): () => void;
}
```

Values can be stored as JSON. `scan` returns keys in ascending order after the optional cursor, up to the limit (64 by default). `writeBatch` must commit all entries atomically; `undefined` deletes a key.

`deleteRanges` lets `erase()` skip reading the values it deletes. Remove the exact keys and all keys starting with any supplied prefix in one transaction, then notify subscribers to the exact keys. Without this method, fate scans each prefix in pages and submits one atomic `writeBatch` with all the keys.

`readMany` is optional. Return one value per input key in the same order, including `undefined` for missing keys. fate requests bounded batches; adapters without this method use bounded concurrent `read` calls. The IndexedDB adapter reads each batch in one transaction.

`exclusive` coordinates tabs or processes sharing storage. Different lock names must be independent and allow nesting. `subscribe` notifies other clients after a write commits; without it, clients check during delivery and explicit retries.

The IndexedDB adapter uses Web Locks to coordinate writes and mutation delivery across tabs. When Web Locks are unavailable, it queues operations for the same database and key within each tab. Writes still persist, but simultaneous edits from different tabs can overwrite each other.

Browser storage can be cleared or evicted, so choose another backend if your app needs stronger retention. Use refetching or [Live Views](/guide/live-views) to receive fresh server data.

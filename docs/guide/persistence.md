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

By default, fate saves all server record types. If an inbox can show private messages but should keep their contents in memory, choose which types to save on the client.

```tsx
persistence: createPersistence({
  filter: (type) => type !== 'PrivateMessage',
  key: `workspace:${workspaceId}:user:${userId}`,
  storage: createIndexedDBStorage(),
}),
```

To save only inbox items, use `filter: (type) => type === 'InboxItem'`. TypeScript infers `type` as the union of server type names registered by generated clients in your TypeScript project. For a standalone filter, import `ServerTypeName` from `@nkzw/fate`. Without a generated client, it falls back to `string`.

fate calls the filter once per registered server type when creating the client. The same decision applies to requests, fields loaded later by a view, live updates and mutation results.

An inbox item can still save a reference to a private message by ID. After a reload, a view that needs the message fetches it again. Saving stops at an excluded record. Embedded fields follow their parent. [Client state](/guide/client-state) relationships keep only the ID for excluded types, or for all server types when `maxBytes` cannot fit the cache metadata. If refetching needs another field, load the record through its root query first.

Tabs sharing a persistence key can keep using the same filtered cache when you add, remove or rename memory-only types, as long as the included types and `hydrationScope` stay the same. Default and generated scopes can change when the schema changes.

Changing which types you save, starting to exclude types or removing the last exclusion resets the read cache. Upgrading a filtered cache from 3.1.0 or earlier also resets it once. Saved client state and compatible queued edits survive the reset. Reload older tabs before saving more changes.

The filter applies to normalized server records. Request arguments, IDs, cursors, value roots and data copied into client state can still be stored. Durable mutations save their inputs and optimistic patches. Use [`persist: false`](#skipping-persistence) for a mutation whose input must stay in memory.

When any type is excluded, fate skips raw entity selections made with `value` and keeps raw entity mutation responses out of storage because they can contain nested records. If another tab delivers a queued mutation, the waiting tab can retrieve its result from the server receipt without executing the mutation again.

## Refreshing Data

Use `maxAge` to choose how long to keep saved data. Set `requestMode: { staleAfter: 60_000 }` on the client to show restored data immediately and refresh it on a read once it's at least a minute old. Restoring data preserves its original fetch time.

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

## Cache Size

When storage reaches `maxBytes`, fate removes expired data and the least recently used saved requests. Shared objects remain available while another saved request needs them. The budget includes account metadata. Even with a very small budget, fate keeps a generation token so an old tab cannot restore erased data.

String values in cached reads and queued mutations count toward `maxBytes`. The string length limit for hydration snapshots does not apply to these values. If fate cannot serialize a read, it skips that request and continues saving other requests, including narrower selections on the same record.

Pending mutations are never evicted to make room for cached data. If a new mutation cannot fit, it fails before being applied optimistically or sent to the server. Already accepted mutations can still finish, even if their saved results temporarily exceed the budget.

## Actions & Mutations

To increment a like count while offline, define the optimistic function alongside the mutation. fate stores the mutation name and input and looks up the function again after restart.

```ts
const like = mutation<Post, { id: string }, Post>('Post', {
  optimistic: (current) => (current.likes === undefined ? undefined : { likes: current.likes + 1 }),
});
```

With persistence and a [durable mutation transport](#server-deduplication) configured, select the registered updater with `optimistic: true`. Pass a view or selection that includes the fields the server should return. The saved selection stays the same across retries, even when the optimistic patch depends on changing cache data.

```tsx
const [result, like, isPending] = useFateAction(fate.actions.post.like, null);

like({
  input: { id: post.id },
  optimistic: true,
  view: PostView,
});
```

fate saves the mutation before applying the optimistic update or sending it to the server. Reloading reapplies the updater over the saved confirmed data. When the connection returns and the app is running, fate sends the mutation with the original ID.

By default, fate pauses delivery only when `navigator.onLine` is `false`. If your runtime doesn't provide that signal, fate tries to send queued mutations. To use your own connectivity check, pass `online: () => isConnected()` to `createPersistence`. If your runtime doesn't emit an `online` event, call `fate.persistence?.retry()` when connectivity returns.

Mutations are delivered in the order they were saved, one at a time per persistence key. Tabs sharing a key coordinate delivery. fate retries temporary failures, including HTTP 401, 408 and 429. A failure of the entire request, such as a proxy returning a 404 page during a deploy, also pauses delivery. HTTP 400 and 413 are final because each retry would send the same invalid or oversized body.

For native HTTP and Void, throw `FateRequestError` with `UNAUTHORIZED` when the user needs to sign in again. Use `FORBIDDEN` in a mutation resolver to refuse that write. fate rolls back the optimistic update, keeps the failed input for inspection and continues with the next saved mutation.

Upgrade servers before clients. Older versions of `createMutationIdempotency` report a missing or mismatched account as `FORBIDDEN`, which newer clients treat as a final refusal. The updated helper returns `UNAUTHORIZED` so delivery can resume with the original account. Custom idempotency adapters must do the same.

The mutation promise stays pending until confirmation, which can take until the user is back online. [`useFateAction`](/guide/actions) lets users navigate away, but later calls queued on the same hook wait in memory. To save several edits offline, call `fate.mutations` directly for each edit and [wait for local persistence](#waiting-for-local-persistence). After a reload, use [Persistence State](#persistence-state) to show pending or failed changes.

Views can load missing fields while an edit to an existing record is queued. For a new record, they wait for the server to confirm its ID. Later queued edits do not delay that read.

For offline recovery, fate saves the previous values needed by the mutation's selection and optimistic patch, plus fields from saved reads of the edited record. Editing a single row does not save the entire list. Changes to list membership also retain the affected lists for rollback.

A field loaded only with `persist: { maxAge: 0 }` can still be saved if the mutation selects or changes it. After a restart, a wider view may need to fetch missing fields. Include the fields a registered optimistic updater needs in its mutation view. Use `persist: false` to keep the mutation itself out of storage.

We can add client fields or change computations without invalidating saved server mutations. Their recovery data contains server fields; saved client fields use [migrations](/guide/client-state#migrations). If the server schema scope changes or a mutation is removed, fate keeps the mutation's input and marks it as failed.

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

The same option works with `fate.actions`.

### Creating Objects Offline

Use client-generated IDs when creating objects that later offline mutations depend on. For example, creating a comment and then editing it can use the same ID for both calls.

If the server assigns IDs, wait for the creation result before sending a dependent mutation. fate does not rewrite IDs inside mutation inputs or cancel later mutations when a creation fails.

Inputs and fixed optimistic patches must be serializable. Inline callbacks require `persist: false`. For uploads, save the content first and queue a reference to it, or use `persist: false`.

## Choosing Which Mutations to Save

With native HTTP or Void, pass `durableMutations` to the generated `createFateClient` or to `createHTTPTransport`. By default, all server mutations are queued when persistence is enabled. Use `durableMutations: []` to persist only client state and cached reads, or list the server mutations that can be retried.

```ts
const client = createFateClient({
  durableMutations: ['post.like', 'post.unlike'],
  persistence,
  url: '/fate',
});
```

Other server mutations send immediately, including calls through `actions`. For an individual call, `persist: false` always sends immediately. Requesting `persist: true` for a mutation outside the list fails before sending. Only queued mutations need server deduplication.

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

For each durable mutation, fate stores a fingerprint of the request and the original result. A retry with the same scope, mutation ID, input and selection gets that result back, even if the record has changed since the write. Reusing the ID for a different request fails.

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

Give every new secret a new ID using letters, digits, dots, dashes or underscores. A changed secret under the same ID looks like a different request. The first key signs new receipts. For a rolling rotation, add the new key second on every server, then move it first. Keep previous keys while their receipts can still be retried. If a key is unavailable, fate returns a retryable server error without running the mutation again.

## Receipt Retention

Let's say a user likes a post, but closes the app before receiving the server response. When they return, fate retries the mutation with the same ID. The server reads its saved receipt and returns the result without adding another like.

By default, a queued mutation expires after **30 days**, including time spent offline. We can change this with `mutationMaxAge` on `createPersistence`. The server's `createMutationIdempotency` also defaults to 30 days through its `maxAge` option. To allow a longer lifetime, configure both sides.

The mutation ID includes its creation time and expiry. Retries and page reloads keep the same ID, so changing the configuration only affects new mutations. The server rejects mutations from a client clock more than five minutes ahead. A clock that is behind gives the mutation less time to reach the server.

### Repeated Server Errors

By default, a crashing resolver can hold up later mutations until the first one expires. To limit that wait, set `mutationServerErrorMaxAge` on `createPersistence` in every tab. For example, `60 * 60 * 1000` allows one hour after the first internal error for that mutation. This time includes time offline and survives reloads. Network failures and errors for the entire request never start or trigger this limit.

When the mutation returns another internal error after the limit, fate asks for its receipt without running the mutation again. A saved receipt confirms the write. If the server explicitly confirms the receipt is missing, fate rolls back the optimistic update, rejects the promise, preserves the input with `failureReason: 'server-error'` and sends the next mutation. If the receipt lookup is unavailable, the queue keeps retrying with the original mutation ID.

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

Upgrade all servers sharing a receipt store together. Older servers cannot replay the new fingerprints. No database migration or client update is required for this change. Treat the store's `fingerprint` string as opaque.

fate can replay receipts saved before fingerprinting changed, including after you enable `receiptKeys`. Upgrading leaves existing rows untouched. Older receipts can still contain the original input until you prune them. Deleting a receipt early can let a retry repeat the write.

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

For a custom GraphQL adapter that supports only some mutations, pass `durableMutations: ['setLocale', 'updateSettings']` alongside `mutateDurably`. Other mutations send immediately. Explicit `persist: true` fails for an unsupported mutation, and previously queued calls remain saved if the adapter stops supporting them. Omitting the list means the adapter supports every mutation.

You can use persistence for cached reads and client state before adding a durable mutation adapter. Server mutations send immediately by default in that setup. Pass `persist: true` when a call must be saved before delivery. It fails before sending if persistence or the adapter is missing.

Without a durable adapter, queued mutations stay saved until the adapter is available again. Use the same list in every tab sharing a persistence key. If you narrow `durableMutations`, an excluded mutation that was never sent is marked as failed. Its input stays available for inspection or removal, and the queue continues. If delivery was already attempted, the server might have applied the change. Delivery pauses until a client that supports that mutation can recover the result using the original ID.

For GraphQL, return a standard `extensions.code` or numeric `extensions.http.status` for terminal client errors. Unrecognized execution errors remain retryable for saved mutations.

To refuse a saved GraphQL mutation permanently, return HTTP 200 with a null mutation result and a single error on the mutation field with `extensions.code: 'FORBIDDEN'`. Use `UNAUTHENTICATED` or `UNAUTHORIZED` when the user needs to sign in again. A 403 for the whole request or a `FORBIDDEN` error on a nested field keeps the mutation queued because the write may already have succeeded.

## Persistence State

Use `fate.persistence` to observe pending changes and storage errors:

```tsx
const session = fate.persistence!;
await session.ready;

const unsubscribe = session.subscribe(() => {
  const { status, error, mutations } = session.getSnapshot();
  // Show pending changes or report a storage error.
});
```

Each mutation exposes its ID, name, input, status (`queued`, `sending`, or `failed`), and last error. `getSnapshot()` also works with React's `useSyncExternalStore`.

If the initial restore fails, `ready` rejects and the snapshot reports `status: 'error'`. Reads can still use in-memory data and fetch from the server. Immediate server mutations still run. Durable mutations reject without sending, and saved client state stays protected from writes. Client state may show defaults, so check the snapshot before treating a draft as empty.

Persistence stays unavailable for that session. Create a new client to try restoring again. A later cache read failure after a successful restore can fall back to the network without disabling persistence.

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

To forget this account on the device, erase its saved reads, client state, and mutation journal together. Use a distinct key such as `account:42:workspace:7` for each account and workspace. Keep application keys outside the JSON array namespace fate uses internally.

```tsx
await session.erase();
```

Erasing disposes the session after the storage transaction commits. Drop the old client and create a new one for the next sign-in. Erasing local storage does not sign the user out, clear server data, or wipe references your app still holds in memory.

By default, queued or failed edits block erasure. After the user confirms that they want to lose those edits, call `await session.erase({ discardPending: true })`. If an attempted mutation could still have committed on the server, both calls reject. Reconnect and resolve its outcome first.

Other initialized sessions for the same key retire when they observe the erase or next check storage, even if the account has reopened. This requires a shared lock across tabs and a version of fate that supports erasure in each tab. Close older clients before relying on this guarantee.

Change `hydrationScope` when deploying incompatible data models or mutation inputs. fate discards incompatible saved reads. An incompatible mutation that was never sent can fail locally. If a delivery was attempted and the outcome is unknown, the queue pauses. Open a compatible client with the original persistence key and scope so it can retry with the same mutation ID and recover the receipt. Discard and erase stay blocked until the outcome is known.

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

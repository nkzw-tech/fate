# Upgrading to fate 3.0

Already on 3.2.1? [Skip to the upgrade checklist](#upgrading-from-3-2-1).

fate 3.0 fixes a bug that let one field change the value or authorization of another field on the same record. In 2.x, a resolver could read the arguments of the entire request. The cache only knew about the arguments on the field itself. A greeting could end up in the wrong language just because a name was requested alongside it.

**Each field now receives its own arguments or `undefined`.** For example, `id` tells the `user` query which user to load and `locale` tells `name` which language to use. You can reuse the same argument name at both levels, even if the value is an object.

Upgrade the server, generated clients and UI adapters together. There is no compatibility mode. [Check your deployment](#deploying-the-upgrade) before publishing either side.

## Audit your app

Start with the callbacks that can change what a user is allowed to see. TypeScript may still accept property reads that now return `undefined`.

1. **Check `authorize`, `resolver`, `memo` and dynamic `select` callbacks.** Replace lookups like `args?.name?.locale` with `args?.locale`. If a callback relied on a sibling's arguments, declare the argument on every field that needs it. Check what happens when the argument is absent. Keep the viewer and their permissions in server context.
2. **Check requests and views.** Keep IDs, filters and pagination for the root in the request's `args`. Move any arguments meant for a selected field to that field in the view. Check nested lists and aliases too.
3. **Check mutations.** Put write parameters in `input`. Put arguments for returned fields on `view` or `select`. The top-level mutation option `args` has been removed. A real property named `input.args` remains part of the write.
4. **Check custom integrations.** Search for `createResolver`, `createSourcePlan`, `getScopedArgs`, `fetchQuery`, `fetchList`, `separateMutationSelectionArgs` and `GraphQLSelectionArguments`. See the [adapter changes](#adapter-changes) below.

### Renaming memo helpers

Replace the deprecated fate exports `computed`, `ComputedField` and `ComputedSelection` with `memo`, `MemoField` and `MemoSelection`, respectively. Keep `computed` imports from Vue unchanged.

### Moving arguments onto fields

In 2.x, a request could pass `args: { id, name: { locale } }` to `user` and select `name: true`. In 3.0 that entire object goes to the root. To localize two fields, bind the locale to both.

```tsx
const UserView = view<User>()(({ locale }: { locale: string }) => ({
  greeting: { args: { locale } },
  name: { args: { locale } },
}));

const { user } = useRequest({
  user: { args: { id }, view: UserView({ locale: 'ja' }) },
});
```

The root reads `input.args.id`. Both field resolvers receive `{ locale: 'ja' }`, even when either one is selected alone.

```tsx
greeting: resolver({
  resolve: (user, context, args) => greet(user, args?.locale),
}),
```

For `resolver.resolve` and `authorize`, field arguments are the third parameter. For `memo.resolve`, they are the fourth, after the dependencies and context. A dynamic Prisma `select({ args, context })` receives the same field arguments.

### Verify the fix

Request the same ID in English, in Japanese, then in English again without clearing the cache. Check each field alone and together. The final read should return the original English values. Repeat with the argument omitted and a viewer who lacks access. Adding another selected field should never grant access.

## Adapter changes

With the built-in server adapters, pass the read resolver's entire `input` through to the source. In a mutation, forward `{ select, selectionArgs }` to the source separately from the write input.

A custom adapter receives a flat `SelectionArgs` map keyed by paths in `select`. For example, a list can take a root filter named `comments`, paginate each post's comments, and localize their text independently.

```ts
{
  args: { comments: { status: 'open' } },
  select: ['comments.text'],
  selectionArgs: {
    comments: { first: 3 },
    'comments.text': { locale: 'ja' },
  },
}
```

### Native HTTP and Void

Both use protocol version 4. By-ID requests only carry `selectionArgs`. Queries and lists keep their root arguments in `args`. In the example above, `getScopedArgs(input.selectionArgs, 'comments')` gives you `{ first: 3 }`. To load the comments through another source, pass `getNestedSourceInput(input, 'comments')`. The source gets these arguments.

```ts
{
  args: { first: 3 },
  selectionArgs: { text: { locale: 'ja' } },
}
```

### GraphQL

Regenerate the client. GraphQL puts each argument on the field it belongs to. To look up the arguments for `User.name`, replace `GraphQLSelectionArguments` with `GraphQLFieldArguments['User']['name']`.

For live subscriptions, accept the field arguments as a `JSON` variable in `fateLiveNode(args:)` and `fateLiveConnection(selectionArgs:)`. The connection's `args` still identifies the list.

### tRPC

`byIdInput` and `withConnection` include `selectionArgs`. In a custom query or mutation input schema, import the optional `selectionArgs` schema from `@nkzw/fate/server` and add it alongside `select`. Otherwise Zod can silently drop the field arguments. Reserve both names for the transport.

### Custom transports

Remove `separateMutationSelectionArgs`. When checking whether two attempts are for the same saved mutation, include the field arguments in the comparison.

| Method                                 | Where to read field arguments                                             |
| -------------------------------------- | ------------------------------------------------------------------------- |
| `fetchQuery`, `fetchList`              | `context?.selectionArgs`. The third argument contains the root arguments. |
| `fetchById`, `subscribeById`, `mutate` | Fourth argument                                                           |
| `mutateDurably`                        | Fifth argument, after the mutation identity                               |

### Native HTTP and live connections

If you construct requests by hand, use protocol `version` `4` and set `Content-Type: application/json` on both request batches and native live control POSTs. This includes test fixtures and deployment checks. The generated client handles both automatically.

Remove `live.allowLegacyConnections`. Custom native live clients must open the stream without a `connectionId` query parameter and use the secret from the `ready` event as `connectionId` in control POST bodies. Get a new secret on every reconnect. Void and GraphQL use their own live transports.

### Saved data from development builds

Remove `clientState.legacyScope`. Only early development builds stored client state under the hydration scope. If you used one, open the app with fate 2.9.1 and the original scope first to import the data. Apps using released versions can keep their existing storage keys, schema versions and migrations.

The mutation journal has used format 2 since persistence shipped in 1.5.0. If you still have a format 1 journal from a development build, let fate 2.9.1 migrate it and finish pending writes before upgrading. Version 3.0 rejects unsupported journals and leaves them untouched.

### Generated declarations

Vite leaves `.fate/client.d.ts` untouched. If an early generator created this file in your app, remove that generated declaration when you regenerate the client. Keep any declarations you wrote yourself.

## Deploying the upgrade

1. Let pending offline mutations finish against the old server before switching clients. Keep their receipts and avoid clearing the mutation journal.
2. Upgrade all fate packages and regenerate the client with `fate generate`. Rebuild the browser and SSR bundles together. Discard old SSR snapshots. The built-in persistence layer invalidates the old read cache automatically.
3. Switch clients and servers together or use a new endpoint for 3.0 while older clients finish on the old endpoint. The new native server rejects 2.x requests before running resolvers. Old native servers also reject the new requests. Refresh open tabs and reconnect live subscriptions.

## Upgrading from 3.2.1

Before deploying the new server, try these checks with your app's production settings.

1. **Type-check server memos.** If `label` reads `email` and only the owner can see it, make sure `label` handles `null`. This applies to older `authorize` callbacks, too. Annotate the second argument of `resolve` with the [type the other field returns](/integrations/server#data-view-resolvers). The `email` memo itself can still read the stored email.
2. **Start the server.** With [`maxPageSize`](/integrations/server#limiting-page-sizes), register a data view for every mutation result type. Registering a source also works. If [Drizzle](/integrations/server#drizzle) finds several ways to join two tables, tell it which columns to use. Use a custom source for composite keys. Check that the source can supply the columns each resolver selects.
3. **Open your busiest page.** A [native or Void batch](/integrations/server#native-fate-protocol) accepts 1,000 IDs by default across all by-ID reads. If you split the request, await each part before sending the next one so fate doesn't batch them together again. You can also adjust `maxIds`. Generated tRPC procedures apply the limit per call. A [native live stream](/guide/live-views#limiting-live-updates) allows 250 active or pending subscriptions by default. Adjust `live.maxSubscriptions` if needed.
4. **Try a new write and retry a saved one.** The [complexity estimate](/integrations/server#limiting-request-complexity) now includes fields a memo reads even if the client didn't ask for them directly. Check both requests against the limits you use in production.

### Upgrading durable mutation servers

If you're upgrading from 3.2.1 or earlier to a version with [receipt fingerprints](/guide/persistence#receipt-fingerprints), upgrade every server sharing the receipt table together. Keep [existing receipts](/guide/persistence#existing-receipts) so retries can recover completed writes. New receipts use SHA-256 automatically. You can opt into HMAC-SHA-256 with `receiptKeys` without changing the schema or the client.

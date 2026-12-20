# Upgrading to fate 3.0

Already on 3.2.1? [Skip to the upgrade checklist](#upgrading-from-3-2-1).

fate 3.0 fixes a bug that let one field change the value or authorization of another field on the same record. In 2.x, a resolver could read the arguments of the entire request. The cache only knew about the arguments on the field itself. A greeting could end up in the wrong language just because a name was requested alongside it.

**Each field now receives its own arguments or `undefined`.** Root arguments select the record or list. Field arguments select a variant of a field. You can use the same argument name at both levels, even when the value is an object.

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

- **Native and Void** use protocol version 4. By-ID operations carry only `selectionArgs`. On queries and lists, `args` contains only root inputs. Use `getScopedArgs(input.selectionArgs, path)` for one field or `getNestedSourceInput(input, 'comments')` to pass a subtree to a nested source. The latter returns `args: { first: 3 }` and `selectionArgs: { text: { locale: 'ja' } }` in the example above.
- **GraphQL** sends arguments on the corresponding GraphQL field. Regenerate clients and replace `GraphQLSelectionArguments` with `GraphQLFieldArguments['User']['name']` for the field you need. For live subscriptions, accept the path map as a `JSON` variable in `fateLiveNode(args:)` and `fateLiveConnection(selectionArgs:)`. The connection's `args` still identifies the list.
- **tRPC** includes `selectionArgs` in `byIdInput` and `withConnection`. Add the optional `selectionArgs` schema from `@nkzw/fate/server` next to `select` in custom query and mutation input schemas. Otherwise Zod may silently strip it. Reserve both names for the transport.
- **Custom transports** receive root arguments as the third parameter of `fetchQuery` and `fetchList`, and field arguments in `context?.selectionArgs`. For `fetchById` and `subscribeById` the fourth parameter is the field map. For `mutate` it is the fourth parameter, and for `mutateDurably` it is the fifth, after the identity. Remove `separateMutationSelectionArgs`. Include field arguments when comparing retries for a durable mutation.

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

If you're already on 3.2.1, start here. Run these checks before rolling out the new server.

1. **Type-check server memos.** A memo that selects another computed field receives its resolved value. If TypeScript reports a dependency mismatch, annotate the second argument of `resolve` with the [resolved shape](/integrations/server#data-view-resolvers). Handle `null` for fields with authorization, including deprecated callbacks. A memo can still read its own stored column.
2. **Start the server with production settings.** If you use [`maxPageSize`](/integrations/server#limiting-page-sizes), register a data view for every mutation result type. A source registration is enough. Check [Drizzle joins](/integrations/server#drizzle) for ambiguous mappings and composite keys. Map ambiguous joins explicitly and use a custom source for composite keys. Check that each resolver selects supported input columns.
3. **Exercise your largest screens.** A [native or Void batch](/integrations/server#native-fate-protocol) accepts 1,000 IDs by default across all by-ID reads. Simultaneous calls can be batched together again, so await each chunk or adjust `maxIds`. Generated tRPC procedures apply the limit per call. A [live stream](/guide/live-views) allows 250 active or pending subscriptions by default. Check `live.maxSubscriptions` against the busiest screen.
4. **Recheck request budgets.** The [complexity estimate](/integrations/server#limiting-request-complexity) includes implicit memo inputs. Test new writes and retries against existing receipts with the same budget you use in production.

### Upgrading durable mutation servers

If you're upgrading from 3.2.1 or earlier to a version with [receipt fingerprints](/guide/persistence#receipt-fingerprints), upgrade every server sharing the receipt table together. Keep [existing receipts](/guide/persistence#existing-receipts) so retries can recover completed writes. New receipts use SHA-256 automatically. You can opt into HMAC-SHA-256 with `receiptKeys` without changing the schema or the client.

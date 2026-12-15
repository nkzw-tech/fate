# void-fate

Void adapter for [fate](https://github.com/nkzw-tech/fate).

`void-fate` contains the server route helpers, SSE live transport, and React
client wrapper needed to use fate in a Void app without keeping adapter glue in
application code.

Deploy the same app to your own Cloudflare account or the Void platform.

## New Project

For a new Void app, start from the Void template:

```sh
vp create fate -- --template void
```

Use Vue instead of React with:

```sh
vp create fate -- --template void --framework vue
```

## Existing Project

`void-fate` requires Void 1.16.0 or later. Use matching versions of `void` and `@void/react`.

```sh
pnpm add @nkzw/fate react-fate void-fate void @void/react
```

## Cloudflare Deployment

From the project root:

```sh
vp exec void deploy --platform cloudflare
```

The Void template includes the `VOID_LIVE` Durable Object binding and class migration.
Void provisions resources, applies checked-in database migrations, and deploys the app
directly to your Cloudflare account. Commit the resource IDs saved in `wrangler.jsonc`.

After changing your database schema or auth configuration, run `vp exec void db generate`
and review and commit the migrations before deploying. See the
[Cloudflare integration](https://fate.technology/integrations/cloudflare) for migration
instructions for existing apps.

## Vite

Use the regular `react-fate` Vite plugin with the Void transport.

```ts
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    fate({
      module: './src/fate/server.ts',
      transport: 'void',
    }),
  ],
});
```

## Server

Create a fate live publish facade and pass its `live` instance to the fate
server. Define the Void stream separately so `defineLiveStream` is called once
from a single server-only module.

```ts
// src/fate/live.ts
import { createVoidFateSubscriptionHandler } from 'void-fate/server';
import { defineLiveStream } from 'void/live';
import { fateServer } from './server.ts';

export const fateStream = defineLiveStream({
  id: 'fate',
  onSubscribe: createVoidFateSubscriptionHandler(fateServer),
});
```

```ts
// src/fate/server.ts
import { createFateServer } from '@nkzw/fate/server';
import { createVoidFateLive } from 'void-fate/server';

export const fateLive = createVoidFateLive();

export const fateServer = createFateServer({
  live: {
    bus: fateLive.live,
    authorize({ canRead, topic }) {
      return topic.kind === 'entity'
        ? topic.type === 'Post' && canRead()
        : topic.kind === 'connection' && topic.procedure === 'Post.comments' && canRead();
    },
  },
  // context,
  // roots,
  // sources,
});
```

Void handles subscriptions separately from fate RPCs. Install `onSubscribe` to enforce `live.authorize` on the stream. Without a policy the hook denies every topic. The example checks that the viewer can read the post before subscribing to it or its comments. It refuses procedure-wide broadcasts. Only enable `allowAnonymousControl` for public streams.

## Routes

Add one route for RPC requests and one route for the SSE live transport.

```ts
// routes/fate.ts
import { defineVoidFateRoute } from 'void-fate/server';
import { fateStream } from '../src/fate/live.ts';
import { fateLive, fateServer } from '../src/fate/server.ts';

export const { GET, POST } = defineVoidFateRoute(fateServer, fateLive, {
  stream: fateStream,
});
```

```ts
// routes/fate-live.ts
import { defineVoidFateLiveRoute } from 'void-fate/server';
import { fateStream } from '../src/fate/live.ts';

export const { GET, POST } = defineVoidFateLiveRoute(fateStream);
```

The default paths are `/fate` for RPC and `/fate-live` for live updates.

## React

Use `VoidFateClient` in your app layout. The `react-fate` Vite plugin wires the
fate client APIs for the Void transport.

```tsx
import type { ReactNode } from 'react';
import { VoidFateClient } from 'void-fate/react';

export default function Layout({
  children,
  origin,
  userId,
}: {
  children: ReactNode;
  origin: string;
  userId?: string;
}) {
  return (
    <VoidFateClient origin={origin} userId={userId}>
      {children}
    </VoidFateClient>
  );
}
```

## Persistence

Pass `persistence` to save loaded data and queued mutations in IndexedDB for
the signed-in user:

```tsx
<VoidFateClient origin={origin} persistence userId={userId}>
  {children}
</VoidFateClient>
```

Durable mutations need a receipts table and an idempotency store on the server.
Re-export the table for your database from `db/schema.ts`, then run
`vp exec void db generate`:

```ts
// db/schema.ts
export { fateMutationReceipts } from 'void-fate/schema-d1'; // or schema-pg, schema-mysql
```

```ts
// src/fate/server.ts
import { createVoidMutationIdempotency, getVoidFatePersistenceKey } from 'void-fate/server';
import { db } from 'void/db';
import { fateMutationReceipts } from '../../db/schema.ts';

export const fateServer = createFateServer({
  idempotency: createVoidMutationIdempotency<AppContext>({
    db,
    scope: (ctx) => (ctx.sessionUser ? getVoidFatePersistenceKey(ctx.sessionUser.id) : ''),
    table: fateMutationReceipts,
  }),
  // ...
});
```

`scope` must match the client's persistence key. On D1, durable mutations must
be safe to run twice; use `persist: false` for the rest. See the
[Void integration](https://fate.technology/integrations/void#persistence) for
PostgreSQL and MySQL transactions, which mutations to skip, and receipt cleanup.

## Custom Paths

The defaults are intended to work without configuration. If your Void routes use
different paths, update the route filenames and pass the matching paths to the client.

```tsx
<VoidFateClient livePath="/custom-live" origin={origin} rpcPath="/custom-fate" userId={userId}>
  {children}
</VoidFateClient>
```

`void-fate` uses Server-Sent Events for live updates. It does not use
WebSockets.

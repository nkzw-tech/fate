# Cloudflare Integration

Deploy fate directly to your own Cloudflare account with [Void](/integrations/void). The Void template includes the app, D1 database, Drizzle migrations, Better Auth, and live updates through `void-fate` and `void/live`.

## New Project

```sh
vp create fate -- my-app --template void
cd my-app
vp run dev:setup
vp run dev
```

Choose `--framework vue` for Vue or `--framework effect` for [Effect UI](/integrations/effect). React is the default.

## Worker bindings during client generation

Let's say you store your posts in a D1 database called `DB`. You can import `env` at the top of your server module and read `env.DB` when your resolver runs.

```ts
import { env } from 'cloudflare:workers';

export function getDatabase() {
  return env.DB;
}
```

Why wrap this in a function? fate loads your server module in Node to generate the client. A line like `const db = env.DB` at the top of the file would try to open the database during generation.

If a Vite plugin provides `cloudflare:workers`, fate uses it. Otherwise you can still import `env`, `exports` and `waitUntil`, but reading a binding before the Worker runs throws. Your deployed Worker uses Cloudflare's module.

## Deploy

From the project root:

```sh
vp exec void deploy --platform cloudflare
```

Void signs you into Cloudflare when needed, lets you select your account, provisions resources, applies checked-in database migrations, and deploys the app. It saves resource IDs in the root `wrangler.jsonc`; commit that updated config for subsequent deployments. A Void platform account is not required.

The template includes the `VOID_LIVE` Durable Object binding and its class migration. Keep them in `wrangler.jsonc` so live subscriptions can receive updates across requests. RPC requests use `/fate`, and live updates use `/fate-live`.

After changing your database schema or auth configuration, run `vp run db:generate`, review and commit the generated migrations, then deploy. The migrations must include the Better Auth schema used in production.

See [Void's Cloudflare deployment guide](https://void.cloud/integrations/cloudflare) for custom domains, secrets, and CI configuration.

## Client-only Apps

You can also deploy an app built entirely with [Client State](/guide/client-state). Choose `--template client-only` when creating the app. The template includes Void Pages Routing and saves each user's data in their browser with IndexedDB.

Run `vp exec void deploy --platform cloudflare` from the generated app to deploy its static pages and assets. You can also run `vp run build` and serve `dist/client/` from another static host that supports clean URLs.

## Migrating from cf-fate

fate 1.6 replaces the standalone Cloudflare adapter and template with the Void integration. Use `--template void` for new projects and `transport: 'void'` in the fate Vite plugin.

For an existing app, move the Worker routes into Void's `routes/` directory and follow the [Void integration](/integrations/void) for the complete setup:

- Define the live stream with `defineLiveStream` from `void/live`.
- Use `createVoidFateLive`, `defineVoidFateRoute`, and `defineVoidFateLiveRoute` from `void-fate/server`.
- Let the generated client use `void/live/client` for live connections.
- Remove the `cf-fate` dependency and the custom Worker entry point.

Deploy the Void app as a new Worker with its `VOID_LIVE` binding and class migration. The old `FATE_LIVE` Durable Object class and its active connections are not migrated. Preserve existing database IDs and migration history when reusing your database, and reconnect clients to the new app after deployment.

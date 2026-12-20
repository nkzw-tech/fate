# Getting Started

Create a new fate app from a template, or install it in an existing React or Vue project. For an overview of the ideas behind fate, read [Why fate?](/guide/why-fate).

## Template

Create a new fate app with Vite+:

```bash
vp create fate
```

Explore the [fate stack](https://fate.technology/#stack) to see the tools included in your new project.

Choose a backend in the template selector: Void, tRPC with Drizzle or Prisma, GraphQL with Prisma, or a client for an existing GraphQL server. React is the default. Choose Vue in the selector or pass `--framework vue`.

If you want to build an app entirely with client state, choose **Client Only** or pass `--template client-only`. This template includes Void Pages Routing and a task list saved in IndexedDB. Try editing a task and reloading the page to see persistence in action. See [Client State](/guide/client-state).

### Deploying a starter

The HTTP, Drizzle, Prisma and GraphQL starters generate independent `BETTER_AUTH_SECRET` and `FATE_RECEIPT_KEY` values in `server/.env`. The Void starter generates `FATE_RECEIPT_KEY` in the root `.env`. Use separate production secrets. If you enable durable mutations, pass the receipt key explicitly in `receiptKeys` for [HMAC fingerprints](/guide/persistence#receipt-fingerprints).

For the Node starters, start the server with `NODE_ENV=production` and set `BETTER_AUTH_URL` and `CLIENT_DOMAIN` to the exact HTTPS origins of the API and frontend, without trailing slashes.

Before running `vp run build` from the app root, set `VITE_SERVER_URL` in `server/.env` to the public API origin, for example `https://api.example.com`. Vite embeds this value in the browser bundle. Rebuild the client if it changes.

The server build exports a Hono app from `server/dist/index.js`. Deploy its default export to a compatible host, or create `server/start.mjs` to run it with Node and the included adapter.

```js
import { serve } from '@hono/node-server';
import app from './dist/index.js';

serve({
  fetch: app.fetch,
  hostname: process.env.SERVER_HOST ?? '0.0.0.0',
  port: Number(process.env.PORT ?? 9000),
});
```

With the production environment loaded, run `node server/start.mjs` from the app root. The development entry point in `server/src/index.tsx` starts its own listener.

Configure [Better Auth rate limiting](https://better-auth.com/docs/concepts/rate-limit) for your deployment. Only trust a client IP header if a trusted proxy overwrites it and clients cannot reach the application directly. The default counters are per process. The Node starters limit request bodies to 1 MiB. Review that limit at the proxy too, especially if you add file uploads.

The full-stack starters allow email registration through Better Auth even without a sign-up form. To close registration, set `emailAndPassword.disableSignUp` to `true` on the server.

If you generated an app with an older template, upgrading fate leaves your server files unchanged. Check your deployed configuration. If you kept a shared example secret, replace it across all server instances, retire the old key and revoke existing sessions. Users will need to sign in again.

**Check for demo accounts before deploying an existing app.** Older Void projects included `20260508120500_seed_void_demo.sql`. Other starters may have run a development seed. Keep applied migrations intact. Disable sign-in for confirmed demo accounts, remove any admin roles and revoke their sessions. Review ownership of posts and comments before deleting users. Rotating a signing secret alone leaves account passwords unchanged.

New Void projects apply schema migrations without creating accounts. Use the local development seed for sample data. To provision a real admin, verify the intended user's identity and grant the admin role to that user ID through a trusted server-side operation.

Older starters also enabled [Better Auth cookie caching](https://better-auth.com/docs/concepts/session-management#cookie-cache). Remove `session.cookieCache` to check the session store on each request. This adds a database read but lets the next request see a revoked session. Close open streams separately when access changes.

For private data, review [row access](/integrations/server#row-level-read-access) and [live subscriptions](/guide/live-views#authorizing-subscriptions) together.

## Manual Installation

For a React client, install `react-fate`. It requires React 19.2+:

::: code-group

```bash [npm]
npm add react-fate
```

```bash [pnpm]
pnpm add react-fate
```

```bash [yarn]
yarn add react-fate
```

:::

For a Vue client, install `vue-fate`:

::: code-group

```bash [npm]
npm add vue-fate
```

```bash [pnpm]
pnpm add vue-fate
```

```bash [yarn]
yarn add vue-fate
```

:::

If your server is a separate package, install `@nkzw/fate` there as a runtime dependency too. Install `@nkzw/fate` on the client only for a barebones integration without a framework adapter:

::: code-group

```bash [npm]
npm add @nkzw/fate
```

```bash [pnpm]
pnpm add @nkzw/fate
```

```bash [yarn]
yarn add @nkzw/fate
```

:::

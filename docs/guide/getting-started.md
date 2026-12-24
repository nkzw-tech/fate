# Getting Started

Create a new fate app from a template, or install it in an existing React, Vue or Effect UI project. For an overview of the ideas behind fate, read [Why fate?](/guide/why-fate).

## Template

Create a new fate app with Vite+:

```bash
vp create fate
```

Every template includes [Apollo](https://design.nakazawa.tech). React apps import components from `@nkzw/design`. Vue and Effect UI use `@nkzw/design/apollo.css` with native controls. Apps follow the system appearance and use Apollo’s default squircles. Set `data-nkzw-accent` or `data-nkzw-shape` on the element with `data-nkzw="auto"` to customize the whole app.

Explore the [fate stack](https://fate.technology/#stack) to see the tools included in your new project.

Choose a template and a UI framework separately. React is the default. You can also pick Vue or [Effect UI](/integrations/effect) with any template.

For example, let's build a feed with Effect on the server and in the browser.

```sh
vp create fate -- my-feed --template effect --framework effect
cd my-feed
```

Start Postgres as described in the generated README, then run `vp run dev:setup` and `vp run dev`. Open the feed in two tabs and click Like. Both tabs show the new count.

Keep `--template effect` and change the framework to `react` or `vue` to use the same Effect HTTP server with a different UI. Keep `--framework effect` and choose `void`, `http`, `drizzle`, `prisma`, `graphql` or `graphql-client` to change the backend.

If you want to build an app entirely with client state, choose **Client Only** or pass `--template client-only`. All three UIs save the task list in IndexedDB. Try editing a task and reloading the page to see persistence in action. See [Client State](/guide/client-state).

Ready to put your app online? See [Deploying a starter](#deploying-a-starter).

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

## Deploying a starter

### Before you deploy

The HTTP, Effect, Drizzle, Prisma and GraphQL starters generate `BETTER_AUTH_SECRET` and `FATE_RECEIPT_KEY` for local development in `server/.env`. The Void starter generates `FATE_RECEIPT_KEY` in `.env`. Create separate secrets for production. If you're saving mutations offline, pass the receipt key to [`receiptKeys`](/guide/persistence#receipt-fingerprints) on the server.

### Running a Node server

Let's say your app lives at `https://example.com` and the API at `https://api.example.com`. Use these settings for the Node starters, without a trailing slash on either URL.

```dotenv
BETTER_AUTH_URL=https://api.example.com
CLIENT_DOMAIN=https://example.com
VITE_SERVER_URL=https://api.example.com
```

Set `VITE_SERVER_URL` in `server/.env` before running `vp run build` from the app root. Vite includes this URL in the JavaScript it sends to the browser. If you move the API, rebuild the client.

Start the server with `NODE_ENV=production`, `BETTER_AUTH_URL` and `CLIENT_DOMAIN` set. The default export of `server/dist/index.js` is a Hono app. You can deploy it directly to a host that runs Hono apps. To run it with Node, create `server/start.mjs` using the included adapter.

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

The Node starters accept requests up to 1 MiB. If you add file uploads, check the limit on your proxy, too. Configure [Better Auth rate limiting](https://better-auth.com/docs/concepts/rate-limit) for your deployment. Each process keeps its own counters by default. Only trust a client IP header if your proxy replaces it and clients can't reach the server directly.

### Who can sign in?

Try creating a new account before you launch. The full-stack starters allow email registration even if you haven't added a sign-up form. For an invitation-only app, set `emailAndPassword.disableSignUp` to `true` on the server.

### Updating an existing app

Upgrading fate doesn't change the server files you generated. If you used a shared example secret, replace it on every server, retire the old secret and revoke existing sessions. Users will need to sign in again.

**Check for demo accounts before deploying an existing app.** Older Void projects included `20260508120500_seed_void_demo.sql`. Other starters may have run a development seed. Keep applied migrations intact. Disable sign-in for confirmed demo accounts, remove any admin roles and revoke their sessions. Review ownership of posts and comments before deleting users. Rotating a signing secret alone leaves account passwords unchanged.

New Void projects create the tables without adding any accounts. Use the local seed to try the app with sample data. To make someone an admin, verify their identity and grant the role to their user ID on the server.

Older starters also enabled [Better Auth cookie caching](https://better-auth.com/docs/concepts/session-management#cookie-cache). Remove `session.cookieCache` to check the session store on each request. This adds a database read but lets the next request see a revoked session. Close open streams separately when access changes.

For private data, review [row access](/integrations/server#row-level-read-access) and [live subscriptions](/guide/live-views#authorizing-subscriptions) together.

# _fate_

**_fate_** is a modern data client for the web inspired by [Relay](https://relay.dev/) and [GraphQL](https://graphql.org/). It combines view composition, normalized caching, data masking, Async React features, and type-safe data fetching.

Check out [fate.technology](https://fate.technology) for documentation, examples, and guides.

## Quick Start Template

Create a new fate app with Vite+:

```bash
vp create fate -- --template graphql
```

## Getting Started with _fate_

Read the [Getting Started Guide](https://fate.technology/guide/core-concepts) to learn how to use _fate_ in your React applications.

## GraphQL Types

After changing your GraphQL schema, regenerate the schema file and client types:

```bash
vp run --filter '@app/server' generate-graphql
vp run fate:generate
```

`client/src/fate/graphql.ts` maps query and mutation names. Client views use `GraphQLEntities` from `client/.fate/client.generated.ts`, generated from your Pothos schema. Server data views handle live updates and authorization.

## Technologies

This default template combines the Nakazawa Tech's [Web App Template](https://github.com/nkzw-tech/web-app-template) and [Server Template](https://github.com/nkzw-tech/server-template) into a monorepo, with unified tooling and _fate_ as the data client. It currently uses GraphQL with Pothos, Relay-style connections, and Prisma.

_This template lives on the edge._ It's a turbocharged starting point on top of an already optimized stack. It uses TypeScript Go, Vite+, and ships with sensible defaults to unlock an incredibly fast development experience. It follows the principles laid out in [Building Scalable Applications](https://www.youtube.com/watch?v=rxPTEko8J7c&t=36s).

Next to [_fate_](https://fate.technology), it comes with the following technologies:

### Client Technologies

- [Vite 8](https://vitejs.dev/)
- [React](https://reactjs.org/) with [React Compiler](https://react.dev/learn/react-compiler) enabled
- [Tailwind](https://tailwindcss.com/)
- [fbtee](https://github.com/nkzw-tech/fbtee) for i18n
- [Better Auth](https://www.better-auth.com/) for authentication
- [Void Pages Router](https://void.cloud/docs)
- [TypeScript](https://www.typescriptlang.org)
- [pnpm](https://pnpm.io/)

### Server Technologies

- [Prisma](https://www.prisma.io/) as the ORM, with the new ESM multi-file generated client.
- [GraphQL Yoga](https://the-guild.dev/graphql/yoga-server) and [Pothos](https://pothos-graphql.dev/) for the GraphQL API.
- [graphql-sse](https://github.com/enisdenjo/graphql-sse) for live updates.
- [Hono](https://hono.dev/)
- [Better Auth](https://better-auth.com/) for Authentication.

### Folder Structure

- `client/` - The React client application using _fate_.
- `server/` - The fate server using GraphQL with Pothos and Prisma.

## Initial Setup

You'll need Node.js 24+ and [Vite+](https://viteplus.dev/guide/).

Install dependencies:

```bash
vp install
```

The generator creates `server/.env` with independent development secrets for `BETTER_AUTH_SECRET` and `FATE_RECEIPT_KEY`. After cloning, copy `server/.env.example` to `server/.env` if it is missing and run `openssl rand -base64 32` separately for each secret. Keep this file out of git.

The default local values expect:

- Postgres at `postgresql://fate:echo@localhost:5432/fate`.
- The server at `http://localhost:9000`.
- The client at `http://localhost:5173`.

Start Postgres with Docker:

```bash
docker-compose up -d
```

Alternatively, create the database manually:

```SQL
CREATE ROLE fate WITH LOGIN PASSWORD 'echo';
CREATE DATABASE fate;
ALTER DATABASE fate OWNER TO fate;
```

Generate the Prisma client and local files before running the seed script.

```bash
vp run dev:setup
```

For local development, push the Prisma schema and seed the database:

```bash
vp run prisma db push
vp run prisma db seed
```

If you prefer migration files, use Prisma's migration workflow instead:

```bash
vp run prisma migrate dev --name init
vp run prisma db seed
```

Start the app:

```bash
vp run dev
```

The client runs at `http://localhost:5173` and the server runs at `http://localhost:9000`. GraphQL requests go to `/graphql` and live updates use `/graphql/stream`.

## Before deployment

- Use a fresh database and a separate `BETTER_AUTH_SECRET`. Run schema migrations only. Development seeds create accounts with public passwords. Grant the first admin role to a verified user ID from a trusted server-side script.
- Before running `vp run build`, set `VITE_SERVER_URL` in `server/.env` to the public API origin. Vite embeds it in the browser bundle. Rebuild the client if the origin changes.
- Set `NODE_ENV=production`. Set `BETTER_AUTH_URL` to the public API origin and `CLIENT_DOMAIN` to the frontend origin. Both must be exact HTTPS origins without a path or trailing slash.
- Put the production server behind a trusted proxy that overwrites the client IP header and prevents direct access. Match [Better Auth's rate limiter](https://better-auth.com/docs/concepts/rate-limit) to the proxy with `advanced.ipAddress`. Use shared rate-limit storage for multiple instances.
- Better Auth accepts public email registration even without a sign-up form. To close it, set `emailAndPassword.disableSignUp` to `true` in `server/src/lib/auth.tsx`.
- If you enable durable mutations, set a separate production `FATE_RECEIPT_KEY` shared by all server instances. Pass `receiptKeys: [{ id: 'v1', key: process.env.FATE_RECEIPT_KEY! }]` to `createMutationIdempotency` for [HMAC fingerprints](https://fate.technology/guide/persistence#receipt-fingerprints). Keep passwords and tokens out of the offline queue.

Postgres and the development API listen on loopback. For LAN testing, set `SERVER_HOST` to a specific interface and update the client URL and allowed origin. The listener in `server/src/index.tsx` reads `SERVER_HOST`.

The production build exports a Hono app from `server/dist/index.js`. Serve its default export with your host's adapter or [start a Node listener](https://fate.technology/guide/getting-started#deploying-a-starter) using the included `@hono/node-server` package.

## Development

Common commands from the project root:

- `vp run dev` starts the client and server together.
- `vp run dev:client` starts only the client.
- `vp run dev:server` starts only the server.
- `vp run dev:setup` generates the Prisma client, Pothos schema import map, fbtee setup, and fate client support.
- `vp run fate:generate` regenerates client types after changing the GraphQL schema or client mapping.
- `vp run prisma` runs Prisma CLI commands in the server package.
- `vp check --fix` formats, lints, and type-checks the workspace.
- `vp test` runs the test suite.
- `vp run build` builds the client and server.

## Translations

The React app uses fbtee 6 with its native Oxc Vite plugin and CLI. Setup and builds generate the runtime translation files automatically.

- Wrap UI text in `<fbt desc="Translator context">Text</fbt>`; use `fbs('Text', 'Translator context')` from `fbtee` for string attributes such as placeholders.
- Run `vp run fbtee:collect` in `client/` to extract strings, then `vp run fbtee:prepare` to update the editable German and Japanese files in `translations/`.
- Translate entries marked `"status": "new"`, remove that status when finished, and run `vp run fbtee:translate` (or `vp run fbtee:all`). Commit `translations/`; runtime files in `src/translations/` are generated and ignored.
- Add locales to `src/lib/AvailableLanguages.tsx` and the `fbtee:prepare` script. The language selector remembers the choice. Server rendering starts in English and restores the browser preference after hydration.

Run `vp run start` in `client/` to serve the built frontend. Set `PORT` to change its default port of 3000, and run the backend separately.

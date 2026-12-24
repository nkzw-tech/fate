# _fate_ Void Template

Create a new fate app with Vite+:

```bash
vp create fate -- --template void
```

This template uses the Void pages router with Drizzle, `void-fate`, `react-fate`, Better Auth, [Apollo](https://design.nakazawa.tech), and React Compiler.

## Folder Structure

- `pages/` - Void page routes.
- `routes/` - API routes, including fate RPC and live SSE routes.
- `src/` - Shared application, fate, UI, and auth code.
- `db/` - Drizzle schema, migrations, queries, and seed data.

## Initial Setup

You'll need Node.js 24.22+ on the 24.x line or Node.js 26.12+, and [Vite+](https://viteplus.dev/guide/).

Install dependencies:

```bash
vp install
```

The generator creates a private `.env` with a development `FATE_RECEIPT_KEY` for durable mutation receipts. After cloning, generate a new local key with `openssl rand -base64 32` if you use durable mutations.

Set up Void local files, seed the local database, and prepare fate client support:

```bash
vp run dev:setup
```

Start the app:

```bash
vp run dev
```

The app runs at `http://localhost:6001`. fate RPC requests go to `/fate`; live updates use the SSE route at `/fate-live`.

## Development

Common commands from the project root:

- `vp run dev` starts the Void app.
- `vp run dev:setup` prepares Void, seeds the local database, and prepares fate client support.
- `vp run prepare:void` regenerates Void local files.
- `vp run fate:generate` refreshes fate client support after changing `src/fate/server.ts` or views.
- `vp run db:generate` generates Drizzle migration files from `db/schema.ts`.
- `vp run db:migrate` applies database migrations.
- `vp run db:seed` seeds the local database.
- `vp check --fix` formats, lints, and type-checks the workspace.
- `vp test` runs the test suite.
- `vp run build` builds the app.

## Cloudflare Deployment

Migrations install the schema without demo accounts. Keep `db:seed` local. To create the first admin, verify the account owner and grant the admin role to that user ID from a trusted server-side script.

Better Auth accepts public email registration by default, even without a sign-up form. To keep registration private, set `emailAndPassword.disableSignUp` to `true` in `auth.ts`.

If you enable durable mutations, set a separate production key with `vp exec void secret put FATE_RECEIPT_KEY`. Make the key required in `env.ts`, import `env` from `void/env` and pass `receiptKeys: [{ id: 'v1', key: env.FATE_RECEIPT_KEY }]` to `createVoidMutationIdempotency` for [HMAC fingerprints](https://fate.technology/guide/persistence#receipt-fingerprints). Keep passwords and tokens out of the offline queue.

Deploy directly to your own Cloudflare account:

```sh
vp exec void deploy --platform cloudflare
```

Void signs you into Cloudflare when needed, provisions resources, applies the checked-in database migrations, and deploys the app. Commit the resource IDs saved in `void.lock.json` for subsequent deployments. Keep the template's `VOID_LIVE` Durable Object binding and class migration in `void.config.ts` for live updates.

After changing the database schema or auth configuration, run `vp run db:generate`, review and commit the migration, then deploy. The template's migrations include the production Better Auth schema.

## Translations

The React app uses fbtee 6 with its native Oxc Vite plugin and CLI. Setup and builds generate the runtime translation files automatically.

- Wrap UI text in `<fbt desc="Translator context">Text</fbt>`; use `fbs('Text', 'Translator context')` from `fbtee` for string attributes such as placeholders.
- Run `vp run fbtee:collect` in the app root to extract strings, then `vp run fbtee:prepare` to update the editable German and Japanese files in `translations/`.
- Translate entries marked `"status": "new"`, remove that status when finished, and run `vp run fbtee:translate` (or `vp run fbtee:all`). Commit `translations/`; runtime files in `src/translations/` are generated and ignored.
- Add locales to `src/lib/AvailableLanguages.tsx` and the `fbtee:prepare` script. The language selector remembers the choice. Server rendering starts in English and restores the browser preference after hydration.

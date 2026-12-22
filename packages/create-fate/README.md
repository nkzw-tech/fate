# create-fate

Create a new fate app:

```sh
vp create fate
```

Dependencies are installed during creation. Templates that use a server also generate the fate client.

Pick a template and UI independently. Every template supports `--framework react` (the default), `--framework vue` and `--framework effect`.

```sh
vp create fate -- my-feed --template effect --framework effect
```

This creates a feed with Effect HTTP and Effect UI. Change the framework to `react` or `vue` to keep the same server. Choose any other template to keep Effect UI and change the backend.

- `client-only` saves local state in IndexedDB.
- `void` uses Drizzle with live updates and Cloudflare deployment. React and Vue use Void Pages. Effect UI uses a single-page app.
- `effect` serves native fate requests with Effect HTTP and Drizzle.
- `drizzle` uses tRPC with Drizzle.
- `graphql` uses GraphQL with Prisma.
- `graphql-client` connects to an existing GraphQL server.
- `http` uses native HTTP with Drizzle.
- `prisma` uses tRPC with Prisma.

The template sources live in `packages/create-fate/templates/fate`.

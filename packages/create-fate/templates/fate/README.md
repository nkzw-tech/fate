# fate Templates

This directory is the canonical source for fate project scaffolds.

- `_shared/effect-server/` supplies the Effect HTTP handler for the `http/` starter.
- `_shared/effect-app/` supplies the Effect UI shell. It renders `effect-tasks.ts` for `client-only` and `effect-feed.ts` for the server templates.
- `client-only/` contains the IndexedDB task list.
- `void/` contains the Void pages router + Drizzle template, with live updates and native Cloudflare deployment.
- `drizzle/` contains the tRPC + Drizzle template.
- `graphql/` contains the GraphQL + Prisma template.
- `graphql-client/` contains the existing GraphQL server template.
- `http/` contains the native HTTP + Drizzle template.
- `prisma/` contains the tRPC + Prisma template.

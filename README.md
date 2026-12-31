<!-- auto-generated from docs/guide/*.md and docs/integrations/*.md. Do not edit directly. -->

<p align="center">
  <img alt="fate" src="/public/fate-logo.svg#gh-light-mode-only" width="50%">
  <img alt="fate" src="/public/fate-logo-dark.svg#gh-dark-mode-only" width="50%">
</p>

**_fate_** is a modern data client for the web inspired by [Relay](https://relay.dev/) and [GraphQL](https://graphql.org/). It combines view composition, normalized caching, data masking, Async React features, and type-safe data fetching.

### Features

- **View Composition:** Components declare their data requirements using co-located "views". Views are composed into a single request per screen, minimizing network requests and eliminating waterfalls.
- **Normalized Cache:** fate maintains a normalized cache for all fetched data. This enables efficient data updates through actions and mutations and avoids stale or duplicated data.
- **Data Masking & Strict Selection:** fate enforces strict data selection for each view, and masks (hides) data that components did not request. This prevents accidental coupling between components and reduces overfetching.
- **Async React:** fate uses modern Async React features like Actions, Suspense, and `use` to support concurrent rendering and enable a seamless user experience.
- **Lists & Pagination:** fate provides built-in support for connection-style lists with cursor-based pagination, making it easy to implement infinite scrolling and "load-more" functionality.
- **Optimistic Updates:** fate supports declarative optimistic updates for mutations, allowing the UI to update immediately while the server request is in-flight. If the request fails, the cache and its associated views are rolled back to their previous state.
- **Live Views:** fate can keep individual view refs up to date through a single native Server-Sent Events stream, merging updates into the normalized cache.
- **AI-Ready:** fate's minimal, predictable API and explicit data selection enable local reasoning, enabling humans and AI tools to generate stable, type-safe data-fetching code.

### A modern data client for the web

**_fate_** is designed to make data fetching and state management in React applications more composable, declarative, and predictable. The framework has a minimal API, no DSL, and no magic—_it's just JavaScript_.

GraphQL and Relay introduced several novel ideas: fragments co‑located with components, [a normalized cache](https://relay.dev/docs/principles-and-architecture/thinking-in-graphql/#caching-a-graph) keyed by global identifiers, and a compiler that hoists fragments into a single network request. These innovations made it possible to build large applications where data requirements are modular and self‑contained.

[Nakazawa Tech](https://nakazawa.tech) builds apps and [games](https://athenacrisis.com) primarily with GraphQL and Relay. We advocate for these technologies in [talks](https://www.youtube.com/watch?v=rxPTEko8J7c&t=36s) and provide templates ([server](https://github.com/nkzw-tech/server-template), [client](https://github.com/nkzw-tech/web-app-template/tree/with-relay)) to help developers get started quickly.

However, GraphQL comes with its own type system and query language. If you are already using tRPC or another type‑safe RPC framework, it's a significant investment to adopt and implement GraphQL on the backend. This investment often prevents teams from adopting Relay on the frontend.

Many React data frameworks lack Relay's ergonomics, especially fragment composition, co-located data requirements, predictable caching, and deep integration with modern React features. Optimistic updates usually require manually managing keys and imperative data updates, which is error-prone and tedious.

_fate_ takes the great ideas from Relay and applies them to plain TypeScript data fetching. You get type safety between the client and server, a native protocol with optional adapters such as tRPC, and GraphQL-like ergonomics for data fetching. Using _fate_ usually looks like this:

```tsx
export const PostView = view<Post>()({
  author: UserView,
  content: true,
  id: true,
  title: true,
});

export const PostCard = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  const post = useView(PostView, postRef);

  return (
    <Card>
      <h2>{post.title}</h2>
      <p>{post.content}</p>
      <UserCard user={post.author} />
    </Card>
  );
};
```

_[Learn more](/docs/guide/getting-started.md) about fate's core concepts or create an app from one of the templates._

## Getting Started

Create a new fate app from a template, or install it in an existing React, Vue or Effect UI project. For an overview of the ideas behind fate, read [Why fate?](/docs/guide/why-fate.md).

### Template

Create a new fate app with Vite+:

```bash
vp create fate
```

Every template includes [Apollo](https://design.nakazawa.tech). React apps import components from `@nkzw/design`. Vue and Effect UI use `@nkzw/design/apollo.css` with native controls. Apps follow the system appearance and use Apollo’s default squircles. Set `data-nkzw-accent` or `data-nkzw-shape` on the element with `data-nkzw="auto"` to customize the whole app.

Explore the [fate stack](https://fate.technology/#stack) to see the tools included in your new project.

Choose a template and a UI framework separately. React is the default. You can also pick Vue or [Effect UI](/docs/integrations/effect.md) with any template.

For example, let's build a feed with Effect on the server and in the browser.

```sh
vp create fate -- my-feed --template effect --framework effect
cd my-feed
```

Start Postgres as described in the generated README, then run `vp run dev:setup` and `vp run dev`. Open the feed in two tabs and click Like. Both tabs show the new count.

Keep `--template effect` and change the framework to `react` or `vue` to use the same Effect HTTP server with a different UI. Keep `--framework effect` and choose `void`, `http`, `drizzle`, `prisma`, `graphql` or `graphql-client` to change the backend.

If you want to build an app entirely with client state, choose **Client Only** or pass `--template client-only`. All three UIs save the task list in IndexedDB. Try editing a task and reloading the page to see persistence in action. See [Client State](/docs/guide/client-state.md).

Ready to put your app online? See [Deploying a starter](#deploying-a-starter).

### Manual Installation

For a React client, install `react-fate`. It requires React 19.2+:

```bash [npm]
npm add react-fate
```

```bash [pnpm]
pnpm add react-fate
```

```bash [yarn]
yarn add react-fate
```

For a Vue client, install `vue-fate`:

```bash [npm]
npm add vue-fate
```

```bash [pnpm]
pnpm add vue-fate
```

```bash [yarn]
yarn add vue-fate
```

If your server is a separate package, install `@nkzw/fate` there as a runtime dependency too. Install `@nkzw/fate` on the client only for a barebones integration without a framework adapter:

```bash [npm]
npm add @nkzw/fate
```

```bash [pnpm]
pnpm add @nkzw/fate
```

```bash [yarn]
yarn add @nkzw/fate
```

### Deploying a starter

#### Before you deploy

The HTTP, Effect, Drizzle, Prisma and GraphQL starters generate `BETTER_AUTH_SECRET` and `FATE_RECEIPT_KEY` for local development in `server/.env`. The Void starter generates `FATE_RECEIPT_KEY` in `.env`. Create separate secrets for production. If you're saving mutations offline, pass the receipt key to [`receiptKeys`](/docs/guide/persistence.md#receipt-fingerprints) on the server.

#### Running a Node server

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

#### Who can sign in?

Try creating a new account before you launch. The full-stack starters allow email registration even if you haven't added a sign-up form. For an invitation-only app, set `emailAndPassword.disableSignUp` to `true` on the server.

#### Updating an existing app

Upgrading fate doesn't change the server files you generated. If you used a shared example secret, replace it on every server, retire the old secret and revoke existing sessions. Users will need to sign in again.

**Check for demo accounts before deploying an existing app.** Older Void projects included `20260508120500_seed_void_demo.sql`. Other starters may have run a development seed. Keep applied migrations intact. Disable sign-in for confirmed demo accounts, remove any admin roles and revoke their sessions. Review ownership of posts and comments before deleting users. Rotating a signing secret alone leaves account passwords unchanged.

New Void projects create the tables without adding any accounts. Use the local seed to try the app with sample data. To make someone an admin, verify their identity and grant the role to their user ID on the server.

Older starters also enabled [Better Auth cookie caching](https://better-auth.com/docs/concepts/session-management#cookie-cache). Remove `session.cookieCache` to check the session store on each request. This adds a database read but lets the next request see a revoked session. Close open streams separately when access changes.

For private data, review [row access](/docs/integrations/server.md#row-level-read-access) and [live subscriptions](/docs/guide/live-views.md#authorizing-subscriptions) together.

## Core Concepts

**_fate_** has a minimal API surface and is aimed at reducing data fetching complexity.

### Thinking in Views

In fate, each component declares the data it needs using views. Views are composed upward through the component tree until they reach a root, where the actual request is made. fate fetches all required data in a single request. React Suspense manages loading states, and any data-fetching errors naturally bubble up to React error boundaries. This eliminates the need for imperative loading logic or manual error handling.

Traditionally, React apps are built with components and hooks. fate introduces a third primitive: views – a declarative way for components to express their data requirements. An app built with fate looks more like this:

<p align="center">
  <img alt="Tree" src="/public/fate-tree.svg#gh-light-mode-only" width="90%">
  <img alt="Tree" src="/public/fate-tree-dark.svg#gh-dark-mode-only" width="90%">
</p>

With fate, you no longer worry about _when_ to fetch data, how to coordinate loading states, or how to handle errors imperatively. You avoid overfetching, stop passing unnecessary data down the tree, and eliminate boilerplate types created solely for passing server data to child components.

> [!NOTE]
> Views in _fate_ are what fragments are in GraphQL.

## Views

### Defining Views

Let's start by defining a simple view for a blog's `Post` component. fate requires you to explicitly "select" each field that you plan to use in your components. Here is how you can define a view for a `Post` entity that has `title` and `content` fields:

```tsx
import type { Post } from '@your-org/server/views';
import { view } from 'react-fate';

export const PostView = view<Post>()({
  content: true,
  id: true,
  title: true,
});
```

Fields are selected by setting them to `true` in the view definition. This tells **_fate_** that these fields should be fetched from the server and made available to components that use this view.

### Resolving a View with `useView`

Now we can use the view that we defined in a `PostCard` React component to resolve the data against a reference of an individual `Post`:

```tsx
import { useView, ViewRef } from 'react-fate';

export const PostCard = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  const post = useView(PostView, postRef);

  return (
    <Card>
      <h2>{post.title}</h2>
      <p>{post.content}</p>
    </Card>
  );
};
```

A `ViewRef` refers to a specific object, for example a `Post` with ID `7`. fate creates these references for you so you can pass them to child components.

Components using `useView` listen to changes for all selected fields. When data changes, fate re-renders all of the fields that depend on that data. For example, if the `title` of the `Post` changes, the `PostCard` component re-renders with new data. However, if a different field such as `likes` that isn't selected in `PostView` changes, the `PostCard` component will not re-render.

### Fetching Data with `useRequest`

Now that we defined our view and component, we fetch the data from the server using the `useRequest` hook from fate. This hook allows us to declare what data we need for a specific screen or component tree. At the root of our app, we can request a list of posts like this:

```tsx
import { useRequest } from 'react-fate';
import { PostCard, PostView } from './PostCard.tsx';

export function App() {
  const { posts } = useRequest({ posts: { list: PostView } });

  return posts.map((post) => <PostCard key={post.id} post={post} />);
}
```

_Learn more about `useRequest` in the [Requests Guide](/docs/guide/requests.md)._

### Composing Views

In the above example we are defining a single view for a `Post`. One of fate's core strengths is view composition. Let's say we want to show the author's name along with the post. A simple way to do this is by adding an `author` field to the `PostView` with a concrete selection:

```tsx
import { Suspense } from 'react';
import { useView, ViewRef } from 'react-fate';

export const PostView = view<Post>()({
  author: {
    id: true,
    name: true,
  },
  content: true,
  id: true,
  title: true,
});

const PostCard = ({ postRef }: { postRef: ViewRef<'Post'> }) => {
  const post = useView(PostView, postRef);
  return (
    <Card>
      <h2>{post.title}</h2>
      <p>by {post.author.name}</p>
      <p>{post.content}</p>
    </Card>
  );
};
```

This code fetches the author associated with the Post and makes it available to the `PostCard` component. However, this approach has some downsides:

1. The `author` selection is tightly coupled to the `PostView`. If we want to use the author's data in another component, we would need to duplicate the field selection.
1. If the `author` has more fields that we want to use in other components, we would need to add them to the `PostView`, leading to overfetching.
1. We cannot reuse the `author` field selection in other views or components.

In fate, views are composable and reusable. Instead of inlining the selection, we can define a `UserView` and compose it into the `PostView` like this:

```tsx
import type { Post, User } from '@your-org/server/views';
import { view } from 'react-fate';

export const UserView = view<User>()({
  id: true,
  name: true,
  profilePicture: true,
});

export const PostView = view<Post>()({
  author: UserView,
  content: true,
  id: true,
  title: true,
});
```

Now we can create a separate `UserCard` component that uses our `UserView`:

```tsx
import { useView, ViewRef } from 'react-fate';

export const UserCard = ({ user: userRef }: { user: ViewRef<'User'> }) => {
  const user = useView(UserView, userRef);

  return (
    <div>
      <img src={user.profilePicture} alt={user.name} />
      <p>{user.name}</p>
    </div>
  );
};
```

And update `PostCard` to use our `UserCard` component:

```tsx
import { UserCard } from './UserCard.tsx';

export const PostCard = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  const post = useView(PostView, postRef);

  return (
    <Card>
      <h2>{post.title}</h2>
      <UserCard user={post.author} />
      <p>{post.content}</p>
    </Card>
  );
};
```

### View Spreads

When building complex UIs, you will often build multiple components that share the same data requirements. In fate, you can use view spreads to compose such views together. This is similar to GraphQL fragment spreads, but works with plain JavaScript objects.

Let's assume we want to fetch and display additional information about the author in the `PostCard`, such as their bio. Instead of directly assigning our `UserView` to the `author` field, we can instead spread it and add the `bio` field:

```tsx
export const PostView = view<Post>()({
  author: {
    ...UserView,
    bio: true,
  },
  content: true,
  id: true,
  title: true,
});
```

Now the `PostCard` component can access the `bio` field of the author:

```tsx
export const PostCard = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  const post = useView(PostView, postRef);

  return (
    <Card>
      <h2>{post.title}</h2>
      <UserCard author={post.author} />
      {/* Accessing the bio field */}
      <p>{post.author.bio}</p>
      <p>{post.content}</p>
    </Card>
  );
};
```

We can also spread multiple views together. For example, if we have another view called `UserStatsView` that selects some statistics about the user, we can include it in the `PostView` like this:

```tsx
export const UserStatsView = view<User>()({
  followerCount: true,
  postCount: true,
});

export const PostView = view<Post>()({
  author: {
    ...UserView,
    ...UserStatsView,
    bio: true,
  },
  content: true,
  id: true,
  title: true,
});
```

Views are opaque objects. Even if you select the same field multiple times through different views, the composed object won't have conflicting fields or result in TypeScript errors. fate automatically deduplicates fields during runtime and ensures that each field is only fetched once.

### Resolving Multiple Refs with `useViews`

Use `useViews` when a component needs selected data from an array of refs, for example to filter or sort a list before rendering it:

```tsx
import { useViews, type ViewRef } from 'react-fate';

function PostTitles({ posts: postRefs }: { posts: ReadonlyArray<ViewRef<'Post'>> }) {
  const posts = useViews(PostView, postRefs);
  const sorted = [...posts].sort((a, b) => a.title.localeCompare(b.title));

  return sorted.map((post) => <h2 key={post.id}>{post.title}</h2>);
}
```

Call `useViews` once with the whole array instead of calling `useView` inside a loop. Results follow the input order and update when selected fields change. Like `useView`, the hook suspends while data is loading and sends read errors to the nearest error boundary.

The array can change between renders. Deferred refs are supported, and `null` or `undefined` entries keep their values in the result.

Vue provides the same API as a reactive resource. See [Resolving Arrays of Refs in Vue](/docs/guide/vue.md#resolving-arrays-of-refs).

### `useView` and Suspense

We learned that `useRequest` is responsible for fetching data from the server and `useView` is used for reading data from the cache. In some situations data may not be available in the cache and `useView` might need to suspend the component to fetch only the missing data. Once that data is fetched and written to the cache, the component resumes rendering.

Let's say `PostCard` needs a post's `title` while a request for the same post's `title` and `content` is already in flight. fate can share a request by ID when it selects all the missing scalar fields with the same arguments. `PostCard` waits for that request, then fetches any fields it still needs.

_Tip: You can test this behavior in development mode with Fast Refresh (HMR) enabled in your bundler. When you edit the selection of a view, components using that view will suspend, fetch the missing data, and then resume rendering._

### Handling Field Errors

Let's say we can load a post but the service that looks up its author's name is down. We can still display the post and show “Author unavailable” below the title by wrapping `author` in `errorBoundary`.

```tsx
import type { Post } from '@your-org/server/views';
import { errorBoundary, useView, view, type ViewRef } from 'react-fate';

const PostView = view<Post>()({
  author: errorBoundary({ name: true }),
  title: true,
});

function PostCard({ post }: { post: ViewRef<'Post'> }) {
  const { author, title } = useView(PostView, post);
  return (
    <article>
      <h2>{title}</h2>
      {author.ok ? author.value?.name : 'Author unavailable'}
    </article>
  );
}
```

Now `author` is a `FieldResult<T>`. If the profile loaded, `author.ok` is `true` and we can read `author.value`. The server can even return `null` successfully. If the lookup failed, `author.ok` is `false` and `author.errors` tells us what went wrong. Each error has a `message`, a `path` to the field (including any list indexes) and an optional `code`.

If you'd rather leave out the name in either case, select `name: errorBoundary(true, { fallback: null })` on the author. You can still report the error with the client's `onFieldError(error)` callback. Reading the same error from the cache won't report it again.

#### Choosing a boundary

Where would you like to show the fallback? Wrap the smallest part of the view that can fail on its own. The closest boundary handles the error.

- To reuse the author's view from above, select `author: errorBoundary(UserView)`.
- To show “Post unavailable” for one item in a feed, use `items: { node: errorBoundary(PostView) }`. Wrap the connection if you want to replace the whole list.
- To load the author later, use `author: defer(errorBoundary(UserView))`. In React and Vue you get the result when you read the deferred view. For a deferred list, check the first value returned by `useListView`.
- If you save a post and the author lookup fails, the post is still saved. Put the boundary in the mutation's result view or the action's `.with()` selection. If the write itself fails, handle it like any other mutation error. Client-side mutations don't support field boundaries.

Another component can request the same author without a boundary. fate shares the request, but that component still gets the error. A successful update to the field clears the error for both components.

Server-rendered pages keep the same result during hydration. When you save data to disk, fate leaves out failed fields so it can fetch them again.

#### Server support

For GraphQL, fate uses `errors[].path` to find the failed field in `data`. If the server returns the post with `author: null`, we can show our fallback. If GraphQL returns `null` for the entire post, the boundary on `author` can't bring the post back. Network errors, errors without a matching path and exceptions in your component still go to the usual error handler.

For native HTTP, enable `fieldErrors: true` on `createFateServer` to handle exceptions from selected source resolvers and computed fields. The server replaces the failed field with `null` and sends a generic message. Access checks and `FateRequestError` still fail the operation.

To give the UI a specific recovery action, throw a `FateFieldError` from a source resolver or memo. Its code and message are public. A boundary can check `errors[0].code` to decide whether to show a connection prompt.

```ts
import { FateFieldError } from '@nkzw/fate/server';

throw new FateFieldError('NEEDS_CONNECTION', 'Connect your account to see this feed.');
```

If you wrote the resolver for the entire post, you can return the post and the error together. Only include messages you're happy to show to the user.

```ts
import { partial } from '@nkzw/fate/server';

return partial({ id, title, author: null }, [
  { code: 'UNAVAILABLE', message: 'Author unavailable', path: ['author'] },
]);
```

Here, `['author']` starts at the post we returned. In a mutation, only return `partial` after the write succeeds.

For GraphQL live views, expose a nullable `fieldErrors: JSON` field on the live event types and set `live: { fieldErrors: true }` on the transport. Event paths start at the updated record or connection node. A later event can replace a failed field without restarting the subscription. Connection errors still go to `onLiveError`.

The tRPC transport rejects selections with `errorBoundary` before sending them.

### Type Safety and Data Masking

fate provides guarantees through TypeScript and during runtime that prevent you from accessing data that wasn't selected in a component. This ensures that you declare all the data dependencies at the right level in your component tree, and prevents accidental coupling between components.

In the below example, we forgot to select the `content` of a `Post`. As a result, type-checks fail and the `content` field is undefined during runtime:

```tsx
const PostView = view<Post>()({
  id: true,
  title: true,
  // `content: true` is omitted.
});

const PostCard = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  const post = useView(PostView, postRef);

  return (
    <Card>
      <h2>{post.title}</h2>
      {/* TypeScript errors here, and `post.content` is undefined during runtime */}
      <p>{post.content}</p>
    </Card>
  );
};
```

Views can only be resolved against refs that include that view directly or via view spreads. If a component tries to resolve a view against a ref that isn't linked, it will throw an error during runtime:

```tsx
const PostDetailView = view<Post>()({
  content: true,
});

const AnotherPostView = view<Post>()({
  content: true,
});

const PostView = view<Post>()({
  id: true,
  title: true,
  ...AnotherPostView,
});

const PostCard = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  const post = useView(PostView, postRef);
  return <PostDetail post={post} />;
};

const PostDetail = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  // This throws because the post reference passed into this component
  // is of type `AnotherPostView`, not `PostDetailView`.
  const post = useView(PostDetailView, postRef);
};
```

### Parameters and Conditional Selections

A view can take parameters. Define the selection with a function, then bind its parameters where you request or compose the view:

```tsx
import type { User } from '@your-org/server/views';
import { alias, useRequest, useView, view, when, type ViewRef } from 'react-fate';

const AccountView = view<User>()({ email: true });

const ProfileView = view<User>()(({ isViewer }: { isViewer: boolean }) => ({
  name: true,
  account: when(isViewer, alias(AccountView)),
}));

function Profile({ userId, isViewer }: { userId: string; isViewer: boolean }) {
  const { user } = useRequest({
    user: { id: userId, view: ProfileView({ isViewer }) },
  });
  const profile = useView(ProfileView, user);
  const account = useView(AccountView, profile.account);

  return (
    <div>
      <h2>{profile.name}</h2>
      {account && <p>{account.email}</p>}
    </div>
  );
}
```

`alias(AccountView)` gives us an `account` ref to the same user. It doesn't require an `account` field on the server. Read it with `useView`, just like any other ref.

`when(condition, selection)` works with named fragments and ordinary fields:

```tsx
const ProfileView = view<User>()(({ isViewer }: { isViewer: boolean }) => ({
  name: true,
  email: when(isViewer, true),
}));
```

When the condition is false, the field is `undefined` and isn't fetched. `useView` and `useLiveView` accept that undefined ref, so you can call them unconditionally, as above.

#### Carrying Parameters with Refs

Bindings travel with refs. Child components read the view definition without reconstructing its parameters:

```tsx
const LocalizedNameView = view<User>()(({ locale }: { locale: string }) => ({
  name: { args: { locale } },
}));

const NamesView = view<User>()({
  english: alias(LocalizedNameView({ locale: 'en' })),
  japanese: alias(LocalizedNameView({ locale: 'ja' })),
});

function Names({ user }: { user: ViewRef<'User'> }) {
  const names = useView(NamesView, user);
  const english = useView(LocalizedNameView, names.english);
  const japanese = useView(LocalizedNameView, names.japanese);

  return (
    <p>
      {english.name} / {japanese.name}
    </p>
  );
}
```

Here `name` accepts a `locale` argument on the server. Both refs point to the same user, but each keeps its own parameters.

Define views outside components, then pass parameters when composing or requesting them. No `useMemo` is needed. Use named aliases when you need several versions of the same view, or `when(condition, alias(View))` to include one conditionally.

#### Vue

The same `view`, `alias`, and `when` API is available from `vue-fate`. Pass reactive refs or getters to the view composables:

```ts
const profile = useView(ProfileView, () => request.value?.user);
const account = useView(AccountView, () => profile.value?.account);
```

An undefined ref produces an undefined value without fetching.

## Requests

### Requesting Lists

The `useRequest` hook can be used to declare our data needs for a specific screen or component tree. At the root of our app, we can request a list of posts like this:

```tsx
import { useRequest } from 'react-fate';
import { PostCard, PostView } from './PostCard.tsx';

export function App() {
  const { posts } = useRequest({ posts: { list: PostView } });
  return posts.map((post) => <PostCard key={post.id} post={post} />);
}
```

This component suspends or throws errors, which bubble up to the nearest error boundary. Wrap your component tree with `ErrorBoundary` and `Suspense` components to show error and loading states:

```tsx
import { Suspense } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { useFateClient } from 'react-fate';

export function Feed() {
  const client = useFateClient();

  return (
    <ErrorBoundary
      fallbackRender={({ resetErrorBoundary }) => (
        <button onClick={() => resetErrorBoundary()}>Try again</button>
      )}
      onReset={() => client.clearFailedReads()}
    >
      <Suspense fallback={<div>Loading…</div>}>
        <App />
      </Suspense>
    </ErrorBoundary>
  );
}
```

Let's say we lost our internet connection while loading the posts. Once we're back online we can click “Try again”. Before React renders `App` again, `client.clearFailedReads()` tells fate to retry failed requests and view reads. It keeps the data we already have and any requests that are still loading. Other error boundaries keep showing their fallback until you reset them.

[Field errors](/docs/guide/views.md#handling-field-errors) stored alongside partial data remain cached. Refresh the affected fields or update them with a successful write to clear those errors.

For native HTTP errors, import `FateRequestError` from `@nkzw/fate`, `react-fate` or `vue-fate`. Check `error instanceof FateRequestError` to access its `code`, `status` and `issues`. For GraphQL, use [`GraphQLRequestError`](/docs/integrations/graphql.md#errors-and-partial-results).

> [!NOTE]
>
> fate batches requests made together. With tRPC, configure [HTTP Batch Link](https://trpc.io/docs/client/links/httpBatchLink) to send them in one network request.

### Requesting Objects by ID

If you want to fetch data for a single object instead of a list, you can specify the `id` and the associated `view` like this:

```tsx
const { post } = useRequest({
  post: { id: '12', view: PostView },
});
```

If you want to fetch multiple objects by their IDs, you can use the `ids` field:

```tsx
const { posts } = useRequest({
  posts: { ids: ['6', '7'], view: PostView },
});
```

What if the server only returns post `6`? You still get two refs in the order you requested them. If post `7` isn't in the cache, reading the second ref throws `NOT_FOUND`. fate remembers that result until you write the post, [invalidate it](/docs/guide/actions.md#invalidating-records) or fate removes it from memory. Pass `mode: 'network-only'` to try again right away.

If you already had post `7` in the cache, you can still read it. A `cache-first` request fetches any missing or stale fields.

### Other Types of Requests

For queries such as the current user, use the root name and a view:

```tsx
const { viewer } = useRequest({
  viewer: { view: UserView },
});
```

### Request Arguments

You can pass arguments to `useRequest` calls. This is useful for pagination, filtering, or sorting. For example, to fetch the first 10 posts, you can do the following:

```tsx
const { posts } = useRequest({
  posts: {
    args: { first: 10 },
    list: PostView,
  },
});
```

Lists with different filters or sorting arguments stay separate. Loading another page extends the same list. Views that select the same objects share their cached data, and fate fetches any missing fields.

### Request Modes

`useRequest` supports different request modes to control caching and data freshness. The available modes are:

- `cache-first` (_default_): Returns data from the cache when available and fresh. Fetches missing data and data marked stale by [list invalidation](/docs/guide/actions.md#invalidating-lists) or [record invalidation](/docs/guide/actions.md#invalidating-records).
- `stale-while-revalidate`: Returns data from the cache and simultaneously fetches fresh data from the network.
- `{ staleAfter: 60_000 }` returns complete cached data immediately and refreshes it in the background once its last full fetch is at least 60 seconds old.
- `network-only`: Always fetches data from the network, bypassing the cache.
- `cache-only` (React): Observes cached data without fetching or suspending. Returns `undefined` when the selection is missing.

Let's say we want to refresh our list of posts when someone returns to the app after a minute. We can make this the default for the entire app by setting `requestMode` on `createFateClient` or `createClient`.

```ts
const fate = createFateClient({ requestMode: { staleAfter: 60_000 }, url: '/fate' });
```

This applies to `fate.request`, `fate.observeRequest` and `useRequest` in React and Vue. You can use any of the modes above except `cache-only` as the default.

If we want to refresh the posts every time we open the feed, we can override the default for this request.

```tsx
const { posts } = useRequest(
  {
    posts: { list: PostView },
  },
  {
    mode: 'stale-while-revalidate',
  },
);
```

#### How often does fate refresh the list?

When another component mounts with the same `network-only` or `stale-while-revalidate` request, it shares a request that's still in flight or starts a fresh one.

If a `cache-first` request is missing data, it can wait for either of those requests, too. The selection, arguments and `persist.maxAge` have to match. If the shared request fails, the `cache-first` request tries once on its own.

You can keep the posts on disk for a day and still refresh them after a minute.

```ts
await fate.request(request, {
  mode: { staleAfter: 60_000 },
  persist: { maxAge: 86_400_000 },
});
```

Open the feed again after 30 seconds and you'll see the cached posts. Come back after two minutes and you'll see the same posts while fate fetches an update. Leave the feed open and nothing happens at the one-minute mark. fate checks the age when you read the data or mount the component.

`staleAfter` takes a non-negative integer in milliseconds. Passing `0` works like `stale-while-revalidate`. Missing data still has to load, and invalidating the list tells fate to refresh it even if you just fetched it.

What if someone likes a post? The like count can change without telling us whether there are new posts. That's why fate measures the time since it last fetched the whole request. Other requests, mutations, live updates and local writes don't restart the clock. Restoring a saved request keeps its original fetch time. If fate doesn't know when the data was fetched, as with server-rendered data, it shows what it has and refreshes in the background. `cache-first` ignores age.

For screens that also work offline, switch the same hook to `cache-only`:

```tsx
const result = useRequest(
  { viewer: { view: ViewerView } },
  { mode: isOnline ? 'network-only' : 'cache-only' },
);
const viewer = useView(ViewerView, result?.viewer);
```

Cache-only results stay subscribed to cache changes. Their refs read selected fields, including deferred fields, from the cache. Switching offline bypasses a pending Suspense gate immediately, so the component can keep its local state and render its offline UI. The existing network modes keep their required result type; modes that can be `cache-only` return an optional result.

### Refreshing Requests

To refresh posts already displayed by `useRequest`, call `useRefetch` with the same request:

```tsx
import { useRefetch } from 'react-fate';
import { PostView } from './PostCard.tsx';

export function RefreshButton() {
  const refetch = useRefetch({ posts: { list: PostView } });

  return <button onClick={() => refetch().catch(reportError)}>Refresh posts</button>;
}
```

`refetch()` fetches fresh data while the current posts stay visible. Its promise resolves with the new result or rejects on failure. Replace `reportError` with your app's error handler. Vue has the same [refresh API](/docs/guide/vue.md#refreshing-requests).

### Timeouts and Cancellation

You can limit how long a request waits by passing a `timeout` in milliseconds:

```tsx
const { posts } = useRequest({ posts: { list: PostView } }, { timeout: 10_000 });
```

Requests have no timeout by default. When a network request times out, `useRequest` sends a `TimeoutError` to your error boundary. Retrying starts a new timeout.

In React, a `cache-only` read that times out while restoring saved data continues to return the cached result or `undefined`. It stays subscribed, so the result can still appear if another reader loads it. With `client.observeRequest`, you can inspect the timeout in `getSnapshot().error`.

To cancel a request, pass an `AbortSignal` and call `abort()` when the result is no longer needed:

```tsx
const controller = new AbortController();
const request = client.request({ posts: { list: PostView } }, { signal: controller.signal });

controller.abort();

try {
  await request;
} catch (error) {
  // Handle cancellation or a failed request.
}
```

Cancellation rejects with `signal.reason`, usually an `AbortError`. If callers share a request, cancelling one does not cancel the others.

You can also use `timeout` and `signal` with `useRefetch` and Vue requests. Keep the signal stable when passing it to a hook. These options apply to the request, including its background refresh, rather than later pagination or mutation calls.

### Cache Lifetime

fate keeps a screen's data in memory while its `useRequest` is mounted. After you leave, it keeps the 10 most recently released requests so navigating back can reuse their data.

You can change that number when creating the client:

```tsx
const fate = createClient({
  gcReleaseBufferSize: 20,
  roots,
  transport,
  types,
});
```

Set `gcReleaseBufferSize` to `0` to release data as soon as a screen unmounts. If data has been collected, the next request fetches it again.

If you type “fate” into a search box, you probably don't want to keep the suggestions for “f”, “fa” and “fat” around. Pass `retention: 'mounted'` to skip the buffer for this request.

```tsx
const suggestions = useRequest(searchRequest(query), { retention: 'mounted' });
```

When you type the next letter or leave the page, fate can free the previous suggestions the next time it collects unused data. Other components can still keep the same records in memory, and requests with the default settings still use the buffer. You can use `retention` with any request mode, including `cache-only`. It doesn't affect what fate fetches or saves to disk.

You can use this option with `useRequest` in React and Vue, `usePageRequest` in Void, and `client.observeRequest`. An observer releases its hold when the last subscriber leaves.

Outside a component, use `retain` when you need to keep a request's data in memory:

```tsx
const request = { posts: { list: PostView } };
const retained = fate.retain(request);

try {
  const { posts } = await fate.request(request);
  // Use posts while this request is retained.
} finally {
  retained.dispose();
}
```

Use `fate.retain(request, { retention: 'mounted' })` to skip the release buffer when you call `dispose()`.

### SSR and Hydration

Create a separate fate client for each server request and load the route's data before rendering:

```tsx
const fate = createFateClient();
await fate.request({ post: { id: '12', view: PostView } });

return {
  fate: fate.dehydrate(),
};
```

Pass the snapshot through your framework's loader or server component props. In the browser, hydrate the client before rendering:

```tsx
const fate = createFateClient();
fate.hydrate(loaderData.fate);

hydrateRoot(
  document,
  <FateClient client={fate}>
    <App />
  </FateClient>,
);
```

`cache-first` requests can now use the server's data without refetching. Await preloading before calling `dehydrate`.

Generated clients set a hydration scope automatically. When creating a client manually, set `hydrationScope` and change it when deploying incompatible data models:

```tsx
const fate = createClient({
  hydrationScope: 'storefront-v2',
  // ...
});
```

Let's say you open a post you read yesterday. The [saved copy](/docs/guide/persistence.md) on your device still has the old title. Calling `hydrate` replaces it with the title from the server. If you've already edited the title in this tab, fate keeps your edit.

By default, fate fills in missing data and keeps what you've fetched or changed in the browser since the page loaded. To replace those values with the server's data, pass `merge: 'replace'`.

```tsx
fate.hydrate(loaderData.fate, { merge: 'replace' });
```

You can call `hydrate` again as you navigate between pages. If a request is still loading, its response takes precedence when it arrives. `merge: 'replace'` throws while requests are pending.

If you've liked a post optimistically, you'll keep seeing your like. fate applies the server's data underneath the optimistic update, so the mutation can still succeed or roll back as usual.

Snapshots from different hydration scopes cannot be combined. Keep each user's server client and snapshot separate.

#### Selective Hydration in React

Let's say the server rendered a post with three likes. Before React finishes hydrating the `LikeButton` inside a `Suspense` boundary, a live update brings the count to four. To make sure the first render matches the HTML, pass the same data to `hydrate` and `FateClient`.

```tsx
const state = loaderData.fate;
const fate = createFateClient();
fate.hydrate(state);

hydrateRoot(
  document,
  <FateClient client={fate} hydrationState={state}>
    <App />
  </FateClient>,
);
```

React first renders the button with three likes, then updates it to four. Requests that need to fetch new data can do so once the component has hydrated.

Keep the same snapshot on the provider for the lifetime of the hydrated tree. The provider retains a separate copy of the server cache so delayed boundaries can still read it. This works with preloaded SSR data that covers the rendered content.

The snapshot applies to the React request and view hooks. If you pass an explicit client to a view hook, an enclosing provider for that client supplies its snapshot. Direct reads from the client or its store still read the live cache.

### Observing Request State

Outside React or Vue components, `fate.observeRequest(request, options)` provides request state through `getSnapshot()` and `subscribe(listener)`:

```ts
const observer = fate.observeRequest(request, { mode: 'stale-while-revalidate' });
const unsubscribe = observer.subscribe(() => {
  console.log(observer.getSnapshot());
});

// Stop observing when the consumer is disposed.
unsubscribe();
```

The snapshot contains `data`, `error`, `isFetching`, `status`, and `refetch`. Data contains the same refs as `useRequest`. During a refresh, cached data stays available and `isFetching` is true. A failed refresh sets `error` and keeps the previous data.

If you use `isFetching` to show a spinner, you might see it briefly even when the posts are already cached. It tells you when the observer is working on a request. You can't use it to tell whether fate fetched every field from the server or whether the server has applied a pending mutation.

After a known change, use [record invalidation](/docs/guide/actions.md#invalidating-records) to mark cached fields stale. The next `cache-first` request refreshes the fields it selects. Use [optimistic reconciliation](/docs/integrations/server.md#optimistic-reconciliation) to identify pending mutations already reflected in a server snapshot.

Reading a snapshot does not start a request. The first subscription starts an enabled request and retains its data; the last unsubscribe releases it. Use `enabled: false` to disable fetching, or `mode: 'cache-only'` to observe cached data without fetching missing fields. The possible statuses are:

| Status     | Meaning                                                          |
| ---------- | ---------------------------------------------------------------- |
| `disabled` | The request is not enabled.                                      |
| `missing`  | Data is missing after a cache-only read or a successful request. |
| `pending`  | The initial request is loading.                                  |
| `ready`    | Data is available.                                               |
| `error`    | The initial request failed.                                      |

`observer.getSnapshot().refetch()` returns a promise and requires an enabled request that isn't cache-only. Handle its rejected promise in the calling code.

### Observing network activity

What if we want to show a single loading indicator at the top of our app? Register a listener with `fate.onOperation` when you create the client. We can show the indicator when the first operation starts and hide it when the last one finishes.

```ts
let pending = 0;
const unsubscribe = fate.onOperation(({ kind, name, select }) => {
  if (++pending === 1) {
    loading.show();
  }
  const start = performance.now();

  return ({ error }) => {
    if (--pending === 0) {
      loading.hide();
    }
    metrics.record({ kind, name, select, duration: performance.now() - start, error });
  };
});
```

If two components share the same request for posts, `pending` goes up by one. If fate sends the posts and the current user together in one HTTP request, it goes up by two. The listener runs in a microtask for each operation sent to the transport, including separate reads for aliases, background refreshes and retries. Cache hits, local mutations and live subscriptions don't count.

For `byId`, `name` is the type, for example `Post`. For queries, lists and mutations, it's the procedure name. `select` contains the requested field paths, including the fields returned by a mutation. You can log this read-only array without logging arguments, IDs or mutation inputs.

The function you return receives `{}` on success or `{ error }` if the operation failed or was canceled. It reports what happened at the transport even if a field error boundary lets you show part of the result. Canceling one of two shared reads leaves the operation running for the other reader.

Call `unsubscribe()` to stop observing new operations. Completion callbacks for operations already started still run.

### Aliases

Use `alias(sourceField, selection)` to select one schema field under multiple
result names, with independent arguments:

```ts
const GamesView = view<User>()({
  activeGames: alias('games', {
    args: { first: 20, status: 'Active' },
    items: { node: GameView },
    pagination: { hasNext: true, nextCursor: true },
  }),
  waitingGames: alias('games', {
    args: { first: 20, status: 'Waiting' },
    items: { node: GameView },
  }),
  displayName: alias('name', true),
});

const request = { currentUser: alias('viewer', { view: GamesView }) };
```

The result uses the names you choose, while fate keeps data with the same source field and arguments shared in the cache. Different filters keep separate lists and pagination. `id` and `__typename` cannot be used as alias names.

GraphQL can request these variants in one operation. Other transports may make separate reads. Selecting multiple argument variants in a single mutation currently requires a transport with native alias support, such as GraphQL.

## Deferred Views

Let's say a post's comments take longer to load than its title and content. Wrap `comments` in `defer` so the post can render first, and give the comments their own `Suspense` boundary:

```tsx
import { Suspense } from 'react';
import { defer, useListView, useView, view, Deferred, ViewRef } from 'react-fate';

const CommentView = view<Comment>()({
  content: true,
  id: true,
});

const CommentConnectionView = {
  args: { first: 3 },
  items: { node: CommentView },
};

const PostView = view<Post>()({
  comments: defer(CommentConnectionView),
  content: true,
  id: true,
  title: true,
});

function PostCard({ post: postRef }: { post: ViewRef<'Post'> }) {
  const post = useView(PostView, postRef);

  return (
    <article>
      <h2>{post.title}</h2>
      <p>{post.content}</p>
      <Suspense fallback={<CommentsSkeleton />}>
        <PostComments comments={post.comments} />
      </Suspense>
    </article>
  );
}

function PostComments({
  comments,
}: {
  comments: Deferred<{ items: ReadonlyArray<{ node: ViewRef<'Comment'> }> }>;
}) {
  const [items, loadNext] = useListView(CommentConnectionView, comments);

  return (
    <section>
      {items.map(({ node }) => (
        <CommentCard comment={node} key={node.id} />
      ))}
      {loadNext ? <button onClick={loadNext}>Load more</button> : null}
    </section>
  );
}
```

`title` and `content` are available when `useView(PostView, postRef)` returns. Reading the comments with `useListView` loads any missing data and suspends only `PostComments`.

`useView` and `useLiveListView` can read deferred values too. This works with every transport.

### Prefetching deferred fields

If someone hovers over a link to a post, we can start loading the comments before they click. Pass `deferred: 'include'` to fetch all deferred fields in the request, including nested ones.

```ts
await fate.request({ post: { id, view: PostView } }, { deferred: 'include' });
```

Now the request waits for the comments, too. We don't have to change `PostCard` or `PostComments`. `post.comments` is still deferred, but `useListView` can read the comments from the cache. Without this option, fate waits until `PostComments` reads them to start loading them.

In a Void page prefetch, pass the same option to `context.fate.request(signal, request, { deferred: 'include' })`. When managing the cache lifetime yourself, pass the option to `fate.retain(request, { deferred: 'include' })` too.

### Streaming deferred reads

With streaming enabled on [native HTTP or Void](/docs/integrations/server.md#streaming-batched-reads) or [GraphQL](/docs/integrations/graphql.md#streaming-batched-reads), deferred follow-up requests can resolve independently within one HTTP response. Your component still decides when to read each field.

## List Views

### Pagination with `useListView`

You can wrap a list of references using `useListView` to enable connection-style lists with pagination support.

For example, you can define a `CommentView` and reuse it inside of a `CommentConnectionView`:

```tsx
import { useListView, ViewRef } from 'react-fate';

const CommentView = view<Comment>()({
  content: true,
  id: true,
});

const CommentConnectionView = {
  args: { first: 10 },
  items: {
    node: CommentView,
  },
};

const PostView = view<Post>()({
  comments: CommentConnectionView,
});
```

Now you can apply the `useListView` hook inside of your `PostCard` component to read the list of comments and load more comments when needed:

```tsx
export function PostCard({ detail, post: postRef }: { detail?: boolean; post: ViewRef<'Post'> }) {
  const post = useView(PostView, postRef);
  const [comments, loadNext] = useListView(CommentConnectionView, post.comments);

  return (
    <div>
      {comments.map(({ node }) => (
        <CommentCard comment={node} key={node.id} post={post} />
      ))}
      {loadNext ? (
        <Button onClick={loadNext} variant="ghost">
          Load more comments
        </Button>
      ) : null}
    </div>
  );
}
```

If `loadNext` is `null`, it means there are no more comments to load. If you want to instead load previous comments, you can use the third argument returned by `useListView`, which is `loadPrevious`. Similarly, if there are no previous comments to load, `loadPrevious` will be `null`.

When the connection is `null` or `undefined`, the returned items are `undefined` and both pagination functions are `null`. Default the items when the UI should render an empty list:

```tsx
const [comments = [], loadNext] = useListView(CommentConnectionView, post?.comments);
```

`useLiveListView` follows the same rules.

### Pagination Arguments

Connection views can define default arguments, and `useListView` carries those arguments forward when loading more pages:

```tsx
const CommentConnectionView = {
  args: { first: 10 },
  items: {
    cursor: true,
    node: CommentView,
  },
  pagination: {
    hasNext: true,
    hasPrevious: true,
    nextCursor: true,
    previousCursor: true,
  },
};
```

When `loadNext` runs, fate sends the next cursor as `after` and keeps the page size in `first`. When `loadPrevious` runs, fate sends the previous cursor as `before` and uses `last` for the page size. This lets the server distinguish forward and backward pagination while keeping the component API small.

Let's say we show ten comments at a time. You click “Load more comments” twice and navigate to a different page. When you come back, you can still see all 30 comments as long as the list is cached.

Components using the same view, connection and initial arguments share the pages you load with `loadNext` and `loadPrevious`. A different view of the same comments can still show just the first ten. If loading a page fails, you keep the comments you already have and can try again.

Queries share cached entities and compatible pages, but `first` and `last` still bound an ordinary request's result. A smaller preview refresh does not truncate pages already loaded by another reader. Partial refreshes update the fetched portion and retain cached continuation pages. A complete server result, including an empty result, can remove stale membership. These rules apply to nested connections and root lists.

Explicit mutation insertions remain visible beyond the initial page size and survive background refreshes. Insertions not yet reconciled with a server list remain local overrides, including across empty responses. Once the server has included an inserted entry, a later authoritative response covering that entry can remove it. Explicit deletions and relationship replacements also remove entries.

Additional arguments on a root request are scoped to that root list:

```tsx
const { posts } = useRequest({
  posts: {
    args: { categoryId: category.id, first: 20 },
    list: PostConnectionView,
  },
});
```

The `categoryId` list above has its own cache entry and pagination state. Loading another page for that list does not update a different `posts` request with another category or search query.

### Updating Lists with Mutations

When a mutation returns a complete list, fate replaces that list's items. For example, if a mutation returns all of a post's comments without a removed comment, that comment disappears from the list. If the mutation returns only one page, fate keeps previously loaded items outside that page. Removing a comment from a list does not delete its record from the cache.

## Live Views

Use `useLiveView` to keep a view up to date when its data changes on the server:

```tsx
import { useLiveView, ViewRef } from 'react-fate';

export const PostCard = ({ post: postRef }: { post: ViewRef<'Post'> }) => {
  const post = useLiveView(PostView, postRef);

  return (
    <Card>
      <h2>{post.title}</h2>
      {/* Updates automatically! */}
      <p>{post.likes} likes</p>
    </Card>
  );
};
```

It takes the same view and ref as `useView`. Only the selected fields are available, and components update when those fields change.

### How Live Updates Work

fate uses one live connection per client, shared by its mounted live views. When the server sends an update, fate writes it to the cache and updates components that select the changed fields.

For example, a change to `likes` updates `PostCard` without re-rendering a component that only selects `title`. Deleting an object also removes references to it from lists and other objects.

### Client Setup

Configure the native transport and point the client at your fate endpoint:

```tsx
import { FateClient } from 'react-fate';
import { createFateClient } from 'react-fate/client';

export function App() {
  const fate = useMemo(
    () =>
      createFateClient({
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            credentials: 'include',
          }),
        url: `${env('SERVER_URL')}/fate`,
      }),
    [],
  );

  return <FateClient client={fate}>{/* Components go here */}</FateClient>;
}
```

If you sign in with a token, you can use the same `headers` function for requests and live updates. The native client sends cookies and your headers when it opens the stream, and calls the function again whenever it reconnects. If you provide your own `fetch`, make sure it supports streaming GET requests as well as JSON POST requests. A custom `eventSource` handles its own authentication.

This example uses native HTTP. For a GraphQL server, see [GraphQL Live Views](/docs/integrations/graphql.md#live-views).

### Server Setup

Pass an event bus to `createFateServer` so your mutations can tell fate which objects changed:

```tsx
import { createFateServer, createHonoFateHandler, createLiveEventBus } from '@nkzw/fate/server';
import type { AppContext } from './context.ts';
import { sources } from './sources.ts';
import { Root } from './views.ts';

export const live = createLiveEventBus();

export const fate = createFateServer<AppContext>({
  live, // All topics in this example are public.
  roots: Root,
  sources,
});

app.all('/fate/*', createHonoFateHandler(fate));
```

Once this is in place, components can switch from `useView` to `useLiveView` without changing their view definitions or return types.

#### Limiting live updates

Let's say we show 20 posts in a feed and use `useLiveView` for each one. That's 20 subscriptions sharing one connection. We can limit how many views one client subscribes to and how much work the server does for all connected clients.

```tsx
export const fate = createFateServer<AppContext>({
  live: {
    bus: live,
    maxConcurrentReads: 8,
    maxConnections: 1000,
    maxQueueSize: 500,
    maxSubscriptions: 100,
  },
  roots: Root,
  sources,
});
```

These settings apply to the native HTTP server. Void manages its own connections.

| Option               | Default                                             | What happens at the limit?                                                                                                                                      |
| -------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maxSubscriptions`   | 250 per connection, including pending subscriptions | The server refuses the new subscription with `BAD_REQUEST`. The client calls `onLiveError` and keeps the last data on screen. Other subscriptions keep working. |
| `maxConnections`     | Unlimited                                           | This server instance returns HTTP 503 for new streams.                                                                                                          |
| `maxQueueSize`       | 1,000 events per connection                         | The server disconnects a client that falls behind.                                                                                                              |
| `maxConcurrentReads` | 16 across all connections                           | Further reads wait. Each connection can run up to two reads at once.                                                                                            |

Set a timeout on your data source. A slow read still counts toward the limit until it finishes, even if the reader closes the tab.

Two edits to the same post or list arrive in order. Updates to unrelated posts can arrive in either order. When a view also selects related records, fate processes those updates in order, which can delay later ones. The server keeps sending heartbeats while it waits.

### Native live connections

When you open the feed, the native client waits for the server's `ready` event and sends the waiting subscriptions together in one POST. If the connection drops, it sends the active subscriptions again when it reconnects. If the batch is too large (HTTP 413), fate splits it into smaller batches. The server checks access for each subscription.

If you're writing your own client, use the secret from `ready` as the connection ID in each POST body. Each new stream gets a new secret. The server rejects connection IDs in the URL. Keep the stream contents and subscription request bodies out of your logs.

### Authorizing subscriptions

If a post is private, even a notification that someone deleted it can tell you something about the post. Passing just the event bus allows anyone to subscribe. Let's use `live.authorize` to let readers follow posts they can see and subscribe to their own threads.

```ts
export const fate = createFateServer({
  context: ({ request }) => createContext({ request }),
  live: {
    bus: live,
    authorize({ canRead, ctx, topic }) {
      if (topic.kind === 'entity') {
        return topic.type === 'Post' && canRead();
      }
      if (topic.kind === 'connection') {
        return topic.procedure === 'User.threads' && topic.args.id === ctx.userId;
      }
      return false;
    },
  },
  roots: Root,
  sources,
});
```

When you subscribe, fate passes the kind of update you requested to `authorize`.

- For a single post (`entity`), `topic` includes the type and ID as a string. Calling `canRead()` asks the viewer's source for just that ID.
- For a list (`connection`), you get the procedure and its arguments without pagination. In our example we check that the threads belong to the signed-in user. For a nested list, `canRead()` only checks the owner. Check any additional permissions or filters yourself. Root lists have no owner, so `canRead()` returns `false`.
- A broadcast (`global`) like `live.connection('posts').invalidate()` can reach every filtered list of posts. Give broadcasts their own access check, even if you've already allowed `live.connection('posts', {})`. `canRead()` returns `false` for broadcasts.

Only `true` grants access. Return `false` to refuse a subscription. If a source is temporarily unavailable and the check throws, the native HTTP client retries the subscription and refreshes the data when it reconnects. A failed broadcast check pauses updates for that list until the retry succeeds.

With the built-in bus, you can let someone follow a specific list without receiving broadcasts. A custom native bus needs `listenScopedConnection` to do this. Otherwise fate refuses that subscription.

fate checks access when you subscribe and reconnect. It only looks up a record when you call `canRead()` and shares that lookup within a single POST. It doesn't run `authorize` for every event. Keep checking permissions in your sources, too. See the [private posts example](/docs/integrations/server.md#row-level-read-access) for comments, counts and writes.

### Live session lifetime

What if someone signs out in another tab? Expiring the browser cookie won't close an open stream. By default, fate keeps using the context from when the stream opened. For private native HTTP streams, add `session` alongside `authorize`.

```ts
const fate = createFateServer({
  context: ({ request }) => createContext({ request }),
  live: {
    bus: live,
    session({ ctx }) {
      const { session } = ctx;
      if (!session) {
        return null;
      }
      return {
        key: session.id,
        expiresAt: session.expiresAt.getTime(),
        signal: session.signal,
      };
    },
    authorize({ canRead, topic }) {
      return topic.kind === 'entity' && canRead();
    },
  },
  roots: Root,
  sources,
});
```

Check who's signed in when you create the context. The `session` callback runs synchronously. Return `null` to refuse the connection, or tell fate how long it should stay open.

- Use a `key` that changes when the user signs out, switches workspaces or loses access. A nonempty session ID works if it already distinguishes those cases. The key stays on the server.
- Set `expiresAt` to the time the session ends in milliseconds since the Unix epoch. Renewing a session takes effect on the next connection. If fate learns of an earlier deadline for the same key, it closes the old stream.
- To close the stream right away, pass an `AbortSignal` as `signal`. On sign-out or a change in permissions, abort the signal you passed when the connection opened. Notify every server with an open stream for that session. Otherwise, the user can keep receiving data and notifications until the session expires.

For each subscription POST, fate creates a new context and checks that the session still matches. It uses that context for `authorize`. Reading a post for a live update still uses the original context, so there's no extra session lookup for each like or comment.

When the session expires or you revoke it, fate drops pending updates, even if the database is still loading a post. The browser can reconnect with its current credentials. HTTP 401 stops retries. Closing the stream leaves cached posts visible, so dispose of the previous account's client when switching accounts.

This option applies to native HTTP. [Void](/docs/integrations/void.md#live-transport) and [GraphQL](/docs/integrations/graphql.md#live-views) manage their own subscriptions.

### Live List Views

`useLiveListView` mirrors `useListView`, but subscribes to live connection events for the connection it receives:

```tsx
import { useLiveListView, useLiveView, ViewRef } from 'react-fate';

export function PostCard({ post: postRef }: { post: ViewRef<'Post'> }) {
  const post = useLiveView(PostView, postRef);
  const [comments, loadNext] = useLiveListView(CommentConnectionView, post.comments);

  return (
    <>
      {comments.map(({ node }) => (
        <CommentCard comment={node} key={node.id} />
      ))}
      {loadNext ? <button onClick={loadNext}>Load more</button> : null}
    </>
  );
}
```

The hook returns the same tuple as `useListView`: items, `loadNext`, and `loadPrevious`. Live events append, prepend, insert, or delete edges from one connection without deleting the underlying records.

Let's say there are 20 comments and you've only loaded the first three. If someone adds a comment at the end, you'll see it when you load that page. If the comment is already on screen because you added it yourself, receiving the same item again keeps it in place.

When a live item has no cursor, fate continues from the nearest cursor it has. If there's no cursor and you can't load another page in that direction, fate shows the item right away.

For a chat or activity feed, use `append: 'visible'` to show new messages immediately.

```tsx
const MessageConnectionView = {
  args: { first: 30 },
  items: {
    node: MessageView,
  },
  live: {
    append: 'visible',
  },
};
```

Emit connection events on the server when list membership changes:

```tsx
live.connection('Post.comments', { id: postId }).prependNode('Comment', comment.id);
live.connection('Post.comments', { id: postId }).deleteEdge('Comment', comment.id);
```

For root lists, use the generated root procedure name:

```tsx
live.connection('posts', { categoryId }).prependNode('Post', post.id);
```

If the changed list cannot be described precisely, invalidate the active connection and fate will refetch it:

```tsx
live.connection('posts', { categoryId }).invalidate();
```

Pass the list's filters, such as `categoryId`, when emitting events. Pagination arguments like `first` and `after` don't affect which list receives an event.

What if you broadcast a new post with `live.connection('posts').prependNode('Post', post.id)`? The built-in bus and Void refetch each list with a filter or owner ID so the server can check whether the post belongs there. An unfiltered list can insert the post directly. If you implement a custom bus, send an `invalidate` event when you can't tell whether the new post matches.

For a list with `queryByOwner`, you can [update a single row in place](/docs/integrations/server.md#updating-one-thread-in-place) when a change preserves its membership and position.

#### Refreshing all comment filters for one post

Let's say you can search the comments on a post. When someone adds a comment, we know which post it belongs to, but we don't know what everyone is searching for. We can opt into owner invalidations for `Post.comments` on the server.

```ts
export const fate = createFateServer({
  live: { authorize, bus: live, ownerInvalidations: ['Post.comments'] },
  roots: Root,
  sources,
});
```

After saving the comment, call `live.invalidateOwner('Post.comments', postId)`. Each active live list for that post refetches with its own filters, including the list without a search term. Lists on other posts stay put. Calling `live.connection('Post.comments', { id: postId }).invalidate()` still refreshes only the unfiltered list.

Each participating list listens to one extra topic on the same stream. For a filtered list, fate also asks `authorize` about `{ kind: 'connection', procedure: 'Post.comments', args: { id: postId } }` when you subscribe. Only allow this if the viewer may know about changes across all filters. Returning `false` leaves the filtered subscription active.

With Void, regenerate the client after changing `ownerInvalidations`. For a list from another graph, enable it on both servers. To enable owner invalidation on a custom bus, implement `invalidateOwner` and listen to `liveOwnerTopic(procedure, ownerId)` from `@nkzw/fate/server` only when fate passes `ownerId` to your subscription handler.

The built-in buses always provide `invalidateOwner`. If you also accept custom buses that omit it, replace `ReturnType<typeof createLiveEventBus>` with `LiveEventBus` from `@nkzw/fate/server`. For the Void wrapper, replace `ReturnType<typeof createVoidFateLive>` with `VoidFateLive` from `void-fate/server`.

### Emitting Events

After a mutation changes an object, emit an update event for that object:

```tsx
export const postRouter = router({
  ...fate.procedures({
    view: postDataView,
  }),
  like: procedure.input(likeInput).mutation(async ({ ctx, input }) => {
    const post = await ctx.prisma.post.update({
      data: {
        likes: {
          increment: 1,
        },
      },
      where: { id: input.id },
    });

    live.update('Post', input.id);

    return post;
  }),
});
```

This tells fate that the `Post` changed. Every active live view for that post refreshes using the selection it subscribed with.

If you know which fields changed, pass them with `changed` to reduce the amount of data sent to each subscriber:

```tsx
live.update('Post', input.id, { changed: ['likes'] });
```

With this version, a live view that selected `likes` refreshes only `likes`, while a live view that only selected unrelated fields is skipped entirely.

If a mutation changes a related object, emit for the object whose live view should refresh. For example, adding a comment usually changes the post's `commentCount` and `comments` list, so emit for the `Post`:

```tsx
export const commentRouter = router({
  add: procedure.input(addCommentInput).mutation(async ({ ctx, input }) => {
    const comment = await ctx.prisma.comment.create({
      data: {
        content: input.content,
        postId: input.postId,
      },
    });

    live.update('Post', input.postId, { changed: ['commentCount', 'comments'] });

    return comment;
  }),
});
```

For deletions, emit a delete event for the deleted object if clients may be subscribed to it:

```tsx
live.delete('Comment', input.id);
```

If deleting the object also changes another object, emit an update for that object too:

```tsx
live.update('Post', postId, { changed: ['commentCount', 'comments'] });
```

### Changes before the first subscription

Suppose someone edits a post after the server renders the page but before the browser starts listening. With the built-in native event bus, fate checks for changes as soon as the listener is in place. If the title changed, fate reads the post again. A quiet topic normally needs no second read.

The server records the time before it reads the data. Keep the whole snapshot from `client.dehydrate()` when you send it to the browser. A live list checks the oldest page it still shows, and a newer read of one field doesn't make the other fields fresh.

The built-in bus keeps a bounded history in one server process. If the read predates that history, or the browser only has data from disk, fate refreshes the view. For a custom bus, implement `hasPublishedSince(topic, since)` and return `true` if the topic changed at or after `since` (Unix milliseconds) or you can't tell. fate checks only topics the viewer can subscribe to.

This check requires the read and the subscription to share a clock and publication history. Native subscriptions relayed from another graph keep their existing reconnect behavior. With Void, the first check requires a version of `void/live` that supports `since`. Earlier versions ignore it.

### Reconnecting

Let's say you loaded three pages of comments before losing your connection. Someone adds a comment while you're offline. When the native server accepts your subscriptions again, the default event bus asks fate to refresh those three pages and the fields you're reading on the post. This works even if you disconnected before the first update arrived.

You'll see the latest comments. If you also need to know about every edit that happened while you were away, use a custom bus that replays events from `lastEventId`. Pass an `eventId` when you send each event so fate can tell the server where to resume.

```tsx
live.update('Post', input.id, {
  changed: ['likes'],
  eventId: `post:${input.id}:${Date.now()}`,
});
```

Custom buses can opt into the same refresh by setting `recoverOnReconnect: true`. If your bus replays events, leave this option unset or set it to `false` when extending `createLiveEventBus()`.

[Void subscriptions](/docs/integrations/void.md#live-transport) use topic cursors to skip refreshes when no events were missed.

### Error Handling

When a record is deleted, fate ends its live view subscription. The HTTP transport also ends the subscription when a refetch or live event returns `FORBIDDEN` or `NOT_FOUND` for that record. Subscribe again to watch a recreated record or regain live updates after access is restored.

As long as someone is still reading the view, native HTTP and GraphQL retry temporary connection failures. Each transport shares one timer across those retries. The wait increases up to 30 seconds and varies a little so clients don't all reconnect at once. Leaving the last view cancels pending retries.

Native HTTP retries interrupted registrations on the same stream when possible, including a per-operation `UNAUTHORIZED`. A missing connection opens a fresh stream. If the server refuses the stream itself with HTTP 401, fate ends its subscriptions. Start a new subscription after signing in again.

Live errors leave the last cached data visible. Pass `onLiveError` to report them to your logger or monitoring system:

```tsx
const fate = createFateClient({
  fetch: (input, init) =>
    fetch(input, {
      ...init,
      credentials: 'include',
    }),
  onLiveError(error) {
    captureException(error);
  },
  url: `${env('SERVER_URL')}/fate`,
});
```

These errors don't go to the component's error boundary.

## Actions

fate exposes mutations in two ways.

- `fate.actions` for use with `useFateAction` or React's [`useActionState`](https://react.dev/reference/react/useActionState).
- `fate.mutations` for traditional imperative mutation calls.

fate's Vite plugin makes your server mutations available on the client. The API works the same way with native HTTP, tRPC, GraphQL, and Void.

You can also define mutations for [Client State](/docs/guide/client-state.md). Components call them through the same `fate.actions` and `fate.mutations` APIs.

Let's add a `LikeButton` to our `PostCard`. Add `likes: true` to `PostView` so we can display the count. If the mutation on our server is called `post.like`, we can pass `fate.actions.post.like` to `useFateAction`.

```tsx
import { useFateAction, useFateClient } from 'react-fate';

const LikeButton = ({ post }: { post: { id: string; likes: number } }) => {
  const fate = useFateClient();
  const [result, like, isPending] = useFateAction(fate.actions.post.like, null);

  return (
    <Button action={() => like({ input: { id: post.id } })} disabled={isPending}>
      {result?.error ? 'Oops!' : `Like (${post.likes})`}
    </Button>
  );
};
```

Try liking a post and opening another one right away. You can navigate to the next post while the server is still saving your like. `isPending` stays `true` until the action finishes, even if the React transition has already finished. You can call `like` from an `onClick` handler, a form action or an async transition.

If you show the same post twice, both buttons will see the new like count. Each `useFateAction` runs its own calls in order. To disable both buttons while a like is pending and run all their calls in order, call `useFateAction` once in their parent.

#### When should I use React's `useActionState`?

Let's say you're posting a comment and want to keep the text in the form until the server responds. With `useFateAction`, React can reset uncontrolled inputs and clear the pending state from `useFormStatus` while the comment is still being saved. Use React's `useActionState` to wait for the response. Keep in mind that other transitions, including navigation, may have to wait, too.

Here's how we could write the same `LikeButton` with `useActionState` and a regular HTML button.

```tsx
import { useActionState, useTransition } from 'react';
import { useFateClient } from 'react-fate';

const LikeButton = ({ post }: { post: { id: string; likes: number } }) => {
  const fate = useFateClient();
  const [, startTransition] = useTransition();
  const [result, like, isPending] = useActionState(fate.actions.post.like, null);

  return (
    <button
      disabled={isPending}
      onClick={() => {
        startTransition(() =>
          like({
            input: { id: post.id },
          }),
        );
      }}
    >
      {result?.error ? 'Oops!' : `Like (${post.likes})`}
    </button>
  );
};
```

### Optimistic Updates

If a post has five likes and you click “Like”, you'd expect to see six right away. We can update the count optimistically by passing a function to `like`.

```tsx
like({
  input: { id: post.id },
  optimistic: (current) => (current.likes === undefined ? undefined : { likes: current.likes + 1 }),
  persist: false,
  view: PostView,
});
```

Views that select `likes` update immediately. Views that only select other fields, such as `title`, do not re-render. If the mutation fails, fate rolls back the optimistic update.

Why use `current.likes` instead of `post.likes`? If you click two buttons before either one re-renders, both components still see five likes. The first update gets five and returns six. The second gets six and returns seven.

Whenever the server sends new data, fate runs the pending functions again in order. Keep them synchronous and free of side effects. The second argument is the mutation input. If a field you need is missing, return `undefined` to skip the update. Otherwise, return all the changes together and select every field you might update in the result view.

For a fixed value, you can pass an object like `optimistic: { archived: true }`. fate applies that same value each time. The example above uses `persist: false`. To repeat a calculation after reloading the app, use a [registered updater](/docs/guide/persistence.md#actions-mutations).

What if a live update already includes your like? [Versioning the post](/docs/integrations/server.md#optimistic-reconciliation) lets fate avoid counting it twice. The live examples use [`peekView`](/docs/guide/client-state.md#synchronous-reads-outside-components) to read the count when you click and set a fixed value. That can hide someone else's like until the server responds.

### Inserting New Objects

Let's add a comment to a post. Pass the comments list as `insert.into` and call `temporaryId()` for each new comment. If two comments share an ID, fate treats them as the same record.

```tsx
import { temporaryId } from 'react-fate';

const content = 'New Comment text';
addComment({
  input: { content, postId: post.id },
  insert: { into: post.comments, position: 'after' },
  optimistic: {
    author: { id: user.id, name: user.name },
    content,
    id: temporaryId(),
    post: { commentCount: post.commentCount + 1, id: post.id },
  },
});
```

The comment appears immediately. When the server responds, fate replaces the temporary ID with the real one. If the mutation fails, the comment disappears and the count is restored.

`temporaryId()` returns a string and is also available from `@nkzw/fate` and `vue-fate`. If your records use numeric IDs or a custom identity field, supply your own unique temporary value.

An optimistic patch inherits `input.id` by default. That's useful when updating an existing record. When duplicating a record, pass the original ID in `input.id`. If you show the copy optimistically, set `optimistic.id` to `temporaryId()` so the copy doesn't replace the original.

Use `position: 'before'` for a newest-first list. Without `insert`, fate updates existing records but does not add them to lists. See [Controlling List Insertion Behavior](#controlling-list-insertion-behavior) for deferred lists and inserting into more than one list.

### Selecting a View with Actions

Mutations may change data that is not directly specified in the mutation result. For example, adding a comment increases the post's comment count. For such cases, you can provide a `view` to an action that specifies which fields to fetch as part of the mutation:

```tsx
addComment({
  input: { content: 'New Comment text', postId: post.id },
  view: view<Comment>()({
    ...CommentView,
    post: { commentCount: true },
  }),
});
```

The server returns the selected fields, and views that display the post's comment count update automatically.

Use `.with()` with either hook to include selected fields in `state.result`.

```tsx
const [state, addComment] = useFateAction(fate.actions.comment.add.with(CommentView), null);
```

Pass a view or a raw selection. Chaining `.with()` adds fields to the existing selection, for example `.with(CommentView).with({ post: { commentCount: true } })`.

### Mutations

Use `fate.mutations` to call a mutation outside a React Action, or when calls should run without waiting for earlier actions to finish:

```tsx
const result = await fate.mutations.comment.add({
  input: { content, postId: post.id },
});
```

The options are the same as for Actions, including `optimistic`, `insert`, `remove`, `invalidate`, and `view`. The call returns a promise. Handle pending state and errors in the calling code.

If a mutation doesn't take any input, you can omit the arguments entirely. For example, our [client counter](/docs/guide/client-state.md#reading-and-updating-state) increments with `fate.mutations.counter.increment()`. You can still pass options such as `{ view: CounterView }`. Actions take an options object, so dispatch the same mutation with `increment({})`. Mutations that declare input fields still require `input`, even if every field is optional.

### Mutation Server Implementation

Define mutations in your backend and return the fields requested by the client. See [Server Integration](/docs/integrations/server.md#custom-mutations) for native HTTP and tRPC, [GraphQL Integration](/docs/integrations/graphql.md#mutations) for an existing GraphQL API, or [Void Integration](/docs/integrations/void.md) for a Void app.

### Action & Mutation Error Handling

Expected errors, such as a validation failure or a `404`, are returned in `result.error`. You can show a message next to the button or form:

```tsx
const [result, deletePost] = useFateAction(fate.actions.post.delete, null);

if (result?.error) {
  return <p>Could not delete this post. Please try again.</p>;
}
```

Network failures, server errors, and authentication or authorization errors are thrown. Both hooks send them to the nearest error boundary while the component is mounted and skip any queued calls.

```tsx
<ErrorBoundary FallbackComponent={ErrorComponent}>
  <Suspense fallback={<div>Loading…</div>}>
    <PostPage postId={postId} />
  </Suspense>
</ErrorBoundary>
```

When calling `fate.mutations` directly, use `try`/`catch` to handle thrown errors. Both kinds of failure roll back optimistic updates. GraphQL error codes are described in [Errors and Partial Results](/docs/integrations/graphql.md#errors-and-partial-results).

### Deleting Records

Pass `delete: true` to remove an object immediately. fate also removes it from lists that contain it and restores it if the mutation fails:

```tsx
const [result, deleteAction] = useFateAction(fate.actions.post.delete, null);

deleteAction({
  input: { id: post.id },
  delete: true,
});
```

### Resetting Action State

To clear an action's result without sending another mutation, dispatch `'reset'`. With React's `useActionState`, dispatch it inside a transition.

```tsx
const [result, like] = useFateAction(fate.actions.post.like, null);

const dismiss = () => like('reset');
```

### Controlling List Insertion Behavior

Choose which list should receive a new object with `insert`. For example, comments can be deferred and still used directly as an insertion target:

```tsx
const PostCommentsView = view<Post>()({
  comments: defer({
    args: { first: 20 },
    items: { node: CommentView },
  }),
  id: true,
});

// Inside a component that receives postRef:
const post = useView(PostCommentsView, postRef);

const addComment = () =>
  fate.mutations.comment.add({
    input: { content: 'New Comment text', postId: post.id },
    insert: { into: post.comments, position: 'after' },
    optimistic: {
      content: 'New Comment text',
      id: temporaryId(),
    },
    view: CommentView,
  });
```

Passing `post.comments` does not fetch the comments. If they haven't loaded yet, fate keeps the insertion until they do. You can also pass a resolved array or connection from a request or view. Use the original value from the same client, rather than a copied or filtered array.

Use an array of insertion objects to update multiple lists, with an independent position for each:

```tsx
await fate.mutations.comment.add({
  input: { content, postId: post.id },
  insert: [
    { into: post.comments, position: 'after' },
    { into: recentComments, position: 'before' },
  ],
  view: CommentView,
});
```

Only the named lists receive the new comment. Filters and sorting are still your app's choice: use `before` or `after` to match how each list is ordered. An object already in a list is updated without being duplicated or moved.

Insertions work with pagination, optimistic updates, and [offline mutations](/docs/guide/persistence.md). Appended comments stay after later pages as they load; prepended comments stay before earlier pages.

#### Ordering changes to a list

If several people can edit a small list, return the record that owns the list from the mutation. For example, a playlist determines which songs it contains and in what order. Select the ordered song IDs and [version the playlist on the server](/docs/integrations/server.md#versioning-a-list).

```ts
const PlaylistMembership = view<Playlist>()({ id: true, songs: { id: true } });

await fate.mutations.playlist.setSongs({
  input: { id: playlist.id, songIds },
  optimistic: { songs: songIds.map((id) => ({ id })) },
  view: PlaylistMembership,
});
```

Let's say you move a song to the top of the playlist. Before the server responds, someone else moves it to the bottom and you receive the newer playlist. When your response finally arrives, the song stays at the bottom. Use the same view to read the playlist. Selecting just the song IDs lets fate reuse the titles and album covers it already has.

Leave out `insert` and `remove` when you return the updated playlist. Otherwise, fate applies the same edit again when the mutation succeeds. The version of a song can't tell us which songs are in the playlist.

When you use `insert`, fate keeps the inserted item until the server includes it in the list. Once that happens, a newer complete, versioned array can remove it by omitting it.

For large, filtered or paginated lists, [invalidate the list](#invalidating-lists) and let the server return the current page. Use [`useRefetch`](/docs/guide/requests.md#refreshing-requests) if the change needs to appear immediately.

#### Migrating from automatic insertion

Earlier versions appended mutation results automatically. Add an `insert` option to calls that relied on that behavior. The strings `'before'` and `'after'` still enable automatic list matching, but prefer an explicit target. `'none'` is now the default.

### Removing Items from Lists

Let's move a post from the inbox to an archive. Our mutation expects a string ID. On a `ViewRef<'Post'>`, `postRef.id` has the type `string | number`. Since [`PostView`](/docs/guide/views.md#defining-views) selects `id: true`, `useView` gives us the string ID declared by `Post`.

In `PostCard`, pass `post.id` to the mutation and keep the original ref for `remove.node`. If you're using [`useListView`](/docs/guide/list-views.md#pagination-with-uselistview), pass each item's `node` to `PostCard` as the ref.

```tsx
const post = useView(PostView, postRef);

const archivePost = () =>
  fate.mutations.post.archive({
    input: { id: post.id },
    optimistic: { archived: true },
    remove: { from: inbox, node: postRef },
    insert: { into: archivedPosts, position: 'before' },
  });
```

The post disappears from the inbox immediately and `insert` puts it at the top of the archive. If the mutation fails, fate rolls back both list changes. The post itself stays in the cache. Pass an array of removal objects to remove more than one item or update several lists.

```tsx
await fate.mutations.post.archive({
  input: { id: post.id },
  remove: [
    { from: inbox, node: postRef },
    { from: starredPosts, node: postRef },
  ],
});
```

Use the original array, connection, or deferred list returned by the same client. A deferred list still loads when a component reads it. If it loads while the mutation is pending, fate applies the removal to the loaded items. Removals also work with [offline mutations](/docs/guide/persistence.md).

If archiving the post changes which items the server would return on the first page, add the list to [`invalidate`](#invalidating-lists).

### Invalidating Lists

Archiving a post might bring the next post into the first page of the inbox. Pass the inbox list to `invalidate` to fetch the updated page on the next request.

```tsx
await fate.mutations.post.archive({
  input: { id: post.id },
  invalidate: [inbox],
});
```

Use the original array or connection returned by the same client. When the mutation succeeds, fate marks the list stale and keeps its current items visible. The next `cache-first` request fetches the list again. Lists with other filters keep their cached results. To refresh the list immediately, use [`useRefetch`](/docs/guide/requests.md#refreshing-requests).

Refreshing the first page replaces the previously loaded pages. You can load more pages from the refreshed list.

### Invalidating Records

Let's add a comment to a post. If the mutation doesn't return the post's updated comment count, pass the post's view ref to `invalidate`.

```tsx
await fate.mutations.comment.add({
  input: { content, postId: post.id },
  invalidate: [postRef],
});
```

When the mutation succeeds, fate marks the post's cached fields stale. A `cache-first` request refreshes the fields it selects. If it selects only the title, the comment count stays stale until a request selects it. You can pass both view refs and lists to `invalidate` in the same call.

If a change arrives from another client, pass the same targets directly to `fate.invalidate`. For example, a notification may name a post that a link is still prefetching.

```tsx
fate.invalidate([fate.ref('Post', postId, PostView)]);
```

If the post is still loading when the notification arrives, fate ignores the outdated fields in the response. This also works the first time you fetch a post. Naming a view marks the whole record stale.

You can keep showing cached data until the next request. Invalidation doesn't start a request on its own. If you need to check whether the viewer still has access, hide the old data until that check succeeds.

## Persistence

fate can keep data across page reloads and save mutations while a user is offline. When they come back, their views can show previously loaded data and their pending changes continue where they left off.

The same persistence setup can save [Client State](/docs/guide/client-state.md#persisting-client-state), such as drafts or bookmarks. Client data stays saved when the remote cache expires or is cleared. You can use [migrations](/docs/guide/client-state.md#migrations) to update its shape as your app changes.

### Client Setup

For a browser app, install the IndexedDB adapter:

```sh
vp add @nkzw/fate-indexeddb
```

Then pass `persistence` when creating the client:

```tsx
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import { createPersistence } from '@nkzw/fate/persistence';
import { createFateClient } from 'react-fate/client';

const fate = createFateClient({
  persistence: createPersistence({
    key: `workspace:${workspaceId}:user:${userId}`,
    storage: createIndexedDBStorage(),
  }),
  url: '/api/fate',
});
```

By default, fate saves loaded data for **one day**, with a storage budget of **25 MiB**. Use `maxAge` (milliseconds) and `maxBytes` to change those defaults:

```tsx
persistence: createPersistence({
  key: `workspace:${workspaceId}:user:${userId}`,
  maxAge: 3 * 24 * 60 * 60 * 1000,
  maxBytes: 50 * 1024 * 1024,
  storage: createIndexedDBStorage(),
}),
```

Create the client after you know which user is signed in. Use a different `key` for each account and workspace, matching the authenticated scope in your [server setup](#server-deduplication). When switching accounts, dispose the old persistence session and create a new client.

> [!NOTE]
>
> Persistence saves data. To load the app itself while offline, you'll also need a service worker for its HTML, JavaScript, and other assets.

### Cache Lifetime

You can keep a screen's data longer by passing `persist` to its request. For example, to save posts for three days:

```tsx
const { posts } = useRequest(
  {
    posts: { list: PostView },
  },
  {
    persist: { maxAge: 3 * 24 * 60 * 60 * 1000 },
  },
);
```

The same option works with `fate.request(...)` and Vue's `useRequest`. Objects shared by several requests are saved once, and remain available while a saved request needs them.

`maxAge` starts when data is fetched successfully. Reading saved data does not extend it. Pass `persist: { maxAge: 0 }` to skip saving a request; other requests may still save data they share with it.

Saved data can outlive the [in-memory cache](/docs/guide/requests.md#cache-lifetime). fate loads it when a request needs it, rather than restoring the whole cache at startup.

### Filtering Server Records

Let's say we're building an inbox. We'd like to show the list of messages as soon as you open the app, but keep private messages in memory only. By default, fate saves every server type. We can choose which ones to save when we create the client.

```tsx
persistence: createPersistence({
  filter: (type) => type !== 'PrivateMessage',
  key: `workspace:${workspaceId}:user:${userId}`,
  storage: createIndexedDBStorage(),
}),
```

Open a private message and reload the page. The inbox item can still tell us which message to open by ID, but fate has to fetch the message again. If we only want to save inbox items, we can use `filter: (type) => type === 'InboxItem'` instead.

fate calls `filter` once per server type when it creates the client. That choice applies to requests, fields you load later, live updates and mutation results. With a generated client, TypeScript knows the type names in your project. If you define the function separately, import `ServerTypeName` from `@nkzw/fate`. Without a generated client, the type is `string`.

#### What still gets saved?

The filter stops at the excluded record. Fields embedded in an inbox item stay with that item. IDs, request arguments, cursors, value roots and anything you copy into [client state](/docs/guide/client-state.md) can still end up on disk.

For example, if you send a private message while offline, the queued mutation still contains the text you typed and any optimistic changes. Pass [`persist: false`](#skipping-persistence) if you want to send it without saving a copy on the device.

A client state field that points to an excluded record keeps only its ID. This happens for all server records if `maxBytes` can't fit the cache metadata. If you need more than the ID to fetch a record again, load it through its root query first.

When you exclude any type, fate skips saving raw entity selections made with `value` and raw entity mutation responses. Both can include nested records. If another tab sends a queued mutation, your tab can still get the result from the server's [receipt](#server-deduplication) without repeating the write.

#### Changing the filter

If you start excluding private messages, fate clears the saved read cache, including messages you saved before adding the filter. The same happens when you change the set of saved types, remove the last exclusion or upgrade a filtered cache from 3.1.0 or earlier. Saved client state and compatible queued edits survive. Reload older tabs before saving more changes.

You can add, remove or rename types you only keep in memory without clearing the cache, as long as tabs sharing a key still save the same types and use the same `hydrationScope`. The default and generated scopes can change with your schema.

### Refreshing Data

How long would you like to keep the posts on disk? Set `maxAge` to choose when to discard them. To show saved posts right away and refresh them if they're at least a minute old, set `requestMode: { staleAfter: 60_000 }` on the client. fate remembers when it fetched them, even after you reload.

To refresh saved posts in the background on every mount, override the client default for this request.

```tsx
const { posts } = useRequest(
  {
    posts: { list: PostView },
  },
  {
    mode: 'stale-while-revalidate',
    persist: { maxAge: 3 * 24 * 60 * 60 * 1000 },
  },
);
```

Use `cache-first` to fetch only missing data, or `network-only` to require a fresh response. Expiration affects saved data, not data already displayed by a mounted view. See [Request Modes](/docs/guide/requests.md#request-modes) and [Live Views](/docs/guide/live-views.md).

Imagine you liked a post offline and then reloaded the page. Even a `network-only` request for that post waits for fate to restore pending edits before it fetches. It skips loading the saved response. Setting `persist.maxAge` to zero changes what gets saved and leaves this startup order in place.

If another tab holds the storage lock, the request can still be waiting when the server is available. Check the [persistence state](#persistence-state) before showing a connection error. A request's `timeout` includes the wait for storage. Timing out or aborting that read leaves the shared restore running.

### Cache Size

When you reach `maxBytes`, fate removes expired data and then the saved requests you used least recently. If a post also appears in another saved request, fate keeps it. The limit includes account information. Even with a tiny limit, fate remembers when you erased the account so an old tab can't bring it back.

Strings in saved reads and queued mutations count toward `maxBytes`. The separate limit on string length for server-rendered pages doesn't apply here. If fate can't save a post with its full content, it can still save a request for just the title.

Pending mutations are never evicted to make room for cached data. If a new mutation cannot fit, it fails before being applied optimistically or sent to the server. Already accepted mutations can still finish, even if their saved results temporarily exceed the budget.

### Actions & Mutations

Let's make the [Like button](/docs/guide/actions.md#optimistic-updates) work offline. What happens if you like a post and close the tab before you're back online? fate can't save the function we passed to `like`. We could pass `optimistic: { likes: post.likes + 1 }` to save a fixed count. If we started with five likes, we'd see six when we reopen the app, even if someone else liked the post in the meantime.

To add one to the latest count instead, we can register the function with the client. Let's set up the client by hand, like we do in the [persistence example](https://github.com/nkzw-tech/fate/blob/main/example/persistence/main.tsx). Move the `createPersistence` call from [Client Setup](#client-setup) into a `persistence` variable.

```ts
import { mutation } from '@nkzw/fate';
import { clientRoot, createClient, createHTTPTransport } from 'react-fate';

const roots = { posts: clientRoot('Post') };
const mutations = {
  'post.like': mutation<Post, { id: string }, Post>('Post', {
    optimistic: ({ likes }) => (likes === undefined ? undefined : { likes: likes + 1 }),
  }),
};

const fate = createClient<[typeof roots, typeof mutations]>({
  mutations,
  persistence,
  roots,
  transport: createHTTPTransport({ url: '/api/fate' }),
  types: [{ fields: { likes: 'scalar', title: 'scalar' }, type: 'Post' }],
});
```

Once we've [set up the server](#server-deduplication) to handle retries, we can pass `optimistic: true` to use the function we registered. Make sure `PostView` selects `likes`.

```tsx
await fate.mutations.post.like({
  input: { id: post.id },
  optimistic: true,
  view: PostView,
});
```

Try going offline, liking a post and reloading the page. fate saves the mutation before showing the extra like or sending it to the server. When you reload, fate starts with the last confirmed count and adds your like again. Once you're back online with the app open, fate sends the mutation with the original ID.

By default, fate pauses delivery only when `navigator.onLine` is `false`. If your runtime doesn't provide that signal, fate tries to send queued mutations. To use your own connectivity check, pass `online: () => isConnected()` to `createPersistence`. If your runtime doesn't emit an `online` event, call `fate.persistence?.retry()` when connectivity returns.

#### What if a mutation fails?

If you like a post and then add a comment, fate sends the like first. With Web Locks, tabs sharing a persistence key send one mutation at a time in the order you saved them.

- If the server is temporarily unavailable, fate keeps the like and waits to send the comment. It retries HTTP 401, 408 and 429, as well as failures of the entire request, like a proxy serving a 404 page during a deploy.
- If the request is invalid (HTTP 400) or too large (HTTP 413), sending the same request again won't help. fate marks it as failed.

On native HTTP and Void, throw a `FateRequestError` with `UNAUTHORIZED` if the user needs to sign in again. If they no longer have permission to like this post, throw `FORBIDDEN` in the mutation resolver. fate rolls back the like, keeps the failed input so you can inspect it and moves on to the comment.

If you set a custom HTTP status on a `FateRequestError`, fate uses that status to decide whether to retry. For example, a 429 keeps the like queued and a 409 rolls it back. An `INTERNAL_ERROR` with a 5xx status counts toward the [repeated server error limit](#repeated-server-errors) if you set one.

Upgrade servers before clients. Older versions of `createMutationIdempotency` report a missing or mismatched account as `FORBIDDEN`, which newer clients treat as a final refusal. The updated helper returns `UNAUTHORIZED` so delivery can resume with the original account. Custom idempotency adapters must do the same.

The promise you get back from the mutation stays pending until the server confirms the change, which might be when you come back online. [`useFateAction`](/docs/guide/actions.md) lets you leave the page, but later calls on the same hook wait in memory. To save several offline edits, call `fate.mutations` directly for each one and [wait for the local save](#waiting-for-local-persistence). After a reload, use [Persistence State](#persistence-state) to show pending or failed edits.

#### What can I read while I'm offline?

Liking a post saves enough of that post to undo the change. It doesn't save the entire feed. fate keeps the previous values of fields the mutation selects or changes, along with fields from saved reads of the post. If you add or remove a list item, fate also keeps the affected lists so it can undo that change.

A field you read with `persist: { maxAge: 0 }` can still be saved if the mutation selects or changes it. Include the fields your optimistic function needs in the mutation's view. Use `persist: false` to keep the mutation itself out of storage.

Once you're back online, the detail page can fetch missing fields even if your like is still queued. For a brand new post, fate waits for the server to confirm its ID first. It doesn't wait for later edits.

We can add client fields or change computations without invalidating saved server mutations. Their recovery data contains server fields. Saved client fields use [migrations](/docs/guide/client-state.md#migrations). If you change the server schema or remove a mutation, see [how to recover pending edits](#recovering-edits-after-an-upgrade).

#### Waiting for Local Persistence

Let's say we want to close our post editor once the change is saved on the device, even while offline. Each mutation promise has a `locallyPersisted` promise that we can wait for:

```tsx
const pending = fate.mutations.post.edit({
  input: { id: post.id, title },
  optimistic: { title },
});

void reportResult(pending);
await pending.locallyPersisted;
closeEditor();
```

Our editor closes after fate saves the mutation and the data needed to restore it after a reload. If the mutation is still waiting to be sent, it is also available in the [persistence state](#persistence-state) at this point. Awaiting `pending` waits for the server response instead.

The server can still reject the change after it was saved locally. Replace `reportResult` with your app's handler for the eventual result, including returned errors and rejected promises. A later rejection doesn't change the resolved `locallyPersisted` promise.

For [client mutations](/docs/guide/client-state.md#reading-and-updating-state), `locallyPersisted` waits for the client data to be saved. The same property is available when calling `fate.actions` directly, including actions bound with `.with()`.

If validation or storage fails, `locallyPersisted` rejects, so our editor can stay open and show the error. It also rejects if the mutation isn't saved: when using `persist: false`, without persistence configured, or for a server mutation without durable delivery. Each mutation is saved separately; waiting for one save doesn't combine it with a later mutation.

#### Skipping Persistence

For a call that should not be saved or retried, pass `persist: false`:

```tsx
await fate.mutations.analytics.record({
  input: { event: 'opened-settings' },
  persist: false,
});
```

The same option works with `fate.actions`. The call still waits for startup. If you stop waiting for the result during startup, fate can still send the mutation once storage is ready.

#### Creating Objects Offline

Use client-generated IDs when creating objects that later offline mutations depend on. For example, creating a comment and then editing it can use the same ID for both calls.

If the server assigns IDs, wait for the creation result before sending a dependent mutation. fate does not rewrite IDs inside mutation inputs or cancel later mutations when a creation fails.

Inputs and fixed optimistic patches must be serializable. Inline callbacks require `persist: false`. For uploads, save the content first and queue a reference to it, or use `persist: false`.

### Choosing Which Mutations to Save

Let's say we only want to save likes and unlikes. With native HTTP or Void, pass `durableMutations` to the generated `createFateClient` or to `createHTTPTransport`.

```ts
const client = createFateClient({
  durableMutations: ['post.like', 'post.unlike'],
  persistence,
  url: '/fate',
});
```

With this setup, posting a comment skips the queue, even through `fate.actions`. If you leave out `durableMutations`, fate queues all server mutations when persistence is enabled. Pass `[]` to save just the read cache and client state.

You can always skip the queue for a single mutation with `persist: false`. Asking fate to save a mutation outside the list with `persist: true` fails before sending it. Only queued mutations need the server setup below.

### Server Deduplication

A connection can fail after the server has applied a mutation. Retrying a lost response must not increment a like count twice.

fate gives each saved mutation an identity and reuses it on retries. Your server must save the result and the database changes in **the same transaction**, then return that result if the mutation arrives again.

For the native HTTP transport, use `createMutationIdempotency`:

```ts
import { createMutationIdempotency } from '@nkzw/fate/persistence/server';
import { createFateServer } from '@nkzw/fate/server';

const server = createFateServer({
  // ...roots, sources, mutations, context...
  idempotency: createMutationIdempotency({
    scope: (ctx) => `workspace:${ctx.workspace.id}:user:${ctx.user.id}`,
    store: {
      transaction: (ctx, scope, id, run) =>
        database.transaction(async (tx) => {
          await lockMutationIdentity(tx, scope, id);
          return run({
            context: { ...ctx, db: tx },
            read: () => readReceipt(tx, scope, id),
            write: (receipt) => insertReceipt(tx, scope, id, receipt),
          });
        }),
    },
  }),
});
```

Your app supplies the database and receipt helpers. Lock each `(scope, id)` across server processes, and use `ctx.db` for mutation writes so they share the receipt's transaction. See the [complete SQLite example](https://github.com/nkzw-tech/fate/blob/main/example/persistence/server.ts). In a Void app, use the store from `void-fate`; see the [Void integration](/docs/integrations/void.md#persistence).

Keep receipts for as long as an offline client might retry. For mutations with an expiry, we can clean up their receipts as described in [Receipt Retention](#receipt-retention). For effects outside the database, such as payments or emails, use the destination's idempotency support and a transactional outbox.

#### Receipt fingerprints

Let's say you liked post `7`. If you retry that mutation, the server needs to know that you're still liking post `7`. A receipt stores the original result and a fingerprint that fate uses to compare requests. Within the same account or workspace, retrying with the same mutation ID, input and selection returns the original result, even if the count has since changed. Reusing that ID to like post `8` fails.

By default, fate uses SHA-256. No secret is required. To prevent someone with only a database copy from checking guesses against the fingerprint, pass `receiptKeys` to `createMutationIdempotency` or [`createVoidMutationIdempotency`](/docs/integrations/void.md#server). This switches new receipts to HMAC-SHA-256.

```ts
const idempotency = createMutationIdempotency({
  receiptKeys: [{ id: 'v1', key: config.receiptKey }],
  scope: (ctx) => `workspace:${ctx.workspace.id}:user:${ctx.user.id}`,
  store,
});
```

The full-stack starters generate a development `FATE_RECEIPT_KEY` in `server/.env` or, for Void, the root `.env`. For production, generate a dedicated random secret, for example with `openssl rand -hex 32`. Keep it outside the database and share it across server instances. fate only uses keys you pass explicitly. Omit `receiptKeys` to use SHA-256. An empty list, duplicate IDs or secrets shorter than 32 UTF-8 bytes fail at setup.

**The result remains readable, and the offline queue stores the input on the device.** Keep passwords, tokens and other secrets out of durable mutations. Use [`durableMutations`](#choosing-which-mutations-to-save) to list only operations safe to save, or send an individual call with `persist: false`.

##### Rotating keys

Let's rotate the key from `v1` to `v2` without losing the ability to retry a like.

1. Add `v2` after `v1` on every server. The first key still signs new receipts.
2. Once every server knows both keys, put `v2` first.
3. Keep `v1` until clients can no longer retry mutations signed with it.

Give each secret its own ID using letters, digits, dots, dashes or underscores. Replacing the secret under the same ID makes a retry look like a different request. If the key is missing, fate returns a retryable error and leaves the original write alone.

### Receipt Retention

Let's say a user likes a post, but closes the app before receiving the server response. When they return, fate retries the mutation with the same ID. The server reads its saved receipt and returns the result without adding another like.

By default, a queued mutation expires after **30 days**, including time spent offline. We can change this with `mutationMaxAge` on `createPersistence`. The server's `createMutationIdempotency` also defaults to 30 days through its `maxAge` option. To allow a longer lifetime, configure both sides.

The mutation ID includes its creation time and expiry. Retries and page reloads keep the same ID, so changing the configuration only affects new mutations. The server rejects mutations from a client clock more than five minutes ahead. A clock that is behind gives the mutation less time to reach the server.

#### Repeated Server Errors

What if the resolver for `post.like` keeps throwing? By default, the comment you wrote after liking the post has to wait until the like succeeds, fails permanently or expires.

If you'd rather let the comment through after an hour of server errors, add this option to `createPersistence` in every tab.

```ts
const persistence = createPersistence({
  key: `workspace:${workspaceId}:user:${userId}`,
  mutationServerErrorMaxAge: 60 * 60 * 1000,
  storage: createIndexedDBStorage(),
});
```

The hour starts with the first internal error for that like. It includes time offline and survives reloads. If the like returns another internal error after the hour is up, fate asks for the receipt without sending the like again.

- The server has a receipt. fate uses it to confirm the like.
- The server confirms there's no receipt. fate rolls back the like, rejects the promise, keeps the input with `failureReason: 'server-error'` and sends the comment.
- The server can't tell us. fate keeps retrying with the original mutation ID.

Network errors and failures of the entire request never start the clock or trigger this check.

Choose a limit only if the app can handle a failed write during a prolonged service outage. The limit applies to `INTERNAL_ERROR` and `INTERNAL_SERVER_ERROR` responses for a specific mutation. For GraphQL, return the code on the mutation field itself. For tRPC, preserve the procedure path and error code. Make sure your [adapter](#trpc-graphql-and-custom-transports) honors `replayOnly`.

`createMutationIdempotency` returns `NOT_FOUND` with `issues.fateReceiptMissing: true` after checking the receipt store. Forward this flag in GraphQL error `extensions` or tRPC error `data`. A missing route can also return `NOT_FOUND`, so a receipt lookup without this flag leaves the write queued.

#### Cleaning Up Receipts

Save the receipt's optional `expiresAt` timestamp with its result. We can delete expired receipts once every server handling these mutations enforces expiry. Allow some extra time for differences between server clocks. For example, a daily job could delete receipts that expired more than a day ago.

This is why mutations have a fixed deadline. If we deleted a receipt while its mutation could still be retried, the server would have no way to know that it had already applied the change. Rejecting expired mutations lets us clean up receipts without applying the same mutation again.

Native HTTP delivery uses protocol version 4 for all mutations. Older native servers reject these requests before executing them. Custom durable transports must also enforce expiry and preserve the `MUTATION_EXPIRED` error (HTTP 410).

#### Handling Expired Mutations

When a mutation expires, the server returns `MUTATION_EXPIRED`, even if its receipt has already been deleted. fate rolls back the optimistic update and keeps the input in persistence with `status: 'failed'` and `failureReason: 'expired'`.

For our like button, the server may have applied the like before the user closed the app. We should refresh the post before deciding whether to offer another attempt. fate doesn't assign a new ID or retry the expired mutation automatically. After handling the failure, call `session.discard(id)` to remove it from the queue.

When the receipt and database changes share a transaction, the server applies each mutation ID at most once within its lifetime. A mutation can still expire before reaching the server. Effects outside that transaction need their own idempotency support.

#### Existing Receipts

Upgrade all servers sharing a receipt table together. Older servers can't read the new fingerprints. You can keep the same clients and database schema. Store `fingerprint` exactly as fate gives it to you.

**Keep the receipts you already have.** Deleting one too early could let a retry add a second like. fate can still use older receipts after you enable `receiptKeys`. It leaves existing rows untouched, so they can still contain the original input until you remove them.

Older mutation IDs have no expiry. `createMutationIdempotency` accepts them by default, so their receipts need to stay saved. After retiring older clients, set `allowLegacyIdentities: false` to reject these mutations with the same expiry error. Once all server instances use that setting, their receipts can be deleted too.

### tRPC, GraphQL, and Custom Transports

For other transports, provide `mutateDurably(name, input, select, identity)` with the same server deduplication. One option is to use a native fate endpoint alongside your existing backend:

```tsx
const durableHTTP = createHTTPTransport<MyAPI>({
  url: '/api/fate',
});

const fate = createFateClient({
  // ...your generated tRPC or GraphQL client options...
  persistence: createPersistence({ key: accountKey, storage: createIndexedDBStorage() }),
  mutateDurably: durableHTTP.mutateDurably,
});
```

Use the same authentication, mutation names, inputs, results, and IDs on both endpoints. A GraphQL adapter must decode global IDs and return the unwrapped result. It also receives selected field arguments as a fifth parameter; forward them when needed.

You can use the idempotency helper inside an existing resolver too:

```ts
return idempotency.execute({
  ctx,
  identity: input.identity,
  input: input.update,
  name: 'post.update',
  select: input.select,
  resolve: (transactionContext) => updatePost(transactionContext, input.update),
});
```

Forward the entire identity on every attempt. When `identity.replayOnly` is true, the endpoint must return the saved result or a `NOT_FOUND` error for that mutation without running it again. `createMutationIdempotency` handles this for you.

For tRPC, throw `UNAUTHORIZED` when the user needs to sign in again. A `FORBIDDEN` error from `createContext` looks the same as one from the procedure, so both permanently refuse the mutation. If the tRPC link cannot parse a response and drops its HTTP status, fate retries the request.

We can also send saved mutations through an existing GraphQL route. Set `durableMutations` to the supported mutation names without passing a custom `mutateDurably` adapter. fate sends each listed mutation separately, adding `@fateDurable` to the operation and its identity to `extensions.fateMutation`.

Set up the server before enabling this option. Declare `directive @fateDurable on MUTATION`, then wrap the single mutation with `createMutationIdempotency` in your execution middleware. For requests with `identity.replayOnly`, return the saved GraphQL result or a GraphQL error with `extensions.code: 'NOT_FOUND'` without running the mutation. A server without the directive rejects the operation during GraphQL validation.

For a custom GraphQL adapter that supports only some mutations, pass `durableMutations: ['setLocale', 'updateSettings']` alongside `mutateDurably`. Other mutations skip the queue. Explicit `persist: true` fails for an unsupported mutation, and previously queued calls remain saved if the adapter stops supporting them. Omitting the list means the adapter supports every mutation.

You can use persistence for cached reads and client state before adding a durable mutation adapter. Server mutations skip the queue by default in that setup. Pass `persist: true` when a call must be saved before delivery. It fails before sending if persistence or the adapter is missing.

Keep the same `durableMutations` list in every tab sharing a key. If the adapter is temporarily unavailable, your pending changes stay saved.

What if you remove `post.like` from the list? If fate never sent the like, it marks it as failed, keeps the input and moves on. If fate already tried to send it, the post might have been updated. Delivery pauses until a client that supports `post.like` can look up the result with the original mutation ID.

For GraphQL, return a standard `extensions.code` or numeric `extensions.http.status` for terminal client errors. Unrecognized execution errors remain retryable for saved mutations.

To refuse a saved GraphQL mutation permanently, return HTTP 200 with a null mutation result and a single error on the mutation field with `extensions.code: 'FORBIDDEN'`. Use `UNAUTHENTICATED` or `UNAUTHORIZED` when the user needs to sign in again. A 403 for the whole request or a `FORBIDDEN` error on a nested field keeps the mutation queued because the write may already have succeeded.

### Persistence State

To show “Restoring changes…” during startup, read the current state and subscribe before waiting for `session.ready`.

```tsx
const session = fate.persistence!;
const update = () => {
  const { status, error, mutations } = session.getSnapshot();
  // Show progress while status === 'restoring', then show pending edits or an error.
};
const unsubscribe = session.subscribe(update);
update();
```

Each mutation exposes its ID, name, input, status (`queued`, `sending`, or `failed`), and last error. `getSnapshot()` also works with React's `useSyncExternalStore`.

If you open the app and see an empty draft, check `session.getSnapshot().status` before you assume the draft is gone. If fate couldn't restore your data, `session.ready` rejects and the status is `'error'`. You may be seeing the default value.

You can still open posts and send immediate mutations. fate can read what's in memory and fetch missing data. It rejects mutations that need to be saved before sending them and leaves your saved client state untouched.

Create a new client to try restoring again. If the initial restore succeeded and a later read from disk fails, fate can fetch that data from the server and keep using persistence.

Read-cache writes are batched. Before a reload you control, call `flush()` to save the latest data:

```tsx
await session.flush();
window.location.reload();
```

Mutations are saved automatically before delivery. You can retry delivery or discard an unsent or failed mutation:

```tsx
session.retry();
await session.discard(mutationId);
```

`retry()` respects the retry delay. Once a mutation has been attempted, it cannot be discarded until its outcome is known: it may have committed on the server.

A framework integration can pass `autoConnect: false` to `createPersistence` and call `session.setConnected?.(true)` on mount. Reads can restore saved data before mount. Disconnecting stops subscriptions and background delivery. Pending mutation promises reject, and saved mutations remain queued for the next connection.

When leaving an account, dispose its session and unsubscribe:

```tsx
session.dispose();
unsubscribe();
```

Disposal stops delivery and removes optimistic updates from memory. Saved mutations remain available to the next client using the same key.

### Clearing Saved Data

To remove the saved read cache, call `clearCache()`:

```tsx
await fate.persistence!.clearCache();
```

This leaves in-memory data, queued mutations, and saved client state intact. For example, clearing cached posts keeps the bookmarks defined in your client schema.

What if someone wants to remove their account from a shared computer? Give each account and workspace its own key, like `account:42:workspace:7`. Keep your own storage keys separate from the JSON arrays fate uses as keys. To remove the saved posts, bookmarks and queued mutations together, call `erase` on the [persistence session](#persistence-state).

```tsx
await session.erase();
```

After the erase succeeds, fate disposes of the session. Drop the old client and create a new one the next time someone signs in. You still need to sign the user out and clear any data your app keeps in memory. Their posts on the server are unchanged.

If there are pending or failed edits, `erase()` refuses to delete them. Ask the user whether they want to discard those changes before calling `session.erase({ discardPending: true })`. If a write might already have succeeded on the server, both calls fail. Reconnect and check the result first.

Other tabs using the same key stop using their old sessions when they see the change or next check storage, even if someone has already signed back in. This requires a shared lock across tabs. Close tabs running versions of fate that don't support `erase` first.

#### Recovering edits after an upgrade

Change `hydrationScope` if your new data model or mutation inputs can't read the old data. fate discards incompatible saved reads. A mutation that was never sent can fail locally. If the previous version tried to send it, the queue pauses until you know what happened.

Open a compatible version of the app with the original key and scope. It can retry with the same mutation ID and recover the receipt. Until then you can't discard the mutation or erase the account.

### Other Storage Backends

To use storage other than IndexedDB, implement `PersistenceStorage`:

```ts
interface PersistenceStorage {
  deleteRanges?(ranges: {
    keys: ReadonlyArray<string>;
    prefixes: ReadonlyArray<string>;
  }): Promise<void>;
  read(key: string): Promise<unknown>;
  readMany?(keys: ReadonlyArray<string>): Promise<Array<unknown>>;
  scan(
    prefix: string,
    after?: string,
    limit?: number,
  ): Promise<Array<{ key: string; value: unknown }>>;
  writeBatch(entries: ReadonlyArray<readonly [string, unknown]>): Promise<void>;
  exclusive<T>(key: string, run: () => Promise<T>): Promise<T>;
  subscribe?(key: string, listener: () => void): () => void;
}
```

Values can be stored as JSON. `scan` returns keys in ascending order after the optional cursor, up to the limit (64 by default). `writeBatch` must commit all entries atomically; `undefined` deletes a key.

`deleteRanges` lets `erase()` skip reading the values it deletes. Remove the exact keys and all keys starting with any supplied prefix in one transaction, then notify subscribers to the exact keys. Without this method, fate scans each prefix in pages and submits one atomic `writeBatch` with all the keys.

`readMany` is optional. Return one value per input key in the same order, including `undefined` for missing keys. fate requests bounded batches; adapters without this method use bounded concurrent `read` calls. The IndexedDB adapter reads each batch in one transaction.

`exclusive` coordinates tabs or processes sharing storage. Different lock names must be independent and allow nesting. `subscribe` notifies other clients after a write commits; without it, clients check during delivery and explicit retries.

The IndexedDB adapter uses Web Locks to coordinate writes and mutation delivery across tabs. When Web Locks are unavailable, it queues operations for the same database and key within each tab. Writes still persist, but simultaneous edits from different tabs can overwrite each other.

Browser storage can be cleared or evicted, so choose another backend if your app needs stronger retention. Use refetching or [Live Views](/docs/guide/live-views.md) to receive fresh server data.

## Vue

_fate_ supports Vue through `vue-fate`, with the same views, requests, cache, and mutations as the React adapter. Request and view composables expose reactive Vue resources, with `<Suspense>` support for loading states.

### Installation

Install `vue-fate` in your Vue client:

```bash [npm]
npm add vue-fate
```

```bash [pnpm]
pnpm add vue-fate
```

```bash [yarn]
yarn add vue-fate
```

If your server lives in a separate package, install `@nkzw/fate` there as a runtime dependency too.

### Vite Plugin

Use the Vue adapter's Vite plugin in the client app:

```ts
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { fate } from 'vue-fate/vite';

export default defineConfig({
  plugins: [
    vue(),
    fate({
      module: '@your-org/server/fate.ts',
      transport: 'native',
    }),
  ],
});
```

The plugin generates `vue-fate/client`, which contains the typed `createFateClient` helper for your app. The `module` and `transport` options are the same options used by the React adapter.

### Providing the Client

Create a client with `createFateClient` and provide it with `FateClient`:

```vue
<script setup lang="ts">
import { computed, ref } from 'vue';
import { FateClient } from 'vue-fate';
import { createFateClient } from 'vue-fate/client';
import AppRoutes from './AppRoutes.vue';

const token = ref<string | null>(null);

const fate = computed(() => {
  const currentToken = token.value;
  return createFateClient({
    headers: () => ({ authorization: currentToken ? `Bearer ${currentToken}` : '' }),
    url: '/fate',
  });
});
</script>

<template>
  <FateClient :client="fate">
    <Suspense>
      <AppRoutes />
    </Suspense>
  </FateClient>
</template>
```

If the user signs out and you replace the client, you'll want the list of posts to update, too. Pass a getter like `() => request.data.value?.posts` to `useListView` so it can follow the new request. Passing `request.data.value?.posts` directly gives it the list you had at the time.

`FateClient` accepts a client, a ref, a computed value or a getter. If you call `ready()` immediately after switching clients, fate waits for Vue to update the `client` prop before returning the result.

You can also install the client as a Vue plugin:

```ts
import { createApp } from 'vue';
import { createFatePlugin } from 'vue-fate';
import { createFateClient } from 'vue-fate/client';
import App from './App.vue';

const fate = createFateClient({ url: '/fate' });

createApp(App).use(createFatePlugin(fate)).mount('#app');
```

### Defining Views

Views are plain TypeScript values and can live anywhere. In Vue apps, it is usually best to define shared views in `.ts` modules and import them from single-file components:

```ts
import type { Post, User } from '@your-org/server/views';
import { view } from 'vue-fate';

export const UserView = view<User>()({
  id: true,
  name: true,
  username: true,
});

export const PostView = view<Post>()({
  author: UserView,
  id: true,
  title: true,
});
```

### Requests

`useRequest` declares the data a route, page, or component tree needs. It returns a resource with `data`, `pending`, `error`, `ready`, `refresh`, and `dispose`:

```vue
<script setup lang="ts">
import { useListView, useRequest } from 'vue-fate';
import { PostCardView } from '../fateViews';
import PostCard from '../ui/PostCard.vue';

const request = useRequest({
  posts: {
    args: { first: 20 },
    list: PostCardView,
  },
});

await request.ready();
const [postItems, loadNext] = useListView(PostCardView, () => request.data.value?.posts);
</script>

<template>
  <PostCard v-for="{ node } in postItems" :key="node.id" :post="node" />
  <button v-if="loadNext" @click="loadNext()">Load more</button>
</template>
```

Awaiting `ready()` in `<script setup>` participates in Vue Suspense. The getter passed to `useListView` keeps the list in sync when the request result changes. To render loading and error states yourself, read the resource’s `pending` and `error` refs without awaiting `ready()`.

### Refreshing Requests

Use `useRefetch` to refresh data from a button or event handler:

```vue
<script setup lang="ts">
import { useRefetch } from 'vue-fate';
import { UserView } from '../fateViews';

const refresh = useRefetch({ viewer: { view: UserView } });
</script>

<template>
  <button @click="refresh().catch(reportError)">Refresh profile</button>
</template>
```

The composable waits until you call `refresh()` to fetch from the network. Existing data stays visible, and request and view resources update when the result arrives. Handle failures in the event handler; `reportError` above represents your application's error handler.

Requests and options can be refs or getters. Each call uses their current values. The optional second argument accepts `persist`, `timeout`, and `signal`; see [Timeouts and Cancellation](/docs/guide/requests.md#timeouts-and-cancellation).

### Views in Components

Use `useView` to read a `ViewRef` from the normalized cache and subscribe to updates for the selected fields:

```vue
<script setup lang="ts">
import type { ViewRef } from 'vue-fate';
import { useView } from 'vue-fate';
import { PostCardView, UserView } from '../fateViews';
import UserCard from './UserCard.vue';

const props = defineProps<{
  post: ViewRef<'Post'>;
}>();

const post = useView(PostCardView, () => props.post);
const author = useView(UserView, () => post.value?.author ?? null);
</script>

<template>
  <article v-if="post">
    <h2>{{ post.title }}</h2>
    <UserCard v-if="author" :user="author" />
  </article>
</template>
```

Pass reactive props through a getter so fate tracks prop changes. In script, resources are refs and need `.value`. In templates, Vue unwraps them automatically.

### Resolving Arrays of Refs

Use `useViews` when one component needs selected data from an array of refs, for example to filter or sort before rendering:

```vue
<script setup lang="ts">
import { computed } from 'vue';
import { useViews, type ViewRef } from 'vue-fate';
import { PostCardView } from '../fateViews';

const props = defineProps<{ posts: ReadonlyArray<ViewRef<'Post'>> }>();
const posts = useViews(PostCardView, () => props.posts);
const sorted = computed(() => [...posts.value].sort((a, b) => a.title.localeCompare(b.title)));

await posts.ready();
</script>

<template>
  <h2 v-for="post in sorted" :key="post.id">{{ post.title }}</h2>
</template>
```

Pass a plain array, ref, or getter, as you would with `useView`. The result follows the input order and updates when the refs or their selected fields change. Deferred refs are supported, and `null` or `undefined` entries keep their values in the result.

Await `ready()` to use Vue Suspense, or render the resource's pending and error states yourself.

### Lists and Live Views

`useListView` subscribes to a connection returned from `useRequest` or from a nested view field:

```ts
const [comments, loadNextCommentPage] = useListView(CommentView, () => post.value?.comments);
```

Items and pagination helpers are refs. A missing connection returns undefined items and null pagination helpers. Use `comments.value ?? []` to treat missing comments as an empty list.

`useLiveView` and `useLiveListView` have the same resource shape as `useView` and `useListView`, but they also subscribe to server-pushed updates when the selected transport supports live views:

```ts
const post = useLiveView(PostCardView, () => props.post);
const [comments] = useLiveListView(CommentView, () => post.value?.comments);
```

When you open a post, Vue starts listening for changes as soon as the component mounts. It stops when the component unmounts. Rendering the post on the server doesn't open a connection.

If you use a live view outside a component, create it in an `effectScope()` with access to the app's injections. In the browser, it subscribes immediately. Call `scope.stop()` to stop all the subscriptions in that scope, or `dispose()` to stop just one.

### Mutations

Use `useFateClient` to access generated mutations:

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { useFateClient } from 'vue-fate';

const props = defineProps<{
  post: { id: string; likes: number };
}>();

const fate = useFateClient();
const pending = ref(false);
const error = ref<unknown>(null);

const like = async () => {
  pending.value = true;
  error.value = null;

  try {
    const result = await fate.mutations.post.like({
      input: { id: props.post.id },
      optimistic: { likes: props.post.likes + 1 },
    });
    error.value = result.error ?? null;
  } catch (caughtError) {
    error.value = caughtError;
  } finally {
    pending.value = false;
  }
};
</script>

<template>
  <button :disabled="pending" @click="like">Like</button>
  <p v-if="error">Could not like this post.</p>
</template>
```

Expected mutation errors are returned in `result.error`; unexpected failures reject the promise. See [Action & Mutation Error Handling](/docs/guide/actions.md#action--mutation-error-handling).

Use Vue refs or your application state library to track pending and error state. The mutation options work the same way in both frameworks, including `optimistic`, `insert`, `remove`, `invalidate`, and `view`. See [Mutations](/docs/guide/actions.md#mutations).

### API Differences from React

Views, requests, caching, and mutations work the same way in both adapters. Vue composables return reactive resources; await `ready()` to use Suspense, or read their pending and error state. For mutations, use `fate.mutations` and Vue refs for local state instead of React Actions.

## Devtools

Why does opening a post send another request when we just loaded the feed? You can inspect the post and see which fields you've already loaded in the fate panel in [Vite DevTools](https://devtools.vite.dev/).

<p align="center">
  <img alt="The fate devtools panel in Vite DevTools" src="/public/devtools.png#gh-light-mode-only" width="100%">
  <img alt="The fate devtools panel in Vite DevTools" src="/public/devtools-dark.png#gh-dark-mode-only" width="100%">
</p>

### Following a request

Open the feed in your app and select **Requests**. Find the request for `posts`. You can see its arguments, the fields you selected and how many components are using the request.

Let's say `PostView` selects `title`, but the detail page also displays `content`.

1. Open **Cache** and find a `Post` by its ID. Check whether `content` is missing or marked stale. You can also follow a reference to the author or see which lists contain this post.
2. Open the post in your app. In **Network**, look at the fields fate requested, how long it took and what the server returned. You'll also see mutations, subscriptions and any errors.
3. Go back to **Cache**. You should now see `content` on the same post. You can log the record to the browser console as `$fate`, invalidate it or remove it to try the request again.

To follow an optimistic update, click “Like” and open **Changes**. To see which posts you loaded when you clicked “Load more”, open **Lists** and check the items and cursors. You can also run garbage collection from the panel.

### Installation

Install the devtools and Vite DevTools as development dependencies of your client:

```bash [npm]
npm add -D @nkzw/fate-devtools @vitejs/devtools
```

```bash [pnpm]
pnpm add -D @nkzw/fate-devtools @vitejs/devtools
```

```bash [yarn]
yarn add -D @nkzw/fate-devtools @vitejs/devtools
```

### Vite Plugin

Enable Vite DevTools and add the devtools plugin to your Vite config:

```ts
import { fateDevtools } from '@nkzw/fate-devtools/vite';
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  devtools: { apply: 'serve' },
  plugins: [
    fate({
      module: '@your-org/server/trpc/router.ts',
    }),
    fateDevtools(),
  ],
});
```

The plugin only runs during development. It adds a _fate_ entry to the Vite DevTools dock and serves the panel at `/__fate-devtools/`. You can also open that URL in its own tab, which is handy when you don't use Vite DevTools or want the panel on a second screen.

### Connecting a Client

With React, render `<FateDevtools />` inside your `<FateClient>`. It connects the client from context and renders nothing:

```tsx
import { FateDevtools } from '@nkzw/fate-devtools/react';
import { FateClient } from 'react-fate';

export function App() {
  return (
    <FateClient client={fate}>
      {import.meta.env.DEV && <FateDevtools />}
      <Root />
    </FateClient>
  );
}
```

For Vue or other setups, call `connectFateDevtools` with your client. It returns a function that disconnects the client again:

```ts
import { connectFateDevtools } from '@nkzw/fate-devtools';

if (import.meta.env.DEV) {
  connectFateDevtools(fate);
}
```

Guard the devtools with `import.meta.env.DEV` so they are not included in production builds. If your app creates more than one client, pass a `name` to tell them apart in the panel:

```tsx
<FateDevtools name="admin" />
```

### Server-Rendered Apps

Vite DevTools adds its dock to pages through Vite's HTML transform. Frameworks that render HTML on the server, such as [Void](/docs/integrations/void.md), don't run that transform, so load the dock yourself in development:

```ts
if (import.meta.env.DEV && typeof document !== 'undefined') {
  const script = document.createElement('script');
  script.type = 'module';
  script.src = '/__devtools/embedded.js';
  document.head.append(script);
}
```

The first time you open Vite DevTools in a browser, it asks you to authorize that browser with a code printed in your terminal.

### How It Works

Open the app and the panel in separate tabs on the same origin. You'll see the same updates as you would in the Vite DevTools dock. Use the picker in the toolbar to switch between open pages and clients.

When you connect a client, the devtools listen for cache changes and wrap the transport to record network activity. They send updates over a [`BroadcastChannel`](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel) only while a panel is open. Disconnecting restores the original transport.

## GraphQL Integration

If your backend already exposes GraphQL, you can use it with fate. Define views and call requests and mutations as usual; fate builds the GraphQL operations for you.

### Template

Create a client for an existing GraphQL server with:

```bash
vp create fate -- --template graphql-client
```

Create a full GraphQL + Prisma example app with:

```bash
vp create fate -- --template graphql
```

Both templates include `src/fate/graphql.ts`, where you map your schema's queries and mutations to fate.

If your app runs at `https://example.com`, set `CLIENT_DOMAIN=https://example.com` in the full-stack starter. Hono checks which sites can send requests with credentials and checks browser form submissions, including uploads, for CSRF. Leave [Yoga CORS](https://the-guild.dev/graphql/yoga-server/docs/features/cors) disabled so both routes use the same rules. When adding an origin in `server/src/lib/origins.ts`, test both `/graphql` and `/graphql/stream`.

### GraphQL Schema Shape

The GraphQL transport expects a schema with Relay-style object identity and pagination:

- Entity objects include `id` and `__typename`.
- Object fetches use `nodes(ids:)` by default, or configured per-type query fields.
- List fields return Relay connections with `edges`, `cursor`, `node`, and `pageInfo`.
- Root queries and mutations that use a fate view return objects of the selected type.

For example, a `Post` list can be exposed as a normal GraphQL connection:

```graphql
type Query {
  posts(first: Int, after: String): PostConnection!
  viewer: User
  nodes(ids: [ID!]!): [Node]!
}

type PostConnection {
  edges: [PostEdge!]!
  pageInfo: PageInfo!
}
```

If your schema uses different root field names, keep the fate names you want on the client and map them with `fateGraphQL.roots`.

### Mapping Your Schema

Create `src/fate/graphql.ts` with your server's schema and the queries and mutations you want to use:

```tsx
import { readFileSync } from 'node:fs';

export const fateGraphQL = {
  schema: readFileSync(new URL('./schema.graphql', import.meta.url), 'utf8'),
  roots: { posts: {}, viewer: {} },
  mutations: {
    'post.like': { entity: 'Post', field: 'postLike' },
  },
} as const;
```

The `schema` option accepts schema definition language (SDL) text or a `GraphQLSchema` object. Install `graphql` in the package that generates the client when using SDL.

What if your schema calls the signed-in user `currentUser`? Set `viewer: { field: 'currentUser' }` under `roots`. Your components can keep using `viewer`. fate gets the types for records, query arguments, mutation inputs and results from your schema.

Generate the client from a public schema. Although TypeScript removes the types when you build the app, names of types, fields, arguments and enum values can still appear in the JavaScript you send to the browser. Leaving a query out of `roots` doesn't make it private. Check access on the server.

You can also define a mapping manually with [data views](/docs/integrations/server.md#data-views) and a `Root` export.

### Vite Plugin

Configure the fate Vite plugin with the GraphQL transport and point it at the mapping module:

```tsx [React]
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    fate({
      module: './src/fate/graphql.ts',
      transport: 'graphql',
    }),
  ],
});
```

```ts [Vue]
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { fate } from 'vue-fate/vite';

export default defineConfig({
  plugins: [
    vue(),
    fate({
      module: './src/fate/graphql.ts',
      transport: 'graphql',
    }),
  ],
});
```

The plugin generates a typed `createFateClient` helper from your schema and GraphQL mapping. It also watches the mapping module and the files it imports during development.

### Generated Types

With a schema configured, `.fate/client.generated.ts` includes schema types. Use its `GraphQLEntities` types when defining client views:

```tsx
import { view } from 'react-fate';
import type { GraphQLEntities } from '../../.fate/client.generated.ts';

type User = GraphQLEntities['User'];

const UserCardView = view<User>()({
  name: true,
  username: true,
});
```

These types describe the fields you can select. Your view exposes only the fields it selects. Normalized connections appear as node arrays for composing views. Use `GraphQLTypes` for the original schema shapes or `GraphQLResponses` for response types with fate's `{ items, pagination }` connections.

Custom scalars default to `unknown`. Set `fateGraphQL.scalars` to describe their TypeScript types, for example `{ DateTime: 'string' }`. Use `{ input: 'string', output: 'string' }` when specifying each side separately. These mappings change types; they do not convert returned values.

Use `import type` for generated types. After updating the schema, run `fate generate` to refresh them.

### Views on Unions and Interfaces

Let's say our `search` connection returns a `SearchResult` union of `Post` and `User`. We can compose `PostView` and `UserView` into a single view using `viewFor`.

```tsx
import { viewFor, useRequest, view } from 'react-fate';
import type { GraphQLEntities } from '../../.fate/client.generated.ts';
import { PostCard, PostView } from './PostCard.tsx';
import { UserCard, UserView } from './UserCard.tsx';

const SearchResultView = view<GraphQLEntities['SearchResult']>()({
  ...viewFor('Post', PostView),
  ...viewFor('User', UserView),
});

export function Search({ query }: { query: string }) {
  const { search } = useRequest({ search: { args: { query }, list: SearchResultView } });

  return search.map((result) => {
    const key = `${result.__typename}:${result.id}`;

    switch (result.__typename) {
      case 'Post':
        return <PostCard key={key} post={result} />;
      case 'User':
        return <UserCard key={key} user={result} />;
    }
    return null;
  });
}
```

fate fetches the fields from `PostView` for posts and from `UserView` for users. Checking `__typename` gives each card a ref of the right type to resolve with `useView`. The same composition works for interfaces. For a root query or a connection, each concrete type needs an `id` so fate can identify its objects in the cache.

#### Unions with members that have no ID

What if a comment's `parent` field returns either a `Post` or an `Unavailable` object with a `reason` and no `id`? Compose both views the same way.

```tsx
const UnavailableView = view<GraphQLEntities['Unavailable']>()({ reason: true });

const CommentView = view<GraphQLEntities['Comment']>()({
  parent: {
    ...viewFor('Post', PostView),
    ...viewFor('Unavailable', UnavailableView),
  },
});
```

For mixed unions and interfaces, fate shares members with a required `ID!`, `String!`, `Int!` or `Float!` identifier. If the ID is nullable, uses a custom scalar or requires arguments, the member stays inline.

When `comment.parent.__typename` is `'Post'`, `comment.parent` is a ref for `PostCard`. fate shares that post with every other view, so editing its title updates the comment too. An `Unavailable` parent has no ref. Read `comment.parent.reason` directly. Select these fields up front because `defer()` needs an entity ID to fetch them later.

### Creating a Client

Create the client with your GraphQL endpoint and provide it through the `FateClient` provider:

```tsx [React]
import { FateClient } from 'react-fate';
import { createFateClient } from 'react-fate/client';

const fate = createFateClient({
  headers: () => ({
    authorization: `Bearer ${token}`,
  }),
  url: 'https://api.example.com/graphql',
});

export function App() {
  return <FateClient client={fate}>{/* Components go here */}</FateClient>;
}
```

```vue [Vue]
<script setup lang="ts">
import { FateClient } from 'vue-fate';
import { createFateClient } from 'vue-fate/client';
import AppRoutes from './AppRoutes.vue';

const fate = createFateClient({
  headers: () => ({
    authorization: `Bearer ${token}`,
  }),
  url: 'https://api.example.com/graphql',
});
</script>

<template>
  <FateClient :client="fate">
    <AppRoutes />
  </FateClient>
</template>
```

Use `fetch` when you need to customize credentials or reuse an application fetch wrapper:

```tsx
const fate = createFateClient({
  fetch: (input, init) =>
    fetch(input, {
      ...init,
      credentials: 'include',
    }),
  url: `${env('SERVER_URL')}/graphql`,
});
```

Queries made together are batched into one GraphQL operation. Mutations run separately and are not retried unless you configure [Persistence](/docs/guide/persistence.md).

[Deferred fields](/docs/guide/deferred-views.md) load when a component reads them. These follow-up reads can share a [streaming batch](#streaming-batched-reads).

### Streaming Batched Reads

For a server that supports GraphQL `@defer` and the `v0.2` incremental delivery protocol, enable streaming when creating your client:

```tsx
const fate = createFateClient({
  streaming: true,
  url: 'https://api.example.com/graphql',
});
```

Reads still share one HTTP request. Each read is wrapped in its own labeled `@defer` fragment and resolves when that operation's complete result arrives. Separate requests under separate Suspense boundaries can render independently, while one request continues to wait for all the data it declares.

Try calling `useRequest` in two components, one for the posts and one for the current user. Wrap each in its own `Suspense` boundary. If the posts take longer, you'll see the user first. Make sure your proxy forwards each part of the response as it arrives. Streaming is off by default.

fate requests `multipart/mixed;incrementalSpec=v0.2` and also accepts a complete JSON response. Mutations still use JSON. If the server leaves `incrementalSpec` off a multipart response, fate retries the reads once as an ordinary query before showing any results. An unsupported version or an invalid stream raises an error.

With GraphQL Yoga, install `@graphql-yoga/plugin-defer-stream` and add `useDeferStream()` to the server's plugins. Keep client timeouts and error boundaries in place: completed reads remain available if another operation fails or the connection ends, while unfinished reads reject. Canceling one read keeps the connection alive for its siblings; the connection is released when no reads still need it.

This mode delivers complete operation results through the existing normalized cache. Field-level patches and item-by-item `@stream` updates are not supported. Existing fate `defer()` selections remain lazy identity-based follow-up reads, which can themselves share a streaming batch.

### Refetch Fields

For servers without `nodes(ids:)`, configure a query field for each refetchable entity type:

```tsx
export const fateGraphQL = {
  byId: {
    Game: { field: 'fetch__Game' },
    User: { field: 'fetch__User', idArg: 'id' },
  },
  nodes: false,
  // Keep your schema, roots, and mutations here.
} as const;
```

`idArg` defaults to `id`. Each query must return one entity of the configured type and accept its ID. Other required arguments need defaults. With `nodes: false`, every type fetched by ID needs a mapping.

Choose lookup fields with the authorization rules your app needs. These fields are also used to load deferred fields and additional pages of nested lists.

#### Refetching Through Existing Queries

If your API fetches users by username instead of ID, configure fate to use that query when refreshing a user:

```tsx
export const fateGraphQL = {
  schema,
  nodes: false,
  roots: {
    user: {},
  },
  refetch: {
    User: {
      root: 'user',
      args: { username: { field: 'username' } },
    },
  },
} as const;
```

Here `user` maps to `Query.user(username:)`. fate selects `username` automatically and uses its confirmed value for later reads, deferred fields, and pagination. Components only see it if their view selects it.

The user must have been fetched before fate can look it up by username. If the username changes elsewhere, refresh a parent or viewer query to get the new value.

Use `{ field: 'username' }` to read a scalar field, `{ value: 'public' }` for a constant, or `{ object: { ... } }` for a nested input object:

```tsx
args: {
  input: {
    object: {
      tenant: { value: 'public' },
      username: { field: 'username' },
    },
  },
}
```

You can check these arguments with `RefetchArguments<User, GraphQLFieldArguments['Query']['user']>` from `@nkzw/fate`. The query must return a single entity of the configured type.

### Object IDs

Let's say a post has a byline without an ID, but its author is a `User` with an ID. We can select `byline: { author: UserView }` in `PostView`. fate keeps the byline on the post and shares the author with other views. When the author changes their name, the byline updates too.

The transport converts between fate entity IDs and GraphQL node IDs. By default, it sends IDs as `${type}-${id}` and strips that prefix from returned IDs. Override this if your schema uses Relay global IDs, raw database IDs, or another encoding:

```tsx
const fate = createFateClient({
  decodeNodeId: (type, id) => {
    const [nodeType, nodeId] = atob(String(id)).split(':');
    if (nodeType !== type) {
      throw new Error(`Expected a ${type} node id.`);
    }
    return nodeId;
  },
  encodeNodeId: (type, id) => btoa(`${type}:${id}`),
  url: '/graphql',
});
```

If your GraphQL API already accepts and returns the same IDs you use in the app, return `id` from both functions.

### Requests and Arguments

Client code keeps using `useRequest` with the same shape as the other transports:

```tsx
const { posts, viewer } = useRequest({
  posts: {
    args: { first: 10 },
    list: PostView,
  },
  viewer: { view: UserView },
});
```

Let's load the first ten posts with three comments each. The number of posts goes on the request. The number of comments goes on `comments` in the view.

```tsx
const PostWithCommentsView = view<Post>()({
  comments: { args: { first: 3 }, items: { node: CommentView } },
  id: true,
});

const { posts } = useRequest({
  posts: { args: { first: 10 }, list: PostWithCommentsView },
});
```

This produces a root `posts(first: 10)` field and a nested `comments(first: 3)` field in the generated GraphQL selection.

#### Reading Counts and Edge Fields

Let's show the total number of comments next to each post. Our schema exposes `totalCount` on `CommentConnection` and `isPinned` on each `CommentEdge`. We still want to paginate through `comments` on the post page.

In `src/fate/graphql.ts`, add a second name for `Post.comments` to `fateGraphQL.types` and regenerate the client.

```tsx
types: [
  {
    type: 'Post',
    fields: {
      commentPage: { field: 'comments', embedded: true },
    },
  },
],
```

Choose a new name on a concrete type. fate checks the mapping against your schema and gives `commentPage` the same arguments as `comments`. To display just the count, select `commentPage: { totalCount: true }`. The query won't ask for any edges.

For a preview, we can select the first three comments and show which ones are pinned.

```tsx
import { view } from 'react-fate';
import type { GraphQLEntities } from '../../.fate/client.generated.ts';

const PostPreviewView = view<GraphQLEntities['Post']>()({
  title: true,
  commentPage: {
    args: { first: 3 },
    totalCount: true,
    edges: { isPinned: true, node: { text: true } },
    pageInfo: { hasNextPage: true },
  },
});
```

Read `post.commentPage.edges` directly. Each entry keeps its own `isPinned` value, even if the same comment appears twice. Select node fields inline. If you need another connection within the page, give it its own embedded mapping.

The page is a snapshot, so editing a comment elsewhere won't update this preview. Refetch the post to refresh it. When several components display the same page, share their selection. A new array of edges replaces the previous one.

Keep using `comments` with `items: { node: CommentView }` for shared records and automatic pagination. Selecting both shapes sends one GraphQL operation and runs the `comments` resolver twice. If you just need a count and a preview, combine them in one `commentPage` selection as above. Use separate aliases only for different arguments.

For a connection on `Query`, add `postStats: { field: 'posts', embedded: true }` to `fateGraphQL.roots`. If `PostConnection` exposes `totalCount`, you can read it with `useRequest({ postStats: { value: { totalCount: true } } })`.

#### Requesting Scalars

Let's say the schema defines `today: Date!` with a custom `Date` scalar. Add `today: { embedded: true, type: 'Date' }` to `fateGraphQL.roots`, then use `value: true` to request it.

```tsx
const { today } = useRequest({ today: { value: true } });
```

fate returns the value as sent by the server. This also applies to custom scalars that contain objects or arrays, such as `JSON`.

### Mutations

Map fate mutation names to GraphQL mutation fields:

```tsx
export const fateGraphQL = {
  schema,
  mutations: {
    'post.like': { entity: 'Post', field: 'postLike' },
  },
  roots: {
    posts: { field: 'posts' },
  },
} as const;
```

By default, the input is sent as an `input` argument:

```graphql
mutation {
  postLike(input: { id: "12" }) {
    id
    likes
  }
}
```

Use `inputArg` when your schema uses a different argument name, or `inputArg: false` when the input object should be spread into field arguments:

```tsx
export const fateGraphQL = {
  schema,
  mutations: {
    'post.like': { entity: 'Post', field: 'likePost', inputArg: 'payload' },
    'user.follow': { entity: 'User', field: 'followUser', inputArg: false },
  },
} as const;
```

Call mutations through `fate.mutations`, as described in the [Actions Guide](/docs/guide/actions.md). Pass a view to select fields from the result:

```tsx
const { result } = await fate.mutations.post.like({
  input: { id: post.id },
  view: PostView,
});

if (result) {
  console.log(result.title);
}
```

Without a selection, entity results expose only identity fields. For React Actions, use [`.with()`](/docs/guide/actions.md#selecting-a-view-with-actions) to select additional fields.

For mappings without a schema, use `graphqlMutation` from `@nkzw/fate` to declare mutation types manually.

#### Reading a Post from a Mutation Payload

What if `postLike` returns a `PostLikePayload` with a `post` field? Import `graphqlValueMutation` from `@nkzw/fate` and change the `'post.like'` mapping in `src/fate/graphql.ts` to `graphqlValueMutation({ field: 'postLike', type: 'PostLikePayload' })`. Regenerate the client and select the fields you want from the post.

```tsx
const { result } = await fate.mutations.post.like({
  input: { id: post.id },
  select: { post: { likes: true } },
});
```

We can read the new count from `result?.post?.likes`. fate also updates any open `PostView` that displays the count for this post. The payload itself doesn't need an ID. The same applies when the mutation returns a union such as `Post | PostLockedError`.

### Live Views

GraphQL live views use [GraphQL SSE](https://github.com/enisdenjo/graphql-sse). Install `graphql-sse` in the client package and leave `live` enabled, or pass `live: false` when your schema does not support subscriptions.

```tsx
const fate = createFateClient({
  live: {
    url: 'https://api.example.com/graphql/stream',
  },
  url: 'https://api.example.com/graphql',
});
```

The default subscription fields are `fateLiveNode` for `useLiveView` and `fateLiveConnection` for `useLiveListView`. Rename them with `entityField` and `connectionField`:

```tsx
const fate = createFateClient({
  live: {
    connectionField: 'liveConnection',
    entityField: 'liveNode',
    url: '/graphql/stream',
  },
  url: '/graphql',
});
```

Your server must implement these subscription fields. See the [GraphQL subscription example](https://github.com/nkzw-tech/fate/blob/main/example/server-graphql/src/graphql/live.tsx) for their event shapes and resolvers. For servers without these subscriptions, set `live: false`.

If you lose your connection while reading a post, fate opens one new stream for all the views you're using. As each subscription resumes, fate fetches the post or the pages of comments you've loaded. It applies updates that arrive during the fetch afterward. You get the current comments without having to replay every edit.

If you complete a subscription while the component is still mounted, fate tries to reconnect. To stop updates permanently, send a GraphQL error with `extensions.code` set to `FORBIDDEN` or `NOT_FOUND` before completing the subscription.

#### Who can follow a post?

The GraphQL server decides how long each subscription stays open. If you check the viewer when they connect, end their subscription when the session expires or they lose access. The native `live.session` option doesn't apply here.

The starter assumes everyone can know which posts changed. It publishes IDs and the names of changed fields, then loads each post with the subscriber's permissions. For private posts, check access before subscribing to a post or list, too. Even a deletion or an instruction to refresh a list can reveal information. Keep private values out of cursors and shared error messages.

For a list with several entity types, fate subscribes to membership events with an empty `select`. Return an event with `type: 'invalidate'` when membership changes. fate reruns the list query with the original arguments and view selection.

### Existing Servers

Your GraphQL server continues to handle authorization, validation, pagination, and mutation side effects. You don't need fate's server or ORM adapters.

### Schema-Aware Arguments

With a schema configured, fate checks arguments and sends them as typed GraphQL variables, including enum values. Required arguments and server defaults follow the schema; omitting a value is different from passing `null`.

Use valid SDL, including definitions for any custom directives. You can also pass a `GraphQLSchema` object.

Generation also exports `GraphQLInputs` and `GraphQLFieldArguments` from `.fate/client.generated.ts`. Use these types to check arguments inside reusable views:

```tsx
import type { GraphQLFieldArguments } from '../.fate/client.generated.ts';

const stateArgs = {
  biome: 'Grassland',
} satisfies GraphQLFieldArguments['Map']['state'];

const MapView = view<Map>()({
  id: true,
  state: { args: stateArgs },
});
```

### Errors and Partial Results

Query failures throw `GraphQLRequestError`, available from `react-fate` and `vue-fate`. You can inspect its `errors`, `path`, `extensions`, and HTTP `status`. Partial data is available as `error.data`, but isn't written to the cache.

Actions and mutations follow the [action error policy](/docs/guide/actions.md#action--mutation-error-handling). Expected failures such as validation errors return `{ error, result: undefined }`, and optimistic changes roll back:

```tsx
import { GraphQLRequestError } from 'react-fate';

const { error } = await fate.mutations.post.like({ input: { id: post.id } });

if (error instanceof GraphQLRequestError && error.extensions?.code === 'BAD_USER_INPUT') {
  // Show a validation message next to the form.
}
```

Use standard `extensions.code` values such as `BAD_USER_INPUT` and `CONFLICT`, or numeric `extensions.http.status` values, to identify expected errors. Authentication, authorization, server, and network failures throw.

The HTTP status may still be `200` when GraphQL reports an error. For retry behavior with saved mutations, see [Persistence](/docs/guide/persistence.md#trpc-graphql-and-custom-transports).

## Server Integration

Now that we have defined our client views, let's connect them to a backend. fate supports three approaches:

- Native HTTP with any Fetch-compatible server.
- tRPC for an existing tRPC backend.
- [GraphQL](/docs/integrations/graphql.md) for an existing GraphQL API.

The Prisma and Drizzle adapters turn your server data views into database queries. Both work with native HTTP and tRPC.

### Conventions & Object Identity

fate expects that data is served by a backend that follows these conventions:

- A `byId` query for each data type to fetch individual objects by their unique identifier (`id`).
- A `list` query for fetching lists of objects with support for pagination.

Each object needs an ID and a type name (`__typename`, such as `Post` or `User`). fate uses them to share the object between views in the client cache.

> [!NOTE]
> You can adopt _fate_ incrementally in an existing tRPC codebase without changing your existing schema by adding these queries alongside your existing procedures.

### Data Views

Since clients can send arbitrary selection objects to the server, we need to implement a way to translate these selection objects into database queries without exposing raw database queries and private data to the client. On the client, we define views to select fields on each type. We can do the same on the server using fate data views and the `dataView` function from `@nkzw/fate/server`.

Create a `views.ts` file next to your server entry that exports the data views for each type. The same data view shape works with both Prisma model types and Drizzle row types:

```tsx [Prisma]
import { dataView, type Entity } from '@nkzw/fate/server';
import type { User as PrismaUser } from '../prisma/prisma-client/client.ts';

export const userDataView = dataView<PrismaUser>('User')({
  id: true,
  name: true,
  username: true,
});

export type User = Entity<typeof userDataView, 'User'>;
```

```tsx [Drizzle]
import { dataView, type Entity } from '@nkzw/fate/server';
import type { UserRow } from '../drizzle/schema.ts';

export const userDataView = dataView<UserRow>('User')({
  id: true,
  name: true,
  username: true,
});

export type User = Entity<typeof userDataView, 'User'>;
```

Now that we apply `userDataView` to the `byId` query, the server limits the selection to the fields defined in the data view, keeping private fields hidden from the client, and providing type safety for client views:

```tsx
const UserData = view<User>()({
  // Type-error + ignored during runtime.
  password: true,
});
```

### Data View Composition

Similar to client-side views, data views can be composed of other data views:

```tsx
export const postDataView = dataView<PostItem>('Post')({
  author: userDataView,
  content: true,
  id: true,
  title: true,
});
```

### Data View Lists

Use the `list` helper to define list fields:

```tsx
import { list } from '@nkzw/fate/server';

export const commentDataView = dataView<CommentItem>('Comment')({
  content: true,
  id: true,
});

export const postDataView = dataView<PostItem>('Post')({
  author: userDataView,
  comments: list(commentDataView, { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
});
```

We can define extra root-level lists and queries by exporting a `Root` object from our `views.ts` file using the same view syntax as everywhere else:

```tsx
export const Root = {
  categories: list(categoryDataView, { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
  commentSearch: {
    procedure: 'search',
    view: list(commentDataView, { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
  },
  events: list(eventDataView, { orderBy: [{ startAt: 'asc' }, { id: 'asc' }] }),
  posts: list(postDataView, { orderBy: { createdAt: 'desc', id: 'desc' } }),
  viewer: userDataView,
};
```

Use `list(...)` for a list resolver and a plain data view for a standard query. In the native protocol, the root key is the operation name used by the client. In the tRPC adapter, `procedure` can point that root at a specific router procedure.

If you pass `after` or `before` without a page size, fate requests 20 items. This works for nested Prisma and Drizzle lists, too. The adapter reads one more row to find out if there's another page.

Each `list(...)` can have its own ordering. For example, the feed can show newest posts first while comments use oldest first. Without `orderBy`, fate sorts by `id asc`. It also adds `id asc` as a tie-breaker when your ordering doesn't include `id`. Use an array when ordering by several fields.

For the above `Root` definitions, you can make the following requests using `useRequest`:

```tsx
const query = 'Apple';

const { posts, categories, viewer } = useRequest({
  // Explicit Root queries:
  categories: { list: categoryView },
  commentSearch: { args: { query }, list: commentView },
  events: { list: eventView },
  posts: { list: postView },
  viewer: { view: userView },

  // Queries by id, if those entities have a `byId` query defined:
  post: { id: '12', view: postView },
  comment: { ids: ['6', '7'], view: commentView },
});
```

#### Views that refer to each other

Let's give each category a parent and a list of children. In `views.ts`, use getters for both fields so fate reads them after `categoryDataView` exists.

```ts
import { dataView, list, type DefinedDataView, type Entity } from '@nkzw/fate/server';

type CategoryItem = {
  children?: Array<CategoryItem>;
  id: string;
  name: string;
  parent?: CategoryItem | null;
};
type CategoryView = DefinedDataView<CategoryItem, { id: true }>;

export const categoryDataView = dataView<CategoryItem>('Category')({
  get children(): CategoryView {
    return list(categoryDataView, { orderBy: { name: 'asc' } });
  },
  id: true,
  name: true,
  get parent(): CategoryView {
    return categoryDataView;
  },
});

export type Category = Entity<
  typeof categoryDataView,
  'Category',
  { children: Array<Category>; parent: Category | null }
>;
```

Give the getters a return type so TypeScript can infer the other fields on `categoryDataView`. The last argument to `Entity` gives the parent and each child the full `Category` type. A client view can now select `parent: { parent: { name: true } }` to show the grandparent's name.

When two views refer to each other, only the first one needs a getter for the view you define later.

#### Lists with Several Types

Let's add a `search` list that returns both posts and users. Pass a data view for each type to `list`, along with a query that finds the results for each page. The data view keys match the type names, and each view selects `id`. The `typeName` gives the combined type its own name in the generated client.

Mixed-list membership grants access through the list query. Register an authorized standalone read for members that need direct by-ID lookups, including deferred reads.

```tsx
import { list } from '@nkzw/fate/server';

export const Root = {
  search: list(
    { Post: postDataView, User: userDataView },
    {
      query: querySearch,
      typeName: 'SearchResult',
    },
  ),
};
```

Your `querySearch` function receives `args`, `ctx`, `cursor`, `direction`, and `take`. Return up to `take` entries in display order, starting after the cursor for forward pagination or ending before it for backward pagination. Each entry has a `__typename`, a string `id`, and a unique nonempty string `cursor`. Include each `(__typename, id)` pair once across the results. `take` includes one extra entry so fate can tell whether there's another page. fate fetches the selected fields in batches for each type and applies the permissions from its data view.

For native HTTP, pass `Root` to `createFateServer`. For tRPC, use `fate.procedures` and register the router as `searchResult` in `appRouter`.

```tsx
const searchResultRouter = router(fate.procedures({ view: Root.search }));
```

To use a different router name, set `router` on the entry in `Root`, for example `search: { router: 'search', view: searchList }`. On the client, use [`viewFor` to compose the views](/docs/integrations/graphql.md#views-on-unions-and-interfaces) for the search results.

Live membership events refresh mixed lists through the same scoped query. This applies the subscriber’s access rules and reloads the fields selected by each view.

#### Custom lists on a record

Let's say anyone can look up a user's profile, but only you can see your open threads. We'd like to request `viewer.threads` without looking up our own user ID first. Use `queryByOwner` when you need to decide which items belong in a list or how to sort them yourself.

```tsx
import { dataView, list } from '@nkzw/fate/server';

const members = { Thread: threadDataView };

export const userDataView = dataView<User>('User')({
  id: true,
  threads: list<typeof members, AppContext>(members, {
    typeName: 'ThreadItem',
    async queryByOwner({ ctx, cursor, direction, ownerIds, take }) {
      // A public User record can still have private threads.
      if (!ownerIds.includes(ctx.userId)) {
        return new Map();
      }

      const rows = await findOpenThreads(ctx.userId, { cursor, direction, take });
      const entries = rows.map(({ cursor, id }) => ({
        __typename: 'Thread' as const,
        cursor,
        id: String(id),
      }));
      return new Map([[ctx.userId, entries]]);
    },
  }),
});
```

In this example, `ownerIds` contains the IDs of the users whose threads we're loading. We only look up threads for the signed-in user. Anyone we leave out of the map gets an empty list.

fate calls `queryByOwner` once for each selected list field with the distinct IDs as strings, the field's `args` and the same pagination arguments for each user. If you can read several users' lists, fetch them together and return the entries for each user in display order. Apply `take` **to each user**, including the extra row that tells fate whether there's another page.

fate groups the visible entries by type and loads them through the registered sources. Implement `byIds` on a custom source to load several threads at once.

Now we can define `viewer`. Pass the entire `input` along so the source gets the pagination arguments and can handle field errors.

```tsx
import type { SourceInput } from '@nkzw/fate/server';

const viewer = {
  type: 'User',
  resolve: ({ ctx, input }: { ctx: AppContext; input: SourceInput }) =>
    sources.resolveById({ ctx, id: ctx.userId, input, view: userDataView }),
};
```

When you load the next page or refresh the list, fate looks up the user by ID. Check access in `queryByOwner` every time. With tRPC, register a by-ID procedure for the user.

When someone closes a thread, call `live.connection('User.threads', { id: userId }).invalidate()` to refresh the list. [Check access to this user's threads](/docs/guide/live-views.md#authorizing-subscriptions) separately from broadcasts. The generated transport knows this is a mixed list. If you wrote your own HTTP transport, include `mixedLists: ['User.threads']`.

##### Updating one thread in place

Suppose we sort open threads by creation date. Renaming a thread won't move it. With the native server or Void, we can add `lookup` next to `queryByOwner` to load just that thread when its title changes.

```ts
async lookup({ args, changed, ctx, id, ownerId }) {
  if (ownerId !== ctx.userId || args?.search || changed?.length !== 1 || changed[0] !== 'title') {
    return;
  }

  const thread = await findOpenThread(ctx.userId, id);
  return thread?.cursor;
},
```

Use the same permissions and filters as `queryByOwner`. Treat `id`, `nodeType` and `changed` as request input. Always verify that the signed-in user can still see the thread in this list. Return its current cursor only when you know its position is stable. For example, a rename could change the results of a search, so we skip the shortcut above.

After saving the title, publish to the matching list.

```ts
live.connection('User.threads', { id: userId }).updateNode('Thread', threadId, {
  changed: ['title'],
});
```

fate loads the selected fields through the thread source. The client updates the thread only if it's already on the page with the same cursor. Otherwise, or if `lookup` is missing or returns no cursor, fate refreshes the list. With Void, subscribers can see the ID and changed field names, so only publish to a topic whose readers may see them.

#### References between custom sources

If a post stores its author's ID and another API serves the user, declare `author` as a `reference`. The client selects `author.name` like any other nested field.

```ts
import { dataView, reference, type SourceRegistry } from '@nkzw/fate/server';

const user = dataView<{ id: string; name: string }>('User')({ id: true, name: true });
const post = dataView<{ authorId: string | null; id: string; title: string }>('Post')({
  author: reference(user, { from: 'authorId' }),
  id: true,
  title: true,
});

const posts = { id: 'id', view: post };
const users = { id: 'id', view: user };
const registry: SourceRegistry<AppContext> = new Map();
registry.set(posts, {
  byIds: ({ ctx, ids }) => ctx.api.posts(ids),
});
registry.set(users, {
  byIds: ({ ctx, ids, plan }) => ctx.api.visibleUsers(ids, plan.root.selectedFields),
});
```

If three posts have the same `authorId`, fate only asks the user API for that ID once for this page. The post source can use `plan.root.selectedFields` to find the columns it needs, including `authorId`. The user source gets its own selection and arguments. fate groups IDs at each level as you follow more references.

What if your API returns a different shape?

- For `{ id: 'p1', author: { id: 'u1' } }`, use `author: reference(user)`.
- If the post already includes the author, use `author: user`.
- For a list of records, see [custom lists on a record](#custom-lists-on-a-record).

Register exactly one source for the referenced view in the same registry. Its `byIds` handler can return rows in any order as long as each has an `id`. Leave out users the viewer can't see. If the post has no author ID or the handler omits that user, `author` is `null`.

Even a request for just `author.id` goes through the handler. Adding the reference doesn't expose a separate query or subscription for users. Pass the whole resolver `input` along so compatible reads in a native request without mutations can share rows. Each selection still gets its own access checks.

A [memo](#data-view-resolvers) can follow several references. To show the author's team name, select `{ author: { team: { name: true } } }`. Select `id` if you only need the ID. You can't mix references with embedded relationships or lists along the same path in a memo.

#### Returning a row with a failed field

Suppose the post API returns the title but couldn't look up the author's ID. With [field errors](/docs/guide/views.md#handling-field-errors) enabled on the native server, return a `partialRow` from your source. The post can still render and the boundary on `author` can show a fallback.

```ts
import { FateFieldError, partialRow } from '@nkzw/fate/server';

registry.set(posts, {
  byIds: async ({ ctx, ids }) =>
    (await ctx.api.posts(ids)).map(({ id, title, authorId, authorLookupFailed }) =>
      authorLookupFailed
        ? partialRow(
            { id, title },
            { authorId: new FateFieldError('UNAVAILABLE', 'Author unavailable') },
          )
        : { id, title, authorId },
    ),
});
```

Put successful fields and the row's `id` in the first argument. Use the second for failed source fields. Here, fate skips the lookup for that row and reports the error at `author`. A post with no author still returns `authorId: null`. You can also return a partial row inside an embedded list.

Use `partialRow` whenever a loader reports a failure. Putting an error object directly in the data can give a resolver the wrong value. Reading a failed field on a partial row throws. A dependent resolver or memo gets a generic field error, so a hidden input's message stays private. A failed authorization input aborts the read. Use [declared authorization inputs](#authorizing-a-field) so unrelated failures can stay local to their fields.

#### Batching reads by ID

If two components request different users with the same `UserView`, the native client can send both requests together. Prisma and Drizzle can then look up both IDs in one query. This works when the source, selection and arguments match and the request contains no mutations. Each operation still checks field permissions and gets the rows in the order it requested. Drizzle splits large SQLite queries to stay within D1's [parameter limit](https://developers.cloudflare.com/d1/platform/limits/).

Aliases on the same mixed-list member can also share a lookup when the source, selection, arguments and selected columns match. Each alias still runs its own field authorization and resolution. Dynamic selections with nested ORM filters run separately.

Custom sources can opt in when their backend supports bulk lookups.

```ts
registry.set(users, {
  batchByIds: true,
  byIds: ({ ctx, ids, plan }) => ctx.api.visibleUsers(ids, plan.root.selectedFields),
});
```

Return rows with an `id` in any order. Omit missing or inaccessible records. Throwing fails every operation sharing the lookup, so leave batching off if errors need to be isolated per operation. Direct calls to `resolveSourceByIds` keep the source's ordering and run independently.

### Native fate protocol

Create a source adapter for your ORM, pass it to `createFateServer`, and add a route for the HTTP handler:

```tsx
import { createFateServer, createHonoFateHandler, type SourceInput } from '@nkzw/fate/server';
import { createPrismaSourceAdapter } from '@nkzw/fate/server/prisma';
import { Hono } from 'hono';
import type { AppContext } from './context.ts';
import { prisma } from './prisma.ts';
import { Root, userDataView } from './views.ts';

export { Root } from './views.ts';

const sources = createPrismaSourceAdapter<AppContext>({
  prisma: (ctx) => ctx.prisma,
  views: Root,
});

export const fate = createFateServer({
  context: async ({ adapterContext }) => ({
    prisma,
    request: adapterContext.req.raw,
    sessionUser: await getSessionUser(adapterContext.req.raw),
  }),
  queries: {
    viewer: {
      resolve: ({ ctx, input }: { ctx: AppContext; input: SourceInput }) =>
        sources.resolveById({
          ctx,
          id: ctx.sessionUser.id,
          input,
          view: userDataView,
        }),
    },
  },
  roots: Root,
  sources,
});

const app = new Hono();
const handler = createHonoFateHandler(fate);

app.post('/fate', handler);
app.all('/fate/live', handler);
```

Configure the Vite plugin with the native transport:

```tsx [React]
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    fate({
      module: '@your-org/server/fate.ts',
      transport: 'native',
    }),
  ],
});
```

```ts [Vue]
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { fate } from 'vue-fate/vite';

export default defineConfig({
  plugins: [
    vue(),
    fate({
      module: '@your-org/server/fate.ts',
      transport: 'native',
    }),
  ],
});
```

Client generation runs the server module in Node. It uses your Vite aliases, `ssr.noExternal` rules, and the `resolveId` and `load` hooks of active app plugins to load virtual modules. Keep runtime-only work such as [accessing Worker bindings](/docs/integrations/cloudflare.md#worker-bindings-during-client-generation) inside request handlers.

With the native transport, the Vite plugin handles the HTTP transport setup. If you need to create a client manually, use `createFateClient` with the same route:

```tsx [React]
import { createFateClient } from 'react-fate/client';

const client = createFateClient({
  url: '/fate',
});
```

```ts [Vue]
import { createFateClient } from 'vue-fate/client';

const client = createFateClient({
  url: '/fate',
});
```

When you like a post and fetch the feed at the same time, the native and Void clients send two separate requests. Either one can finish first. If the feed needs to include your like, `await` the mutation before requesting the posts. An expensive read can't cause the server to reject the mutation, but mutations sent together share a [complexity limit](#limiting-request-complexity).

Use the `/fate/live` route for [Live Views](/docs/guide/live-views.md).

Native request batches and live control POSTs require `Content-Type: application/json`. The built-in client sets it automatically. A missing or unsupported media type returns HTTP 415 before fate reads the body. If your app uses cookies for authentication, restrict credentialed CORS to trusted origins and keep your [CSRF protection](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) in place.

#### Batching reads across browser tasks

By default, fate sends queued reads in the next microtask. If separate Suspense boundaries hydrate in consecutive browser tasks, try `<VoidFateClient batchAcrossTasks streaming>` or pass `batchAcrossTasks: true` to the generated HTTP client or `createHTTPTransport`.

fate checks the queue in successive browser tasks. It sends the batch after two checks without new reads or at the first check 5 ms after the first read, whichever comes first. A busy browser can delay those checks. A mutation flushes waiting reads and goes out separately. Server rendering and live subscription controls are unaffected.

Leave this option off if your reads already batch together or if one read depends on another. Even a single read waits for the checks.

#### Streaming batched reads

Suppose your home page shows the current user and a feed. If the feed takes a second to load, we can show the user menu as soon as the viewer query finishes. Put each component under its own `Suspense` boundary and call `useRequest` in each one. A single `useRequest` still waits for everything it asks for.

In the server example above, add `streaming: true` to `createFateServer`. In the app, enable it on the [generated client](#native-fate-protocol) too.

```ts
import { createFateClient } from 'react-fate/client';

const client = createFateClient({
  streaming: true,
  url: '/fate',
});
```

You can also set `streaming` on `createHTTPTransport` or use `<VoidFateClient streaming>`. Streaming is off by default on both sides.

When two or more reads share a POST, the client sends `Accept: application/x-ndjson, application/json`. The server creates one context and sends each complete result on its own line as it finishes. Reads that share a database lookup still wait for it together. Single reads, batches containing mutations and servers without streaming use ordinary JSON.

If a read fails, the other reads can still finish. If the stream ends early, completed results stay in the cache and unfinished reads reject. Canceling one read leaves the others running.

**Check your server setup before enabling streaming.** `handleRequest` can return while resolvers are still running. Keep database connections available until those reads finish, even if the browser disconnects. Make sure your proxy forwards each line as it arrives. A proxy that buffers the response makes the panels wait for the slowest read again.

#### How large can a request be?

The native client sends reads and mutations separately. Each POST, including a request to change live subscriptions, has its own limits. You can adjust them on `createFateServer` with positive integers.

| Option          | Default | What counts                                                                    |
| --------------- | ------- | ------------------------------------------------------------------------------ |
| `maxBodyBytes`  | 1 MiB   | The size of the request body as it arrives.                                    |
| `maxOperations` | 250     | The number of operations in the request.                                       |
| `maxIds`        | 1,000   | All IDs across `byId` reads in a native or Void request, including duplicates. |

If we load 600 posts and 500 users together, the server rejects the batch with HTTP 413 before creating the context. The native HTTP and Void clients retry the two reads separately. Each request gets its own context.

The same happens when a batch exceeds the body or operation limit. The client halves the batch until each request fits, sending at most two retries at a time per original batch. A single read for 1,100 IDs still fails. Split the IDs yourself in that case. The client never splits a batch of mutations.

Generated tRPC procedures check `maxIds` for each `byId` call, even when several calls share an HTTP request. The default is also 1,000. You can change it on `createPrismaFate`, `createDrizzleFate` or `createSourceProcedures`.

#### Validating query and list arguments

If someone searches for `"   "`, we can skip the database query. On native and Void servers, add an `args` schema to a custom query or list just like you'd add an `input` schema to a mutation. Here we'll trim the username and search term and require at least one character.

```ts
import { z } from 'zod';

const server = createFateServer({
  queries: {
    userByName: {
      args: z.strictObject({ username: z.string().trim().min(1) }),
      resolve: ({ input }) => findUser(input.args.username),
    },
  },
  lists: {
    search: {
      args: z.strictObject({ term: z.string().trim().min(1) }),
      resolve: ({ input }) => searchPosts(input),
    },
  },
  roots: Root,
  sources,
});
```

Searching for `"  fate  "` passes `"fate"` to `searchPosts` as `input.args.term`. Searching for spaces alone returns `VALIDATION_ERROR` without calling `searchPosts`. Other reads in the same batch can still succeed.

You can use any Standard Schema validator or an object with a `parse(value)` method. Both can be asynchronous. The schema gets the arguments you passed to the query or `{}` if you left them out. Return a plain object. `InferFateAPI` uses the input type of a typed Standard Schema, and the resolver receives its output, including defaults and transformations.

For a list, only include the filters in your schema. If you request ten search results, fate handles `first: 10` separately and adds it back after validating `term`. It applies [`maxPageSize`](#limiting-page-sizes) and handles `last`, `after`, `before` and `cursor` the same way. Leave those names out of the schema's output.

fate also validates filters before checking access to a live list. Void picks the channel before validation, so trim the search term on the client before subscribing. If applying a default or transforming a value changes the channel, Void refuses the subscription.

Without a schema, your resolver gets the original arguments. You can also [validate arguments on a field](#validating-field-arguments).

#### Timing server operations

If the `viewer` query and the posts take 300 ms together, which one should we speed up? Pass `onOperation` to `createFateServer` to time each read and mutation separately, even when they share a request.

```ts
const fate = createFateServer({
  ...serverOptions,
  onOperation({ ctx, kind, name }) {
    const start = performance.now();
    return ({ committed, error }) => {
      const duration = performance.now() - start;
      ctx.timings.push(duration);
      logger.info({ committed, duration, error: error?.code, kind, name });
    };
  },
});
```

Create a fresh `timings` array in your request context. For a buffered response, the callbacks run before `handleRequest` resolves, so you can use the durations in a `Server-Timing` header. With streaming, each callback runs as its result becomes ready. The headers have already been sent.

For a by-ID read, `name` is the entity type. You also get the selected paths in `select`. Treat names and paths as user input and keep them out of response headers. The observer receives no arguments, record IDs or mutation inputs.

A successful operation has no `error`. If the write succeeded but its result failed, you get both `error.code` and `committed: true`. A saved mutation can replay a receipt, so a success doesn't imply a new write. fate ignores listener errors and doesn't wait for asynchronous logging.

#### Reporting unexpected errors

If the posts load but the `viewer` query throws, the entire batch can still return HTTP 200. Pass `onError` to `createFateServer` to report the original error to your monitoring service without changing what the client sees.

```ts
const fate = createFateServer({
  ...serverOptions,
  onError(error, { kind, name, field }) {
    logger.error({ error, kind, name, field });
  },
});
```

The second argument is a `FateServerFailure` from `@nkzw/fate/server`. For a failed `viewer` query, `kind` tells you it was a query and `name` tells you which one. For a by-ID read, `name` is the type. `kind` can also identify a subscription or the entire `request`, for example if creating the context failed. With `fieldErrors: true`, `field` tells you which field failed.

Each failed operation or field is reported separately, even when two operations share a source read. The metadata omits requests, inputs, arguments and record IDs. The original error can still contain sensitive data.

fate skips `FateRequestError` and `FateFieldError`. It doesn't log by default, wait for the handler to finish or propagate errors from the handler. On runtimes that stop work after sending the response, use the runtime's `waitUntil` API to keep asynchronous reporting alive.

#### Limiting request complexity

Even if we limit each page to 100 items, a request for 100 posts with 100 comments each could still load 10,000 comments. Set `complexity` on `createFateServer` to limit the work of the whole request. This works with native HTTP and [Void](/docs/integrations/void.md#server-setup).

```ts
export const fate = createFateServer({
  complexity: {
    breadth: 300,
    complexity: 20_000,
    depth: 20,
  },
  maxPageSize: 120,
  roots: Root,
  sources,
});
```

Try a smaller example. Ask for two posts with three comments each and select just `comments.id`. We're asking for two posts, six comments and six comment IDs. That's a cost of **14**. If we add `comments.body`, we already counted the comments, so we only add six for the text.

| Limit        | What fate counts                                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `depth`      | The longest selection path. The operation root has depth 1.                                                                                     |
| `breadth`    | The total number of operation roots and selected fields in the batch. Shared paths count once per operation. Distinct aliases count separately. |
| `complexity` | The same roots and fields, weighted by the estimated number of records at each level.                                                           |

The three limits are optional. Use positive safe integers. If you leave out `complexity`, fate skips the estimate. New HTTP and Void apps use the settings above. The Prisma and Drizzle tRPC starters limit pages to 120 items, HTTP batches to 32 operations and bodies to 1 MiB. Set your own limits in existing apps.

fate uses the page size after applying [`maxPageSize`](#limiting-page-sizes), or the number of IDs for a by-ID read. It counts at least one item at each level. Without a page size or a maximum, fate estimates ten rows for a nested list even though the database can return more. For mixed lists it counts the fields you select on every type.

If a memo reads `title` and you also select `title` on the same view, fate counts it once. Fields that only the memo reads add to the cost but don't change the depth or breadth.

The estimate uses registered data views. For custom queries and lists, declare the result `type` when there is no matching root, and set `defaultSize` if a custom list uses a different default. Fields without a known view still count, but fate cannot infer the work inside a resolver. Limit expensive custom queries in the resolver too.

##### What happens when a request is too large?

Try opening your busiest page and reconnecting after a live update. If a batch exceeds `depth` or `breadth`, fate rejects it with `BAD_REQUEST` before creating the context or running a resolver. A batch of two or more reads gets HTTP 413 so the client can [retry smaller batches](#how-large-can-a-request-be). A single read or a batch containing a mutation gets HTTP 400.

The same usually happens when the estimated cost is too high. If you're retrying a [saved mutation](/docs/guide/persistence.md#server-deduplication), fate can still create the context and check for a receipt. Returning a saved result doesn't run the resolver again. If the remaining operations still cost too much, fate returns the saved results and rejects the rest without running them.

For a live subscription, fate estimates the cost of reading one updated record, including any nested lists. It checks when you subscribe or reconnect, so individual updates don't have to repeat the calculation. On HTTP 400 or 413 the native client splits the batch so other subscriptions can still start. A single subscription that's too expensive gets HTTP 400. Unsubscribing is free.

Even with `complexity` turned off, native requests and live controls allow up to 64 fields in one path and 16,384 path segments per operation, including repeated paths. Mixed lists use the same limits. Each read can have up to 64 groups of fields that can be fetched together without conflicting aliases, across all mixed list members and nested reads. Selections without aliases don't use this limit. Split larger selections across requests.

#### Limiting page sizes

If we set `maxPageSize: 500` on `createFateServer` and request `first: 1000`, we'll get up to 500 items. Check `hasNext` and use `nextCursor` to load the rest. For `last`, use `hasPrevious` and `previousCursor`.

The limit is optional and applies to each list separately, including nested lists, mixed lists and lists you load with `queryByOwner`. It works the same way when you request a list as part of a mutation result. Invalid arguments like a negative size or specifying both `first` and `last` still fail with `BAD_REQUEST`.

With a maximum configured, nested lists without pagination arguments get up to 20 items, or fewer if the maximum is smaller. Without a maximum those unpaginated nested relations still return all rows.

You can set the same option on the Prisma and Drizzle adapters, including `createPrismaFate` and `createDrizzleFate`. When both server and adapter specify a maximum, the smaller one applies. Standalone resolvers accept `createResolver({ maxPageSize, ... })` and tRPC procedures can use `withConnection(procedure, { maxPageSize })`.

##### Returning a list from a mutation

If we add a comment and ask for the updated list of comments, fate applies the limit before calling the mutation resolver. With `maxPageSize` enabled, register a data view for each native or Void mutation's result `type`. Registering it on the source adapter is enough. You don't have to expose a public by-ID query.

Forward `select` and `selectionArgs` together to your adapter. The latter contains the adjusted page sizes, including those for lists read by memos. When retrying a saved mutation, fate checks for a receipt first. New work still counts toward the [request limit](#limiting-request-complexity).

Forward the resolver's `input` when reading through a source. With a maximum configured, custom native list resolvers, `withConnection` queries and mixed list queries receive the effective `first` or `last` in their arguments, even if the caller omitted the size. For custom database queries, honor the supplied `take` (including the lookahead row) or enforce your own limit. A page limit does not bound the total work of an entire request.

##### Refreshing a live list

If you loaded three pages before going offline, fate tries to refresh all three together when you reconnect. If the server limits the page size, fate follows the new cursors in both directions from the starting cursor. A preview of the same list may need its own request to keep its cursors. You'll see the previous items until the refresh finishes.

The native HTTP client sends these larger reads separately so they don't count against another request's limit. If the server returns HTTP 400 or 413, fate goes back to the original page size for the rest of the refresh.

#### Sharing a server context

Inline query, list and mutation resolvers infer `ctx` from the server's `context` callback. To use the same required context in data views defined in other modules, export a set of helpers for that server.

```ts
import { createFateServerTypes } from '@nkzw/fate/server';

type Context = { viewer: { id: string } };
export const { createFateServer, dataView, memo, resolver } = createFateServerTypes<Context>();

export const user = dataView<{ id: string }>('User')({
  id: true,
  isViewer: resolver<{ id: string }, boolean>({
    resolve: (user, ctx) => user.id === ctx.viewer.id,
  }),
});
```

Use the returned `createFateServer` to require a matching `context` callback. When calling `createResolver` or `createSourcePlan` directly, pass `ctx` too. A bound callback throws if the context is missing. The regular helpers still support context-free data views.

#### Custom Queries

The `viewer` query above needs a resolver because only your app knows which user is signed in. Use `sources.resolveById` to return that user's selected fields.

For custom queries and lists, forward the resolver's `input` to the source adapter. It carries the selection, arguments and, when `fieldErrors: true` is enabled, the handler for [field errors](/docs/guide/views.md#handling-field-errors). If you construct `{ select }` yourself, a failed field will reject the entire read.

##### Reusing a lookup

A query can include its `view`. This lets the same declaration supply both the root for code generation and the resolver for the server. A lookup by name first finds the canonical ID, then the source loads the selection.

```ts
const queries = {
  emojiByName: {
    view: emojiView,
    async resolve({ ctx, input }: { ctx: AppContext; input: SourceInput<{ name: string }> }) {
      const id = input.args && (await ctx.emojiId(input.args.name));
      return id == null ? null : sources.resolveById({ ctx, id, input, view: emojiView });
    },
  },
};

export const Root = { ...queries, posts: list(postView) };
export const fate = createFateServer({ context, queries, roots: Root, sources });
```

The [working example](https://github.com/nkzw-tech/fate/blob/main/packages/fate/src/server/__tests__/server-wiring.test.ts) factors this pattern into a `byKey` helper, combines a custom source with Prisma and reads back selected mutation results explicitly. A viewer lookup can get its ID directly from `ctx`.

A type used only in a mixed list or returned only by a mutation does not automatically get a by-ID endpoint. Declare a regular root with the appropriate access checks if the client needs to read that type independently.

#### Row-Level Read Access

Suppose only the author of a post should be able to read it. A post should appear in the author's `posts` list, in a direct `byId` lookup, and under `Category.posts`. All three reads need the same database filter. A custom list resolver only applies to requests for that list.

In the Void template, replace the `source` declaration in `src/fate/server.ts` with a Drizzle adapter that scopes its reads to the signed-in user. Import `sql` alongside `db` from `void/db`.

```ts
const source = createDrizzleSourceAdapter<AppContext>({
  db: ({ sessionUser }) => {
    const visiblePosts = db
      .$with('Post', {})
      .as(sql`select * from main."Post" where "authorId" = ${sessionUser?.id ?? null}`);
    const visibleComments = db.$with('Comment', {}).as(sql`
      select * from main."Comment" where "postId" in (select "id" from "Post")
    `);
    return db.with(visiblePosts, visibleComments);
  },
  schema,
  views: Root,
});
```

The SQLite `WITH` clause scopes both tables for each adapter query. `main."Post"` names the stored rows. `"Post"` in the comment query names the posts visible to this viewer. A signed-out viewer matches neither. The same filters apply to direct IDs, `Category.posts`, comment search, nested lists and counts. Filtering posts alone would leave a separate query for comments unrestricted.

Use that same rule outside the adapter.

- **Writes** should check ownership in the write itself. For example, update likes with `where "id" = ? and "authorId" = ?` using the post ID and the authenticated viewer ID. For a comment insert, select its parent with both conditions in the same statement. Only publish a change if the write succeeded.
- **Live events** need their own permission check, including events that carry only IDs. In the Void starter, replace the public `live.authorize` callback with the following policy and remove `allowAnonymousControl: true` from the [stream configuration](/docs/integrations/void.md#routes). Keep the `onSubscribe` hook.

```ts
authorize({ canRead, topic }) {
  if (topic.kind === 'entity') {
    return topic.type === 'Post' && canRead();
  }
  return topic.kind === 'connection' && topic.procedure === 'Post.comments' && canRead();
}
```

Here `canRead()` checks the post through the scoped source for either topic. Root lists and broadcasts are denied. Publish changes to `live.connection('Post.comments', { id: postId })` for that post only. If access changes, close affected streams. See [Authorizing subscriptions](/docs/guide/live-views.md#authorizing-subscriptions).

Test with two authors. The second author should see no match for the first author's post or comments, no increase in their counts, no successful write and no live notification. For an individual field on a visible row, such as a user's email, use [`memo.authorize`](#data-view-resolvers).

#### Custom Mutations

Mutations declare the entity type they return and receive the selected fields requested by the client. Resolve the updated record through the source adapter so the response has the same masking and relation behavior as regular view requests:

```tsx
export const fate = createFateServer({
  mutations: {
    'post.like': {
      input: likeInput,
      resolve: async ({ ctx, input, select, selectionArgs }) => {
        await ctx.prisma.post.update({
          data: { likes: { increment: 1 } },
          where: { id: input.id },
        });

        return sources.resolveById({
          ctx,
          id: input.id,
          input: { select, selectionArgs },
          view: postDataView,
        });
      },
      type: 'Post',
    },
  },
  roots: Root,
  sources,
});
```

#### Optimistic Reconciliation

You like a post with five likes. The [optimistic update](/docs/guide/actions.md#optimistic-updates) immediately shows six. Before the response arrives, a live update tells us the post has six likes. Is that your like or someone else's?

For an optimistic function or a saved mutation, the native HTTP resolver receives a `mutationId`. Save that ID with the change to the post. When you return the post from a mutation, a read or a live update, include the IDs of the changes you've already applied.

```ts
import { withOptimisticSnapshot } from '@nkzw/fate';

const result = withOptimisticSnapshot(post, {
  appliedMutationIds,
  revision: postRevision,
});
```

If `appliedMutationIds` includes your like, fate keeps the count at six. Otherwise, it applies your pending like on top of the six from the server and shows seven.

Increase `revision` each time you change the post so fate can ignore older responses. Read the post and its mutation IDs together from the same committed data. Only include IDs for the current viewer, and include any of their pending mutations that the result already reflects.

The IDs only apply to the fields you return. If your optimistic function updates two fields together, send both at the same revision. For custom transports, `mutate` receives the ID in `MutationContext`. Saved mutations reuse the ID from `MutationIdentity`.

When you delete a post, publish `live.delete('Post', id, { revision })`. A custom transport passes the revision as the second argument to `onDelete`. fate remembers it for pending mutations even if you reopen the app offline. If you reuse the post ID, give the new post a higher revision.

##### Versioning a list

For a [playlist membership mutation](/docs/guide/actions.md#ordering-changes-to-a-list), return a `Playlist` from both the read and the mutation. Read the playlist revision and the complete, ordered song IDs together.

```ts
return withOptimisticSnapshot(
  { id: playlist.id, songs: songIds.map((id) => ({ id })) },
  { revision: playlist.revision },
);
```

Advance the playlist revision whenever membership or order changes. Two responses at the same revision must agree on the visible list. If visibility can change independently, invalidate and refresh the affected list when permissions change.

#### Live Views

Follow the [Live Views server setup](/docs/guide/live-views.md#server-setup) to add an event bus. After a mutation changes a post, emit an update:

```tsx
live.update('Post', post.id, { changed: ['likes'] });
```

The optional `changed` list limits the update to those fields.

### tRPC fate setup

The Prisma and Drizzle tRPC integrations connect your data views to your database, bind fate's standard tRPC procedures, and expose helpers for custom queries and mutations.

Pass the `Root` export from `views.ts` to the ORM helper in your tRPC `init.ts` file:

#### Prisma

If two views load the same comments, fate can combine the columns they select when the filters, order and pagination match. Reuse the same `where` object for a shared filter. Separate objects tell fate to load the comments separately.

If you're checking whether someone belongs to a group, look up their membership separately. A filtered list or the first page of members might leave them out.

To show both the total number of comments and the number awaiting moderation, use two memos with different filters. The Prisma adapter loads both counts. A manual `createResolver` read with a single Prisma `_count` value throws because it can't supply both.

Use `createPrismaFate` from `@nkzw/fate/server/prisma` next to your tRPC helpers. By default, fate reads Prisma delegates from `ctx.prisma` using each data view's type name:

```tsx
import { createPrismaFate } from '@nkzw/fate/server/prisma';
import { initTRPC } from '@trpc/server';
import type { AppContext } from './context.ts';
import { Root } from './views.ts';

const t = initTRPC.context<AppContext>().create();

export const router = t.router;
export const procedure = t.procedure;

export const fate = createPrismaFate<AppContext, typeof procedure>({
  procedure,
  views: Root,
});
```

If your Prisma client is not stored at `ctx.prisma`, pass `prisma: (ctx) => ctx.db`.

For custom Prisma queries and mutations, use `fate.createPlan` with `toPrismaSelect`:

```tsx
import { toPrismaSelect } from '@nkzw/fate/server';

const plan = fate.createPlan({
  ...input,
  ctx,
  view: postDataView,
});

const post = await ctx.prisma.post.update({
  data: {
    likes: {
      increment: 1,
    },
  },
  select: toPrismaSelect(plan),
  where: { id: input.id },
});

return plan.resolve(post);
```

#### Drizzle

Use `createDrizzleFate` from `@nkzw/fate/server/drizzle`. fate matches data view type names to Drizzle tables from your schema. The `db` option can be a Drizzle database object or a function that receives your tRPC context and returns a request-scoped database object:

```tsx
import { createDrizzleFate } from '@nkzw/fate/server/drizzle';
import { initTRPC } from '@trpc/server';
import db from '../drizzle/db.ts';
import schema from '../drizzle/schema.ts';
import type { AppContext } from './context.ts';
import { Root } from './views.ts';

const t = initTRPC.context<AppContext>().create();

export const router = t.router;
export const procedure = t.procedure;

export const fate = createDrizzleFate<AppContext, typeof procedure>({
  db,
  procedure,
  schema,
  views: Root,
});
```

If your database lives on the request context, pass a function instead:

```tsx
import schema from '../drizzle/schema.ts';
import { Root } from './views.ts';

export const fate = createDrizzleFate<AppContext, typeof procedure>({
  db: (ctx) => ctx.db,
  procedure,
  schema,
  views: Root,
});
```

Drizzle joins require one column on each side, including joins used for counts and both legs of a many-to-many relation. Registration fails if an inferred join uses a composite key. Use a custom source that matches all key columns for those relations.

If you load ten posts with the first three comments on each, Drizzle normally makes a separate query for the comments on each post. On databases that support window functions, set `nestedPaginationBatching: true` to load comments for several posts together. Each query reads at most four rows per post. The extra row tells us whether there's another page.

This also works with cursors and many-to-many relationships. Large groups of posts are split into smaller batches. Both approaches give you the same order, cursors and pagination information.

Drizzle can load independent relationships at the same time. By default, up to ten database queries can run at once within one source fetch. Set `nestedPaginationConcurrency` to match your connection pool. All levels share the limit, and each query frees its place before fate starts loading the next level.

Count filters can use equality objects or Drizzle predicates such as `(columns) => eq(columns.status, 'GOING')`.

For request-specific sorting, prefer a custom root query that validates and translates explicit sort args.

Define many-to-many joins in your Drizzle schema so fate can discover them. If several tables or columns match, registration fails. Specify the table and the columns for each role explicitly:

```tsx
{
  manyToMany: {
    tags: {
      foreignColumn: postToTag.tagId,
      localColumn: postToTag.postId,
      table: postToTag,
    },
  },
  relations: {
    tags: {
      foreignKey: 'id',
      localKey: 'id',
      through: {
        foreignKey: 'tagId',
        localKey: 'postId',
      },
    },
  },
  table: post,
  view: postDataView,
}
```

Drizzle writes should stay ordinary Drizzle code. After creating or updating a row, use `fate.resolveById` to return the selected shape that the client asked for:

```tsx
const postId = await createPostRecord({
  authorId: ctx.sessionUser.id,
  content: input.content,
  title: input.title,
});

const post = await fate.resolveById({
  ctx,
  id: postId,
  input,
  view: postDataView,
});

return post;
```

### tRPC Procedures

Use `fate.procedures` to build the standard `byId` and `list` procedures expected by fate's request APIs:

```tsx
import { fate, router } from '../init.ts';
import { postDataView } from '../views.ts';

export const postRouter = router({
  ...fate.procedures(postDataView),
});
```

You can disable the generated `list` procedure if a view should only be fetched by id:

```tsx
export const commentRouter = router({
  ...fate.procedures({
    list: false,
    view: commentDataView,
  }),
});
```

Even if comments only appear under `Post.comments`, we can still look up a single `Comment` by ID or edit it. Register the router as `comment` in `appRouter`. The generated client looks for the data view's type name with the first letter lowercased. Export the entity type for any router with mutations.

For a custom router name, set `router` on the entries in `Root`. If no view matches the router name, the generator can infer the type for `byId` and mutations only when all those entries return the same type.

### Custom Queries

You can add custom root queries next to generated procedures. Define the root in `Root`, implement a matching tRPC procedure, and call `fate.resolveConnection`:

```tsx
export const Root = {
  commentSearch: { procedure: 'search', view: list(commentDataView) },
};
```

```tsx
import { ilike } from 'drizzle-orm';
import { fate } from '../init.ts';

export const commentRouter = router({
  ...fate.procedures({
    list: false,
    view: commentDataView,
  }),
  search: fate.connection({
    input: z.object({
      query: z.string().min(1, 'Search query is required'),
    }),
    query: ({ ctx, cursor, direction, input, take }) =>
      fate.resolveConnection({
        ctx,
        cursor,
        direction,
        extra: {
          where: ilike(comment.content, `%${input.args.query}%`),
        },
        input,
        take,
        view: commentDataView,
      }),
  }),
});
```

For Prisma, pass Prisma query options such as `{ where: { ... } }` in `extra` instead of a Drizzle SQL expression.

### Data View Resolvers

Data views can define computed fields with their own data dependencies. Let's say we want to show a user's email only to that user, and include a comment count on each post. We can define both fields with `memo`:

```tsx
import { count, dataView, memo } from '@nkzw/fate/server';

export const userDataView = dataView<UserItem>('User')({
  email: memo({
    authorize: {
      check: ({ id }, context?: AppContext) => context?.sessionUser?.id === id,
    },
    select: {
      email: true,
    },
    resolve: (_item: UserItem, { email }) => email ?? null,
  }),
  id: true,
});

export const postDataView = dataView<PostItem>('Post')({
  commentCount: memo({
    select: {
      count: count('comments'),
    },
    resolve: (_item: PostItem, { count }) => count,
  }),
  id: true,
});
```

If you ask for your own email, `authorize.check` returns `true` and `resolve` gets your stored address. If you ask for someone else's, fate skips `resolve` and returns `null`. A `memo` or `resolver` always replaces the stored value with its result. If it returns `undefined`, JSON leaves the field out.

#### Using one computed field in another

Let's add a `label` to `userDataView` that displays the email address in lowercase. Can we still read someone's email by requesting just `label`?

The `email` memo can read its own stored column with `email: true`. In another memo, the same selection gives us the result of the `email` memo, including its access check. We need to handle `null` even if the database always has an email address.

```tsx
const label = memo({
  select: { email: true },
  resolve: (_item: UserItem, { email }: { email: string | null }) =>
    email?.toLowerCase() ?? 'Hidden',
});
```

Add `label` next to `email` in `userDataView`. Requesting only `label` for another user gives us `'Hidden'`. If you ask for both fields, fate computes `email` once. Fields the client didn't ask for stay out of the response.

Read the selected fields from the second argument to `resolve`. TypeScript starts with the stored types. If another field computes a different type, annotate the second argument with the type you actually receive, as we did for `email`. `dataView` checks that your function accepts that value, even if you use optional chaining.

Independent resolvers run at the same time and see the same source record. Each one waits for its own access check. Use `memo` with `select` when you need the result of another field. Memos run after resolvers and can run together when they don't depend on each other.

For a related record, select the fields you need. For example, `select: { author: { name: true } }` lets you read `author.name`. TypeScript can flag `author: true` when it knows the view and selection. The server also checks the selection before running the request.

`field()` is deprecated and will be removed in fate 4.0. Replace `select: { name: field('author.name') }` with the nested selection above and read `author.name` instead of `name`. For a different result name, import `alias` from `@nkzw/fate/server` and use `select: { headline: alias('title', true) }`. The same syntax works for [client computed fields](/docs/guide/client-state.md#computed-fields).

With `maxPageSize` enabled, a list dependency such as `select: { comments: { id: true } }` reads a [bounded page](#limiting-page-sizes), even when the client selects only the memo. The resolver receives an array of objects with an `id` each. Use `count('comments')` for the total.

#### Validating field arguments

If a product costs $5, we can let the client ask for the total price of three units. How many units can someone order? Add an `args` schema to `total` to accept a whole number between 1 and 100.

```ts
import { dataView, resolver } from '@nkzw/fate/server';
import { z } from 'zod';

const product = dataView<Product>('Product')({
  id: true,
  total: resolver({
    args: z.strictObject({ units: z.int().min(1).max(100).default(1) }),
    select: { price: true },
    resolve: (row: Product, _ctx, { units }) => row.price * units,
  }),
});
```

If you select `total: { args: { units: 3 } }`, you get $15. If you omit `units`, you get $5. fate passes `{}` to the schema when the client omits the arguments. As with [query arguments](#validating-query-and-list-arguments), use a Standard Schema validator or an object with a `parse(value)` method and return a plain object.

The field's `select`, `authorize.check` and `resolve` all get the same validated arguments. Annotate the row as shown above so TypeScript can infer the output of the schema. In `memo.resolve`, the arguments come fourth, after `ctx`.

Without a schema, a field gets its own arguments or `undefined`. The arguments to the root query stay in `input.args`. Forward the entire `input` to source adapters so they get `input.selectionArgs`, too. See [Upgrading to fate 3.0](/docs/guide/upgrading-to-3.md) for examples.

Native and Void servers validate each selected field once per path, including aliases and memo dependencies. Invalid arguments return `VALIDATION_ERROR` for that operation before a source read or mutation runs. Native live subscriptions validate when subscribing and reuse the result across events.

For custom operations, register the result view, declare the result type and forward `selectionArgs` unchanged to the source or `createResolver`. This lets fate prepare asynchronous schemas before calling your resolver. Standalone source plans and direct calls to `createResolver` without a prepared selection require synchronous schemas.

#### Authorizing a field

Anyone can read a published post, but only the owner should see the draft. How do we know who owns the post if the client only asks for `draft`? Both `resolver` and `memo` let us select fields just for an access check.

```tsx
const postDataView = dataView<PostItem>('Post')({
  draft: resolver({
    authorize: {
      select: { ownerId: true },
      check: ({ ownerId }, ctx?: AppContext) =>
        ownerId !== null && ctx?.sessionUser?.id === ownerId,
    },
    select: { draft: true },
    resolve: (post: PostItem) => post.draft,
  }),
  id: true,
});
```

Try requesting just `draft` as the owner. You get the draft back. Sign in as someone else and make the same request. This time fate skips `resolve` and returns `null`. In both cases the check gets `{ id, ownerId }`, the context and the field's arguments. It always sees the stored owner ID, even if another field computes a different value for `ownerId`.

`authorize.select` gives the check the stored columns it needs. A field selected only for the check stays out of the response and the other callbacks. Use the resolver's own `select` for the data you want to read in `resolve`.

Use individual scalar columns, including dates, for the check. The source needs to return the stored ID and all the columns requested by the resolver and the check. A missing key or `undefined` fails the request before either callback runs. A database `null` is valid. That's why we check for it explicitly above.

For custom sources, read `plan.root.selectedFields` and the corresponding selections for nested records. Drizzle only accepts column selections. It checks them at setup, or before the query if `select` is a function.

##### Migrating existing checks

The callback form `authorize: (row, ctx) => …` is deprecated and still receives the existing source record, which can vary with the selection and include earlier field results. Because the callback can read any field, fate checks the whole row, including nested records, for failures before calling it. An incomplete row aborts the operation. Declaring the inputs avoids this scan. Development builds warn when a view declares a legacy callback.

Review each server `memo` and `resolver` with a callback. Move the function into `authorize.check` and list every stored column it reads except `id` in `authorize.select`. For a check that only needs the ID, use the email example above. If the decision needs related data, load the permissions in your server context.

When adding columns to a field with explicit type arguments such as `resolver<PostItem, string, AppContext>`, remove the type arguments and annotate the parameters as in the draft example. This lets TypeScript infer the selected keys and the nullable result. Test both allowed and denied reads with the protected field selected alone and alongside its siblings. The callback form is planned for removal in fate 4.0.

### Connecting the Client

Now that we have defined our client views and our server module, add fate's Vite plugin to the client app. The plugin reads your server exports and wires the typed fate APIs into your app.

For tRPC, make sure the `router.ts` file exports the `appRouter` object, `AppRouter` type and all the views we have defined:

```tsx
import { router } from './init.ts';
import { postRouter } from './routers/post.ts';
import { userRouter } from './routers/user.ts';

export const appRouter = router({
  post: postRouter,
  user: userRouter,
});

export type AppRouter = typeof appRouter;

export * from './views.ts';
```

Configure the fate Vite plugin with your server module:

```tsx [React]
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    fate({
      module: '@your-org/server/trpc/router.ts',
    }),
  ],
});
```

```ts [Vue]
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { fate } from 'vue-fate/vite';

export default defineConfig({
  plugins: [
    vue(),
    fate({
      module: '@your-org/server/trpc/router.ts',
    }),
  ],
});
```

_Note: fate uses the specified server module name to find the server types it needs. Make sure that the module is available to the client package's Vite config._

The plugin updates the client when your server files change. For an app without React or Vue, use `@nkzw/fate/vite` and `@nkzw/fate/client` instead.

The plugin writes project-local types under `.fate/`. If your TypeScript config does not already include dot-directories, extend the generated config:

```json
{
  "extends": "./.fate/tsconfig.json"
}
```

#### Generating a client without Vite

Call `createClientSource` from a Node script to write a TypeScript client that your app can import directly. For a native HTTP server in `server/fate.ts`, save the following as `scripts/generate-fate.mjs`.

```js
import { mkdir, writeFile } from 'node:fs/promises';
import { createClientSource } from '@nkzw/fate/codegen';
import * as moduleExports from '../server/fate.ts';

const output = new URL('../.fate/', import.meta.url);
const source = createClientSource({
  moduleExports,
  moduleName: '../server/fate.ts',
  transport: 'native',
});

await mkdir(output, { recursive: true });
await writeFile(new URL('client.generated.ts', output), source);
```

The generated file lives in `.fate/`, so `../server/fate.ts` points to the server module from there. If you move the generated file, update `moduleName` to match. Set `clientModule` to `'react-fate'` or `'vue-fate'` for those adapters. It defaults to `'@nkzw/fate'`.

Run the script before building your app and whenever the server schema changes.

```sh
node scripts/generate-fate.mjs
```

Then import the generated client in `src/client.ts`.

```ts
import { createFateClient } from '../.fate/client.generated.ts';

export const client = createFateClient({ url: '/fate' });
```

### Creating a _fate_ Client

Now that the Vite plugin has connected the types, create a fate client instance and provide it to your app with the `FateClient` provider:

```tsx [React]
import { httpBatchLink } from '@trpc/client';
import { FateClient } from 'react-fate';
import { createFateClient } from 'react-fate/client';

export function App() {
  const fate = useMemo(
    () =>
      createFateClient({
        links: [
          httpBatchLink({
            fetch: (input, init) =>
              fetch(input, {
                ...init,
                credentials: 'include',
              }),
            url: `${env('SERVER_URL')}/trpc`,
          }),
        ],
      }),
    [],
  );
  return <FateClient client={fate}>{/* Components go here */}</FateClient>;
}
```

```vue [Vue]
<script setup lang="ts">
import { httpBatchLink } from '@trpc/client';
import { computed } from 'vue';
import { FateClient } from 'vue-fate';
import { createFateClient } from 'vue-fate/client';
import AppRoutes from './AppRoutes.vue';

const fate = computed(() =>
  createFateClient({
    links: [
      httpBatchLink({
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            credentials: 'include',
          }),
        url: `${env('SERVER_URL')}/trpc`,
      }),
    ],
  }),
);
</script>

<template>
  <FateClient :client="fate">
    <AppRoutes />
  </FateClient>
</template>
```

_And you are all set. Happy building!_

## Void Integration

`void-fate` is the [Void](https://void.cloud) adapter for fate. Deploy your app directly to your own Cloudflare account or to the Void platform with the same integration.

### New Project

For a new Void app, start from the Void template. It includes the client, Void routes, Drizzle setup, live transport, auth wiring, and generated fate client setup.

```sh
vp create fate -- --template void
```

Choose Vue for a server-rendered app or [Effect UI](/docs/integrations/effect.md) for a single-page app.

```sh
vp create fate -- --template void --framework vue
vp create fate -- --template void --framework effect
```

### Existing Project

`void-fate` requires Void 1.17.0 or later. Use the same version of `void` and your framework adapter (`@void/react` or `@void/vue`).

```sh [React]
pnpm add @nkzw/fate react-fate void-fate void @void/react
```

```sh [Vue]
pnpm add @nkzw/fate vue-fate void-fate void @void/vue
```

### Vite

Use the framework adapter's Vite plugin with the Void transport:

```tsx [React]
import { voidReact } from '@void/react/plugin';
import { fate } from 'react-fate/vite';
import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';

export default defineConfig({
  plugins: [
    voidPlugin(),
    voidReact(),
    fate({
      module: './src/fate/server.ts',
      transport: 'void',
    }),
  ],
});
```

```ts [Vue]
import { voidVue } from '@void/vue/plugin';
import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';
import { fate } from 'vue-fate/vite';

export default defineConfig({
  plugins: [
    voidPlugin(),
    voidVue(),
    fate({
      module: './src/fate/server.ts',
      transport: 'void',
    }),
  ],
});
```

The default routes are `/fate` for requests and `/fate-live` for live updates. Server rendering calls your fate server directly.

### Server Setup

Create a Void live adapter with `createVoidFateLive`, pass its `live` event bus
to `createFateServer`, and export the adapter next to your fate server.

```tsx
import { createFateServer } from '@nkzw/fate/server';
import { createDrizzleSourceAdapter } from '@nkzw/fate/server/drizzle';
import { createVoidFateLive } from 'void-fate/server';
import { db } from 'void/db';
import schema from '../db/schema.ts';
import { createContext } from './context.ts';
import { Root } from './views.ts';

const sources = createDrizzleSourceAdapter({
  db,
  schema,
  views: Root,
});

export const fateLive = createVoidFateLive();
export const { live } = fateLive;

export const fateServer = createFateServer({
  context: ({ request }) => createContext({ request }),
  live: {
    bus: live,
    authorize({ canRead, topic }) {
      return topic.kind === 'entity'
        ? topic.type === 'Post' && canRead()
        : topic.kind === 'connection' && topic.procedure === 'Post.comments' && canRead();
    },
  },
  roots: Root,
  sources,
});
```

Your app can publish live updates through the normal fate live bus:

```tsx
live.update('Post', postId, { changed: ['likes'] });
live.connection('Post.comments', { id: postId }).appendNode('Comment', commentId);
```

Pass `changed` to refresh only those fields, or omit it to refresh the whole selected view.

Void sends IDs and change metadata with live events. Each subscriber fetches the selected fields using its own credentials.

A feed that requests 100 posts with 100 comments each could load 10,000 comments at once. To [limit the work](/docs/integrations/server.md#limiting-request-complexity) in one request, add `complexity: { breadth: 300, complexity: 20_000, depth: 20 }` to `createFateServer`. The limits cover the entire batch. They apply when a live update triggers a read, too. Subscribing to a Void topic doesn't select any fields by itself.

To restrict which rows a viewer can read through the template's Drizzle adapter, see [Row-Level Read Access](/docs/integrations/server.md#row-level-read-access).

### Routes

Define a live stream once in a server-only module:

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

The starter lets everyone follow posts and comments. For private posts, you need to decide both [who can read the post](/docs/integrations/server.md#row-level-read-access) and [who can follow changes](/docs/guide/live-views.md#authorizing-subscriptions). Void handles subscriptions on a separate route. The `onSubscribe` hook above runs your `live.authorize` check on that route and refuses all subscriptions if you haven't defined a policy. Only enable `allowAnonymousControl` on public streams.

Add one route for fate RPC requests:

```tsx
// routes/fate.ts
import { defineVoidFateRoute } from 'void-fate/server';
import { fateStream } from '../src/fate/live.ts';
import { fateLive, fateServer } from '../src/fate/server.ts';

export const { GET, POST } = defineVoidFateRoute(fateServer, fateLive, {
  stream: fateStream,
});
```

Add a second route for the live SSE transport:

```tsx
// routes/fate-live.ts
import { defineVoidFateLiveRoute } from 'void-fate/server';
import { fateStream } from '../src/fate/live.ts';

export const { GET, POST } = defineVoidFateLiveRoute(fateStream);
```

#### Publishing outside a fate route

Let's say a background job updates the number of likes on a post. How do we tell everyone looking at that post? Pass the same stream you used for the live route to `createVoidFatePublisher`.

```ts
import { createVoidFatePublisher } from 'void-fate/server';
import { fateStream } from './live.ts';

const publisher = createVoidFatePublisher(fateStream);

export async function notifyPostChanged(id: string) {
  await publisher.update('Post', id, { changed: ['likes'] });
}
```

Await `publisher.update` so you can handle a failed notification in the job. If your runtime passes you an environment, use `createVoidFatePublisher(fateStream.withEnv(env))`.

In a mutation, keep using `live` from `createVoidFateLive()`. The route waits for the notifications and still returns the mutation result if one fails. Calling `live` outside a route or `withContext` drops the update and logs an error once per instance.

### Layout

Wrap your app with the Void fate client for your framework. It creates and
provides the fate client through the matching adapter.

```tsx [React]
import { useShared } from '@void/react';
import { Suspense, type ReactNode } from 'react';
import { VoidFateClient } from 'void-fate/react';
import type { SharedData } from '../src/lib/shared.ts';

export default function Layout({ children }: { children: ReactNode }) {
  const shared = useShared<SharedData>();
  const userId = shared.auth.user?.id;
  const origin = typeof window === 'undefined' ? shared.origin : window.location.origin;

  return (
    <VoidFateClient origin={origin} userId={userId}>
      <Suspense fallback="Loading…">{children}</Suspense>
    </VoidFateClient>
  );
}
```

```vue [Vue]
<script setup lang="ts">
import { useShared } from '@void/vue';
import { computed } from 'vue';
import { FateClient } from 'vue-fate';
import { createFateClient } from 'vue-fate/client';
import type { SharedData } from '../src/lib/shared.ts';

const shared = useShared<SharedData>();

const fate = computed(() =>
  createFateClient({
    origin: typeof window === 'undefined' ? shared.origin : window.location.origin,
    userId: shared.auth.user?.id,
  }),
);
</script>

<template>
  <FateClient :client="fate">
    <slot />
  </FateClient>
</template>
```

`userId` is optional, but passing it lets the client be recreated when the
signed-in user changes. Browser requests include credentials when a `userId` is
present.

Try switching accounts while the next page is loading. With `Suspense` inside `VoidFateClient`, React can disconnect the previous user's live stream and stop sending their queued mutations right away. If you put `Suspense` around the provider, the previous session can stay active until the page loads. In that case, give the boundary a React `key` for each account.

### Client State

Let's keep a comment draft in [client state](/docs/guide/client-state.md). Even if the loader only fetches the post, it needs the same client schema as the layout. Otherwise fate rejects the snapshot during server rendering.

In `src/client-state.ts`, export `fateOptions` alongside your schema. If you haven't defined any [client mutations](/docs/guide/client-state.md#typed-mutation-helpers), omit `clientMutations`.

```ts
export const fateOptions = { clientSchema: schema, clientMutations: defineMutations };
```

Point the fate plugin in `vite.config.ts` at that module.

```ts
fate({
  clientSchema: './src/client-state.ts',
  module: './src/fate/server.ts',
  transport: 'void',
});
```

Now `prefetch`, `prefetchPage` and `VoidFateClient` all use the same schema. Each document request still gets a fresh client. You can remove the options from your [layout](#layout) and use `prefetchPage` directly in each [loader](#prefetching-client-navigations).

If you pass a schema explicitly, include the same set of client mutations. Together they replace the generated defaults for that client. If your app uses unrelated schemas, leave out the plugin option and pass matching options to each layout and its loaders.

### Persistence

With [persistence](/docs/guide/persistence.md), you can reload a page and keep the comment you were writing. You can also submit the comment offline and send it when you're back online. For the second part, you'll need to [save a receipt on the server](#receipts-table) so you can retry the same comment without creating it twice.

#### Client

Pass `persistence` to `VoidFateClient` in React. In Vue, create the IndexedDB storage when you create the client.

```tsx [React]
<VoidFateClient origin={origin} persistence userId={userId}>
  {children}
</VoidFateClient>
```

```vue [Vue]
<script setup lang="ts">
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import { createPersistence } from '@nkzw/fate/persistence';
import { useShared } from '@void/vue';
import { getVoidFatePersistenceKey } from 'void-fate/persistence';
import { computed, onUnmounted, watch } from 'vue';
import { FateClient } from 'vue-fate';
import { createFateClient } from 'vue-fate/client';
import type { SharedData } from '../src/lib/shared.ts';

const shared = useShared<SharedData>();

const fate = computed(() => {
  const userId = shared.auth.user?.id;
  return createFateClient({
    origin: typeof window === 'undefined' ? shared.origin : window.location.origin,
    persistence:
      userId && typeof indexedDB !== 'undefined'
        ? createPersistence({
            key: getVoidFatePersistenceKey(userId),
            storage: createIndexedDBStorage({ name: 'void-fate' }),
          })
        : undefined,
    userId,
  });
});

watch(fate, (_, previous) => previous.persistence?.dispose());
onUnmounted(() => fate.value.persistence?.dispose());
</script>

<template>
  <FateClient :client="fate">
    <slot />
  </FateClient>
</template>
```

Sign in, open a post and reload the page. The browser saves the data in IndexedDB under `void-fate:user:<userId>`. Nothing is saved during server rendering or without a `userId`. When you switch accounts in the [layout](#layout), fate stops sending the previous user's mutations and keeps them on the device until that user signs in again.

By default, fate queues all server mutations. If you're only saving drafts and cached posts, pass `durableMutations={[]}` to send every mutation immediately. You can skip the receipts table in that case. To queue just likes, pass `durableMutations={['post.like']}`. In Vue, set `durableMutations` on `createFateClient`.

To keep posts for three days, pass an object to `persistence`. You can use the [`createPersistence` options](/docs/guide/persistence.md#client-setup), choose a `name` for the IndexedDB database and set your own `key`.

```tsx
<VoidFateClient
  origin={origin}
  persistence={{ key: `app:user:${userId}`, maxAge: 3 * 24 * 60 * 60 * 1000 }}
  userId={userId}
>
  {children}
</VoidFateClient>
```

You can also [choose which types to save](/docs/guide/persistence.md#filtering-server-records). For example, we can keep private messages off disk. Define `filter` outside the component so each render reuses the same client.

```tsx
import type { ServerTypeName } from '@nkzw/fate';

const filter = (type: ServerTypeName) => type !== 'PrivateMessage';

function App({ children, userId }: { children: React.ReactNode; userId: string }) {
  return (
    <VoidFateClient persistence={{ filter }} userId={userId}>
      {children}
    </VoidFateClient>
  );
}
```

#### Receipts Table

If a comment is saved but the response never reaches the browser, fate will try to post it again. The receipt lets the server return the comment it already saved. Re-export the table for your database from your schema.

```ts [D1]
// db/schema.ts
export { fateMutationReceipts } from 'void-fate/schema-d1';
```

```ts [PostgreSQL]
// db/schema.ts
export { fateMutationReceipts } from 'void-fate/schema-pg';
```

```ts [MySQL]
// db/schema.ts
export { fateMutationReceipts } from 'void-fate/schema-mysql';
```

Then run `vp exec void db generate`, and review and commit the migration.

#### Server

Add `createVoidMutationIdempotency` to your fate server before you start queuing mutations in the browser. A server without a receipt store rejects queued mutations.

```ts
// src/fate/server.ts
import { createFateServer } from '@nkzw/fate/server';
import { createVoidMutationIdempotency, getVoidFatePersistenceKey } from 'void-fate/server';
import { db } from 'void/db';
import { fateMutationReceipts } from '../../db/schema.ts';
import type { AppContext } from './context.ts';

export const fateServer = createFateServer({
  idempotency: createVoidMutationIdempotency<AppContext>({
    db,
    scope: (ctx) => (ctx.sessionUser ? getVoidFatePersistenceKey(ctx.sessionUser.id) : ''),
    table: fateMutationReceipts,
  }),
  // context, live, mutations, roots, sources...
});
```

For example, if the user ID is `42`, both the browser and `scope` should use `void-fate:user:42`. If you pass your own `key` to `VoidFateClient`, build the same key on the server from the signed-in user's session. The server rejects queued mutations for a different account.

`createVoidMutationIdempotency` uses SHA-256 for new receipt fingerprints by default. To use HMAC-SHA-256, pass [`receiptKeys`](/docs/guide/persistence.md#receipt-fingerprints) alongside `db`, `scope` and `table`. The same option works with all three databases.

#### PostgreSQL and MySQL

On PostgreSQL and MySQL the new comment and its receipt are saved in the same transaction. If the resolver throws, neither is saved. If the browser sends the same comment again while the first request is still running, the second request waits and gets the original result.

Use `ctx.db` for writes in your resolver. That's the database connection for this transaction. Importing `db` from `void/db` in the resolver would write outside it. Give the Drizzle adapter the same connection so it can read the comment you just created.

```ts
const source = createDrizzleSourceAdapter<AppContext>({
  db: (ctx) => ctx.db,
  schema,
  views: Root,
});
```

To build the transaction context differently, pass `transactionContext: (ctx, transaction) => ...`.

On MySQL, persistence keys can be up to 512 characters.

#### D1

On D1, the comment can be saved before its receipt. D1 can't keep a transaction open while your resolver runs, so fate reserves the mutation ID first. If a second request comes in while the first is running, the client gets an error and tries again later.

If the first request stopped after saving the comment, a retry can run the resolver again after 30 seconds. You can change that delay with `claimTimeout`. **Make sure running the mutation twice has the same effect as running it once.** For example, give the comment a unique ID on the client and use it to recognize a retry. Setting a field or deleting a record also works. Incrementing a counter or appending another comment without checking the ID can repeat the change.

#### Skipping Persistence

If `post.like` increments a counter on D1, you can skip the queue for that call. Use the same option when retrying could repeat an upload, a write to KV or Durable Objects, or a call to another service. Those changes aren't part of the database transaction.

```tsx
await fate.mutations.post.like({
  input: { id: post.id },
  persist: false,
});
```

The same option works with `fate.actions`. See [Skipping Persistence](/docs/guide/persistence.md#skipping-persistence).

#### Cleaning Up Receipts

Receipts stay until a day after their mutation expires. About one in 100 new mutations also deletes expired receipts. To clean up on a schedule instead, add a cron job and pass `pruneProbability: 0` to `createVoidMutationIdempotency`:

```ts
// crons/fate-mutation-receipts.ts
import { defineScheduled } from 'void';
import { deleteExpiredFateMutationReceipts } from 'void-fate/server';
import { db } from 'void/db';
import { fateMutationReceipts } from '../db/schema.ts';

export const cron = '0 4 * * *';

export default defineScheduled(() =>
  deleteExpiredFateMutationReceipts({ db, table: fateMutationReceipts }),
);
```

### Server Rendering

Let's render a post at `/post/7`. We'd like the first page to include the title and content, and to return a 404 if the post doesn't exist.

In the page loader, `prefetch` creates a new fate client for this request. We get back the value we return from the callback and a `snapshot` of the data we loaded. We can use the value to choose the HTTP status and pass the snapshot to the page.

```ts
// pages/post/[id].server.ts
import type { InferProps } from 'void';
import { defineHandler } from 'void';
import { type FatePageStatus, orMissing, prefetch } from 'void-fate/server';
import { PostView } from '../../src/ui/PostCard.tsx';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler(async (c) => {
  const id = c.req.param('id');
  const { snapshot, value: post } = await prefetch(async (fate) => {
    const { post } = await fate.request({ post: { id, view: PostView } });
    return orMissing(() => fate.readView(PostView, post));
  });

  if (!post) {
    c.status(404);
  }

  const status: FatePageStatus = post ? 'found' : 'missing';
  return { id, snapshot, status };
});
```

Why read the post in the loader? `fate.request` gives us a ref for post `7` even if it doesn't exist. Reading that ref would throw `NOT_FOUND`. `orMissing` turns that error into `null` so we can return a 404. Other errors still throw.

Server rendering calls your fate server directly, so `prefetch` uses the request's session. If your fate server's context reads request headers, pass them as `headers` in the second argument.

#### Pages

Now let's display the post. If you reload `/post/7`, `FatePage` uses the data we just loaded on the server. If you click a link to the post in the feed, it uses the browser's cache.

```tsx
// pages/post/[id].tsx
import { useRequest } from 'react-fate';
import { type FatePageMode, FatePage } from 'void-fate/react';
import { PostCard, PostView } from '../../src/ui/PostCard.tsx';
import type { Props } from './[id].server.ts';

function Post({ id, mode }: { id: string; mode: FatePageMode }) {
  const { post } = useRequest({ post: { id, view: PostView } }, { mode });
  return <PostCard detail post={post} />;
}

export default function PostPage({ id, snapshot, status }: Props) {
  return (
    <FatePage
      missing={<NotFound />}
      preview={<PostPreview id={id} />}
      record={id}
      snapshot={snapshot}
      status={status}
      unavailable={<SignIn />}
    >
      {(mode) => <Post id={id} mode={mode} />}
    </FatePage>
  );
}
```

Pass the mode from `FatePage` to `useRequest`. Here's what you'll see for each `status`.

| Status        | Renders                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `found`       | On a full page load, the page from `snapshot` with `cache-first`, without fetching again. On a client navigation, the same as `navigated`. |
| `navigated`   | The page with `stale-while-revalidate`, showing `preview` while it loads.                                                                  |
| `missing`     | `missing`.                                                                                                                                 |
| `unavailable` | `unavailable`.                                                                                                                             |

Let's say you liked the post just before opening it. The loader might still have the old count. On a client navigation, `FatePage` ignores the loader's snapshot and fetches the post in the browser. [`prefetchPage`](#prefetching-client-navigations) lets us skip the extra work on the server.

If the record is missing, you'll see `missing`. Other errors go to your error boundary. You can also pass `available={false}` to show `unavailable` regardless of the status, for example while signed out.

For `preview`, we can reuse the post card from the feed. If the preview itself suspends, `FatePage` shows your `fallback` or lets the nearest `Suspense` boundary handle it.

Pass the post's ID as `record`. When you go from `/post/7` to `/post/8`, you get a new preview even if the previous post was missing. If you stay on post `7`, the page keeps its state, request mode and browser data through refreshes and actions, even when `status` changes between `found` and `navigated`.

`record` is required for `navigated` pages. Pass it for `found` pages too. Otherwise a new snapshot gives you a fresh page each time.

#### Prefetching client navigations

We can start loading the post as soon as someone hovers over its link. First, replace `prefetch` with `prefetchPage` in the React page's loader. On a full page load, it runs the same callback. For a link prefetch or a visit from another page, it returns `null` and leaves the request to the browser. Keep permissions checks outside the callback.

```ts
// pages/post/[id].server.ts
import { defineHandler, type InferProps } from 'void';
import { orMissing, prefetchPage } from 'void-fate/server';
import { PostView } from '../../src/ui/PostCard.tsx';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler(async (c) => {
  const id = c.req.param('id');
  const result = await prefetchPage(c, async (fate) => {
    const { post } = await fate.request({ post: { id, view: PostView } });
    return orMissing(() => fate.readView(PostView, post));
  });
  if (!result) {
    return { id, snapshot: null, status: 'navigated' } as const;
  }
  if (!result.value) {
    c.status(404);
    return { id, snapshot: null, status: 'missing' } as const;
  }
  return { id, snapshot: result.snapshot, status: 'found' } as const;
});
```

Now use `postRequest` in both the page's `prefetch` function and `usePageRequest`. The React Vite plugin gives us `context.fate` when we set `transport: 'void'`. Mount one `VoidFateClient` above the pages in your router.

```tsx
// pages/post/[id].tsx
import { FatePage, usePageRequest } from 'void-fate/react';
import type { PageClientProps, PagePrefetch } from 'void/routes';
import { PostCard, PostView } from '../../src/ui/PostCard.tsx';
import type { Props } from './[id].server.ts';

const postRequest = (id: string) => ({ post: { id, view: PostView } });

export const prefetch: PagePrefetch<'/post/[id]'> = ({ context, params, signal }) =>
  context.fate.request(signal, postRequest(params.id));

export const clientProps: PageClientProps<'/post/[id]'> = ({ params }) => ({
  id: params.id,
  snapshot: null,
  status: 'navigated',
});

function Post({ id }: { id: string }) {
  const { post } = usePageRequest(postRequest(id));
  return <PostCard detail post={post} />;
}

export default function PostPage(props: Props) {
  return (
    <FatePage
      {...props}
      missing={<NotFound />}
      preview={<PostPreview id={props.id} />}
      record={props.id}
      unavailable={<SignIn />}
    >
      <Post id={props.id} />
    </FatePage>
  );
}
```

Back in the list of posts, let's tell Void to start loading a post when we hover over its link.

```tsx
import { Link } from '@void/react';

const PostLink = () => (
  <Link href="/post/7" prefetch="hover">
    Read post #7
  </Link>
);
```

Open the network tab, hover over the link and click it. You should see a single request for the post. `usePageRequest` can reuse the request even if it's still loading. The client, selected fields, variables and `persist.maxAge` need to match. If you only loaded part of the post, the page can still refresh it.

The optional `clientProps` lets Void skip the page loader on a visit. Leave it out if you need a server redirect, a permission check or more data from the loader. Always enforce permissions on the fate server.

##### How often should we refresh the post?

By default, a new prefetch makes a network request. To reuse a post you've fetched in the last 30 seconds, change the page's `prefetch` function to pass a third argument.

```tsx
export const prefetch: PagePrefetch<'/post/[id]'> = ({ context, params, signal }) =>
  context.fate.request(signal, postRequest(params.id), { mode: { staleAfter: 30_000 } });
```

fate checks the age on the first read of each visit. If the post needs an update, the prefetch waits for it. `usePageRequest` can show the cached post in the meantime. When Void discards the prefetch, fate releases its data and cancels unused requests. A page that's already using the request keeps it alive.

`usePageRequest` uses the mode from the closest `FatePage`, or the client default outside a page. Pass `{ mode }` to override it. With `network-only`, the page makes its own request. Plain `useRequest` uses the client default unless you pass a mode.

To set the [default request mode](/docs/guide/requests.md#request-modes) for the app, set the `requestMode` prop on `VoidFateClient` to `{ staleAfter: 60_000 }`. Changing the interval creates a new client. Passing the same interval on each render keeps the existing client.

If the feed and the user menu load together, you can show whichever finishes first. Enable [streaming batched reads](/docs/integrations/server.md#streaming-batched-reads) on `createFateServer` and pass `streaming` to `VoidFateClient`. Server-side `prefetch` still waits for the full snapshot.

##### Using your own client

If you already have a fate client, pass it to `<VoidFateClient client={client}>` to register it with the router. Your app connects persistence and closes live subscriptions. Change the provider's React `key` when the account changes so private state stays with its owner. If you don't use the react-fate Vite plugin, set `prefetch.context` to `'void-fate/prefetch-context'` in the Void React plugin.

#### Hydration

If you saved a post yesterday and reload the page today, `FatePage` uses the server's copy of the post, lists and requests in place of the older data on disk. It keeps any edits or updates that arrived in the browser since the page loaded.

`FatePage` uses `FateHydrate` internally. You can use `FateHydrate` on its own to load a snapshot for part of your component tree. It uses the snapshot on the initial page load and leaves the client alone on later navigations. Use `FatePage` if you also want it to pick the request mode for you.

#### Security

- Render through `VoidFateClient`, which gives each server render its own fate client. A client shared between requests would mix data between users.
- The snapshot contains everything `load` fetched with the request's session and the `headers` you pass `prefetch`, and is sent to the browser. Only forward the requesting user's own credentials.
- Don't prerender or cache pages that call `prefetch` with a session, for example with ISR. The cached HTML and snapshot would show one user's data to others.

### Custom Paths

The default route pair is `/fate` and `/fate-live`. If your Void app uses
different paths, update your route filenames and configure the matching client paths.

```tsx [React]
<VoidFateClient livePath="/custom-fate-live" origin={origin} rpcPath="/custom-fate" userId={userId}>
  {children}
</VoidFateClient>
```

```vue [Vue]
<script setup lang="ts">
const fate = computed(() =>
  createFateClient({
    livePath: '/custom-fate-live',
    origin,
    rpcPath: '/custom-fate',
    userId,
  }),
);
</script>

<template>
  <FateClient :client="fate">
    <slot />
  </FateClient>
</template>
```

Make sure your route filenames match the paths passed to the client.

### Live Transport

If you leave a tab open on a post and come back later, how does fate know whether to reload the comments? Void keeps track of the last update for each topic, like the comments on post `7`. It can tell whether you missed an update without saving every event.

Void owns the stream, so native `live.session` settings do not apply. For private streams, identify the connection owner and [authorize each subscription](#routes). On Void versions with `revoke`, call `await fateStream.revoke(topic, owner)` to end that owner's subscriptions to a particular topic across tabs. This leaves other topics active. Enforce session lifetime in the Void transport.

By default, Void keeps a hidden tab's stream open for one minute. Set `releaseHiddenAfter` in milliseconds on `VoidFateClient` or the generated `createFateClient`. Pass `0` to close it right away or `false` to keep it open. If you supply your own `EventSource` constructor with `eventSource`, reuse it across renders.

Pass `onLiveStatus` to either client to show one reconnect message for all live views. The callback starts with the first subscription. Replacing it on a React render keeps the same client and stream.

```tsx
<VoidFateClient
  onLiveStatus={(status) => setRetryAt(status.state === 'retrying' ? status.retryAt : null)}
>
  {children}
</VoidFateClient>
```

The shared stream reports `connecting`, `open`, `retrying`, `paused` while waiting for a hidden tab, and `closed` when the last subscription ends or the client closes. `retryAt` is a timestamp in milliseconds. See [Void’s connection status guide](https://void.cloud/guide/live#connection-status).

An open connection doesn't mean every subscription is ready. When you reconnect, fate checks the status of each topic through Void's `onStatus` callback. If you missed a comment, fate refreshes the pages of comments you've loaded. If the post changed, it refreshes the post. Older servers that can't compare topic cursors trigger a refresh every time you resubscribe.

If the server revokes access, fate stops the affected subscription and reports `FORBIDDEN` through `onLiveError`. A list can keep receiving scoped updates if it loses access only to the shared broadcast topic.

### Cloudflare Deployment

From your project root, run:

```sh
vp exec void deploy --platform cloudflare
```

Void provisions resources and deploys directly to your Cloudflare account. See the [Cloudflare integration](/docs/integrations/cloudflare.md) for setup and migration instructions.

## Cloudflare Integration

Deploy fate directly to your own Cloudflare account with [Void](/docs/integrations/void.md). The Void template includes the app, D1 database, Drizzle migrations, Better Auth, and live updates through `void-fate` and `void/live`.

### New Project

```sh
vp create fate -- my-app --template void
cd my-app
vp run dev:setup
vp run dev
```

Choose `--framework vue` for Vue or `--framework effect` for [Effect UI](/docs/integrations/effect.md). React is the default.

### Worker bindings during client generation

Let's say you store your posts in a D1 database called `DB`. You can import `env` at the top of your server module and read `env.DB` when your resolver runs.

```ts
import { env } from 'cloudflare:workers';

export function getDatabase() {
  return env.DB;
}
```

Why wrap this in a function? fate loads your server module in Node to generate the client. A line like `const db = env.DB` at the top of the file would try to open the database during generation.

If a Vite plugin provides `cloudflare:workers`, fate uses it. Otherwise you can still import `env`, `exports` and `waitUntil`, but reading a binding before the Worker runs throws. Your deployed Worker uses Cloudflare's module.

### Deploy

From the project root:

```sh
vp exec void deploy --platform cloudflare
```

Void signs you into Cloudflare when needed, lets you select your account, provisions resources, applies checked-in database migrations, and deploys the app. It saves resource IDs in the root `wrangler.jsonc`; commit that updated config for subsequent deployments. A Void platform account is not required.

The template includes the `VOID_LIVE` Durable Object binding and its class migration. Keep them in `wrangler.jsonc` so live subscriptions can receive updates across requests. RPC requests use `/fate`, and live updates use `/fate-live`.

After changing your database schema or auth configuration, run `vp run db:generate`, review and commit the generated migrations, then deploy. The migrations must include the Better Auth schema used in production.

See [Void's Cloudflare deployment guide](https://void.cloud/integrations/cloudflare) for custom domains, secrets, and CI configuration.

### Client-only Apps

You can also deploy an app built entirely with [Client State](/docs/guide/client-state.md). Choose `--template client-only` when creating the app. The template includes Void Pages Routing and saves each user's data in their browser with IndexedDB.

Run `vp exec void deploy --platform cloudflare` from the generated app to deploy its static pages and assets. You can also run `vp run build` and serve `dist/client/` from another static host that supports clean URLs.

### Migrating from cf-fate

fate 1.6 replaces the standalone Cloudflare adapter and template with the Void integration. Use `--template void` for new projects and `transport: 'void'` in the fate Vite plugin.

For an existing app, move the Worker routes into Void's `routes/` directory and follow the [Void integration](/docs/integrations/void.md) for the complete setup:

- Define the live stream with `defineLiveStream` from `void/live`.
- Use `createVoidFateLive`, `defineVoidFateRoute`, and `defineVoidFateLiveRoute` from `void-fate/server`.
- Let the generated client use `void/live/client` for live connections.
- Remove the `cf-fate` dependency and the custom Worker entry point.

Deploy the Void app as a new Worker with its `VOID_LIVE` binding and class migration. The old `FATE_LIVE` Durable Object class and its active connections are not migrated. Preserve existing database IDs and migration history when reusing your database, and reconnect clients to the new app after deployment.

## Frequently Asked Questions

### Is this serious software?

[In an alternate reality](https://github.com/phacility/javelin), _fate_ can be described like this:

**_fate_** is an ambitious React data library that tries to blend Relay-style ideas with type-safe data fetching, held together by equal parts vision and vibes. It aims to fix problems you definitely wouldn't have if you enjoy writing the same fetch logic in three different places with imperative loading state and error handling. fate promises predictable data flow, minimal APIs, and "no magic", though you may occasionally suspect otherwise.

**_fate_** is almost certainly worse than actual sync engines, but will hopefully be better than existing React data-fetching libraries eventually. Use it if you have a high tolerance for pain and want to help shape the future of data fetching in React.

### Is _fate_ better than Relay?

Absolutely not.

### Is _fate_ better than using GraphQL?

Probably. One day. _Maybe._

### How was fate built?

> [!NOTE]
> 80% of _fate_'s code was written by OpenAI's Codex – four versions per task, carefully curated by a human. The remaining 20% was written by [@cnakazawa](https://x.com/cnakazawa). _You get to decide which parts are the good ones!_ The docs were 100% written by a human.
>
> If you contribute to _fate_, we [require you to disclose your use of AI tools](https://github.com/nkzw-tech/fate/blob/main/CONTRIBUTING.md#ai-assistance-notice).

## Future

**_fate_** is not complete yet. The current implementation of _fate_ ships with tRPC, Prisma, and Drizzle support, but the core ideas are not tied to a particular transport or database. We welcome contributions and ideas to improve fate. Here are some features we'd like to add:

- Live views for pagination
- Additional backend adapters
- Persistent storage for offline support
- Better code generation and less type repetition

## Acknowledgements

- [Relay](https://relay.dev/), [Isograph](https://isograph.dev/) & [GraphQL](https://graphql.org/) for inspiration
- [Ricky Hanlon](https://x.com/rickyfm) for guidance on Async React
- [Anthony Powell](https://x.com/Cephalization) for testing fate and providing feedback

**_fate_** was created by [@cnakazawa](https://x.com/cnakazawa) and is maintained by [Nakazawa Tech](https://nakazawa.tech/).

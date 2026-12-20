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

Create a new fate app from a template, or install it in an existing React or Vue project. For an overview of the ideas behind fate, read [Why fate?](/docs/guide/why-fate.md).

### Template

Create a new fate app with Vite+:

```bash
vp create fate
```

Explore the [fate stack](https://fate.technology/#stack) to see the tools included in your new project.

Choose a backend in the template selector: Void, tRPC with Drizzle or Prisma, GraphQL with Prisma, or a client for an existing GraphQL server. React is the default. Choose Vue in the selector or pass `--framework vue`.

If you want to build an app entirely with client state, choose **Client Only** or pass `--template client-only`. This template includes Void Pages Routing and a task list saved in IndexedDB. Try editing a task and reloading the page to see persistence in action. See [Client State](/docs/guide/client-state.md).

#### Deploying a starter

The HTTP, Drizzle, Prisma and GraphQL starters generate independent `BETTER_AUTH_SECRET` and `FATE_RECEIPT_KEY` values in `server/.env`. The Void starter generates `FATE_RECEIPT_KEY` in the root `.env`. Use separate production secrets. If you enable durable mutations, pass the receipt key explicitly in `receiptKeys` for [HMAC fingerprints](https://fate.technology/guide/persistence#receipt-fingerprints).

For the Node starters, start the server with `NODE_ENV=production` and set `BETTER_AUTH_URL` and `CLIENT_DOMAIN` to the exact HTTPS origins of the API and frontend, without trailing slashes.

Configure [Better Auth rate limiting](https://better-auth.com/docs/concepts/rate-limit) for your deployment. Only trust a client IP header if a trusted proxy overwrites it and clients cannot reach the application directly. The default counters are per process. The Node starters limit request bodies to 1 MiB. Review that limit at the proxy too, especially if you add file uploads.

The full-stack starters allow email registration through Better Auth even without a sign-up form. To close registration, set `emailAndPassword.disableSignUp` to `true` on the server.

If you generated an app with an older template, upgrading fate leaves your server files unchanged. Check your deployed configuration. If you kept a shared example secret, replace it across all server instances, retire the old key and revoke existing sessions. Users will need to sign in again.

**Check for demo accounts before deploying an existing app.** Older Void projects included `20260508120500_seed_void_demo.sql`. Other starters may have run a development seed. Keep applied migrations intact. Disable sign-in for confirmed demo accounts, remove any admin roles and revoke their sessions. Review ownership of posts and comments before deleting users. Rotating a signing secret alone leaves account passwords unchanged.

New Void projects apply schema migrations without creating accounts. Use the local development seed for sample data. To provision a real admin, verify the intended user's identity and grant the admin role to that user ID through a trusted server-side operation.

Older starters also enabled [Better Auth cookie caching](https://better-auth.com/docs/concepts/session-management#cookie-cache). Remove `session.cookieCache` to check the session store on each request. This adds a database read but lets the next request see a revoked session. Close open streams separately when access changes.

For private data, review [row access](/docs/integrations/server.md#row-level-read-access) and [live subscriptions](/docs/guide/live-views.md#authorizing-subscriptions) together.

### Manual Installation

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

If an author's profile fails to load, you might still want to show the post. Wrap the smallest selection that can fail independently in `errorBoundary`.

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

`errorBoundary` returns a `FieldResult<T>`. A successful read gives you `{ ok: true, value }`, even when the server returned `null`. A failed read gives you `{ ok: false, errors }`. Each error has a `message`, a response `path` including any list indexes, and an optional `code`.

Use `errorBoundary(true, { fallback: null })` for a scalar when you want the same UI for a missing value and a failed field. You can still report failures through the client's optional `onFieldError(error)` callback. Reading the same failure from the cache doesn't report it again.

#### Choosing a boundary

- Wrap a composed view with `author: errorBoundary(AuthorView)` to handle failures in its selection. The closest boundary handles each error.
- Use `items: { node: errorBoundary(PostView) }` to keep the other rows visible when a field on one post fails. Wrap the connection instead if the entire list needs a fallback.
- Use `author: defer(errorBoundary(AuthorView))` to handle errors when the deferred view loads. In React and Vue, the view reader resolves the deferred ref and exposes a field result. For a deferred connection, the first entry returned by `useListView` carries the result for its items.
- Use a boundary in a remote mutation's result view or an action's `.with()` selection to handle a field that failed after the write succeeded. A rejected write still follows the mutation's error path. Client-side mutations don't support field boundaries.

Two components can share the same request and handle a field differently. A component without a boundary still gets an error. A later successful write clears the failure for both readers. Server rendering preserves the result through hydration. The persistent data cache omits failed fields so they can be fetched again.

#### Server support

GraphQL uses the response's `data` and `errors[].path`. The server must return enough data to identify the record and locate the failed field. If null propagation removes the record, a boundary inside that record can't recover it. Network errors, operation errors without a matching path, and exceptions in your component still propagate normally.

For native HTTP, enable `fieldErrors: true` on `createFateServer` to handle exceptions from selected source resolvers and computed fields. The server replaces the failed field with `null` and sends a generic message. Access checks and `FateRequestError` still fail the operation.

To give the UI a specific recovery action, throw a `FateFieldError` from a source resolver or memo. Its code and message are public. A boundary can check `errors[0].code` to decide whether to show a connection prompt.

```ts
import { FateFieldError } from '@nkzw/fate/server';

throw new FateFieldError('NEEDS_CONNECTION', 'Connect your account to see this feed.');
```

Custom resolvers can return a partial response with an explicitly public message.

```ts
import { partial } from '@nkzw/fate/server';

return partial({ id, title, author: null }, [
  { code: 'UNAVAILABLE', message: 'Author unavailable', path: ['author'] },
]);
```

Only return `partial` from a mutation after the write succeeds. Paths start at the operation result.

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
<ErrorBoundary FallbackComponent={ErrorComponent} onReset={() => client.clearFailedReads()}>
  <Suspense fallback={<div>Loading…</div>}>
    <App />
  </Suspense>
</ErrorBoundary>
```

For a retry button, get the client with `useFateClient()` and call `client.clearFailedReads()` when the boundary resets. This lets the next render retry failed requests and view reads across the client. It preserves cached data and pending reads. Other boundaries keep showing their fallback until they reset.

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

If the server omits an ID, fate still returns its ref in the requested order. If the client has no cached record for that ID, reading the ref throws `NOT_FOUND`. The client remembers the miss in memory until the record is written, [invalidated](/docs/guide/actions.md#invalidating-records), or garbage-collected. Use `network-only` to check again immediately.

An omitted ID leaves an existing record intact. A `cache-first` request can still read cached fields and will retry missing or stale fields.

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

Set `requestMode` on `createClient` or a generated `createFateClient` to choose a default for `fate.request`, `fate.observeRequest` and React and Vue's `useRequest`. The default is `cache-first`. All modes except `cache-only` are available as client defaults.

```ts
const fate = createFateClient({ requestMode: { staleAfter: 60_000 }, url: '/fate' });
```

Pass `mode` to override the client default for one request.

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

When another component mounts with the same `network-only` or `stale-while-revalidate` request, it shares a request that's still in flight or starts a fresh one.

A `cache-first` request that's missing data also waits for a `network-only` or `stale-while-revalidate` request that's in flight, if it has the same selection, args and persist `maxAge`. If that request fails, the `cache-first` request fetches once on its own.

To limit background refreshes, pass a duration in milliseconds as the mode itself. For example, keep a saved request for a day and reuse a fresh result for a minute.

```ts
await fate.request(request, {
  mode: { staleAfter: 60_000 },
  persist: { maxAge: 86_400_000 },
});
```

The duration is a non-negative integer. Zero behaves like `stale-while-revalidate`. Missing data still waits for a fetch, and explicit invalidation takes precedence. Age is checked on a new read or mount. There is no timer or polling.

fate tracks the last full fetch of that request. A different selection, a mutation, a live event or a local write can update the displayed fields without renewing the whole request. Restoring a saved request preserves its fetch time. Data with unknown age, including an SSR snapshot, renders immediately and refreshes in the background. The default `cache-first` mode continues to ignore age.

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

Requests have no timeout by default. A timeout raises a `TimeoutError`, which `useRequest` sends to your error boundary. Retrying starts a new timeout.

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

For short-lived results such as search suggestions, use `retention: 'mounted'` to keep them out of the release buffer.

```tsx
const suggestions = useRequest(searchRequest(query), { retention: 'mounted' });
```

This works with any request mode, including `cache-only`. When the component unmounts or switches requests, the old data becomes eligible for the next garbage collection. fate batches collection across releases. Another reader can still keep the same data alive, and a request with default retention still gets its usual buffer slot. Retention does not change fetching or disk persistence.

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

By default, hydration adds missing data and preserves values already in the browser cache. Data restored from [persistence](./persistence.md) is older than a snapshot from the current page load, so the snapshot replaces it, while data fetched, written or mutated since is kept. To replace existing values with the snapshot instead, pass `merge: 'replace'`:

```tsx
fate.hydrate(loaderData.fate, { merge: 'replace' });
```

With client-side routing, a long-lived browser client can hydrate each route's snapshot while other requests are still in flight. The snapshot only fills data the client doesn't have yet, and in-flight responses overwrite it when they arrive. `merge: 'replace'` throws while requests are pending.

Hydration can also run while optimistic updates are active. The snapshot merges into the confirmed data beneath them, and they still commit or roll back as usual.

Snapshots from different hydration scopes cannot be combined. Keep each user's server client and snapshot separate.

#### Selective Hydration in React

If your server-rendered app uses Suspense boundaries that can hydrate at different times, pass the original snapshot to the React provider as well:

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

If the live cache changes before a boundary hydrates, that boundary first reads the original snapshot to match its server HTML. Once it hydrates, it reads the live cache and applies any changes. Request policies that fetch from the network resume after the component hydrates.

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

Use `fate.onOperation` to drive a loading indicator across the client. Register the listener when you create the client. Return a callback to run when that operation finishes.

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

The listener runs in a microtask for each call fate makes to the transport. For `byId`, `name` is the entity type. For `query`, `list` and `mutation`, it's the procedure name. `select` is a read-only array of field paths sent to the transport for this operation, including the return selection for mutations. It contains no argument values, IDs or mutation inputs. Two components sharing a read produce one notification. Two operations in one HTTP batch produce two. A transport that needs separate reads for different aliases produces a notification for each read.

Cache hits, local mutations and live subscriptions don't trigger the listener. Background refreshes and retries do. A canceled caller only ends shared work when it's the last reader. The callback receives `{}` on success or `{ error }` on failure or cancellation. This reflects the transport outcome, even when an error boundary recovers part of the result.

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

`useView` and `useLiveListView` can read deferred values too. This works with every transport. GraphQL currently fetches deferred fields with separate queries, rather than streaming `@defer` responses.

### Prefetching deferred fields

A loader or prefetch can request all deferred fields up front, including nested selections. This lets you warm the cache before navigation while keeping the same view and component boundaries.

```ts
await fate.request({ post: { id, view: PostView } }, { deferred: 'include' });
```

The request waits for the comments too. `post.comments` is still a deferred value, and opening it reads the cached data. Without this option, the comments load when the component first reads them.

In a Void page prefetch, pass the same option to `context.fate.request(signal, request, { deferred: 'include' })`. When managing the cache lifetime yourself, pass the option to `fate.retain(request, { deferred: 'include' })` too.

### GraphQL streaming

For GraphQL servers with incremental delivery enabled, [streaming batched reads](/docs/integrations/graphql.md#streaming-batched-reads) allows deferred follow-up requests to resolve independently within one HTTP response. This does not change when a deferred field is read or require different React hooks.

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

Each logical view has its own requested window, identified by the view, connection, and original arguments. Calling `loadNext` or `loadPrevious` expands that window. fate retains the loaded range with the cached connection, so returning to the same view after a remount restores its range. Fetching or paginating the same data through a different view does not expand the original view. Failed page loads leave the window unchanged and can be retried. Multiple readers of the same logical view share its pagination progress.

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

If a client falls behind, fate closes its connection after 1,000 queued events. You can change the limit with `maxQueueSize`. Set `maxConnections` to limit simultaneous native streams per server instance. When full, the server refuses additional streams with HTTP 503. By default there is no connection limit.

Each stream allows 250 active or pending subscriptions by default. Set `maxSubscriptions` to change this limit. If a stream is full, fate rejects only the new subscription with `BAD_REQUEST`. Existing subscriptions keep receiving updates. The native client reports the refusal through `onLiveError` and leaves the last data in the store.

A native server runs up to 16 live event reads at once across all streams. Set `maxConcurrentReads` to match the capacity of your data source. Each stream can use up to two slots. A slot stays occupied until the read settles, even if the client disconnects. Configure timeouts on the underlying data source.

Independent updates can arrive out of order. Updates to the same record or list stay in order. Nested selections may touch other records, so they run in stream order and can delay later updates. Heartbeats continue while reads are pending. These settings apply to native HTTP streams. Void manages its own live connections.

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

Once this is in place, components can switch from `useView` to `useLiveView` without changing their view definitions or return types.

### Native live connections

Each native HTTP stream receives a fresh secret in its initial `ready` event. The client sends it in the body of each subscription request. The server rejects connection IDs in the stream URL. Keep live response bodies and control request bodies out of logs.

The native client sends subscriptions waiting for the first `ready` event in one control POST. It batches active subscriptions again on reconnect. If the server rejects an oversized batch with HTTP 413, the client splits it and retries smaller batches. Each subscription still gets its own authorization decision.

### Authorizing subscriptions

Even when a viewer cannot read a row, a live event can reveal that it changed or that an ID left a list. Use `live.authorize` to decide who may receive those events. Passing a bare bus leaves access unrestricted. For a complete example covering comments, counts, writes and topics, see [private posts](/docs/integrations/server.md#row-level-read-access).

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

- `entity` carries a type and string ID. `canRead()` requests just the ID through the viewer's source.
- `connection` carries the procedure and its arguments without pagination. For a nested list, `canRead()` checks its owner. Check any additional filters or list permissions yourself. Root lists have no owner, so `canRead()` returns false.
- `global` covers broadcasts such as `live.connection('posts').invalidate()`. Authorize them separately from a specific list, including `live.connection('posts', {})`. A broadcast can reach every filter of that procedure. `canRead()` returns false.

Only an explicit `true` grants access. Unknown topics and failed checks are refused. The built-in bus can deliver a scoped list without broadcasts. A custom native bus must implement `listenScopedConnection` for this case or fate refuses the subscription.

fate checks subscriptions on registration and reconnect. Source checks are lazy and shared for the same record within one control request. Events incur no additional policy calls. Keep enforcing read access in your sources.

### Live session lifetime

For private native HTTP streams, add `session` alongside `authorize`. Without `session`, the stream keeps using its opening context for subscriptions and event reads until the connection closes. A cookie expiring in the browser does not close an open stream.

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

The application authenticates the request in `context`. The synchronous `session` callback returns `null` to refuse access or describes the authenticated session.

- **`key`** identifies the session and its authorization scope on the server. Use a nonempty string that changes when the session, workspace or permissions change. A session ID works if it already distinguishes these scopes. fate never sends this key to the browser.
- **`expiresAt`** is the absolute deadline in Unix milliseconds. A renewal takes effect on a new connection. A shorter deadline for the same key closes the old stream when fate learns of it.
- **`signal`** is an optional `AbortSignal` from your application. Abort the signal supplied at connection time on sign-out or permission changes. In a deployment with multiple servers, notify each server holding affected streams. Without this notification, existing subscriptions can continue receiving records and metadata until expiry.

fate builds fresh context once per control POST and uses it for `authorize`. A missing or different session cannot change the stream's subscriptions. Event reads keep the opening context, so delivery adds no session lookup or policy call. Expiry and revocation close the stream and discard pending updates, including results of reads still in flight.

The browser can reconnect with current credentials. A refused connection (HTTP 401) stops native EventSource retries. Closing a stream leaves cached data visible. Dispose the previous account's client when switching accounts.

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

By default, new items at an unloaded end of a list wait for pagination. For a chat or activity feed, use `append: 'visible'` to show new messages immediately:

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

### Reconnecting

After a disconnect, the default native SSE bus asks fate to refresh each active view once the server accepts its subscription again. fate reads the selected fields for a record or refreshes the loaded pages of a list. It does this even if the stream disconnected before the first event arrived.

A refresh restores the current data. If you need every intermediate event, use a custom bus that replays events from `lastEventId`. Pass an `eventId` when emitting so fate can send the last received ID when it resubscribes.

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

A per-operation `UNAUTHORIZED` or a shared control request failure leaves the client subscription open. If the server closes the whole stream, the browser tries to reconnect. When the server refuses that connection with HTTP 401, the native transport ends its subscriptions. Start a new subscription after signing in again.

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

If you have a mutation named `post.like`, you can build a `LikeButton` component using fate Actions and an async component library.

```tsx
import { useFateAction, useFateClient } from 'react-fate';

const LikeButton = ({ post }: { post: { id: string; likes: number } }) => {
  const fate = useFateClient();
  const [result, like, isPending] = useFateAction(fate.actions.post.like, null);

  return (
    <Button action={() => like({ input: { id: post.id } })} disabled={isPending}>
      {result?.error ? 'Oops!' : 'Like'}
    </Button>
  );
};
```

With `useFateAction`, you can navigate away while the mutation is pending. You can use `like` in a form action, an async transition, or directly in an `onClick` handler. The hook tracks the mutation separately, so the transition can finish while `isPending` is still `true`.

Each hook runs its calls in order. Two buttons using separate hooks share optimistic updates through fate's cache. To share pending state and ordering too, call the hook once in their parent.

In a form, React can reset uncontrolled inputs and clear the pending state from `useFormStatus` before the mutation finishes. Use React's `useActionState` if you want the form to wait for the server response. Keep in mind that this can also delay other transitions, including navigation.

If you are not using an async component library, you can use React's `useTransition` to start the action in a transition.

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
      {result?.error ? 'Oops!' : 'Like'}
    </button>
  );
};
```

### Optimistic Updates

Use an optimistic function to increment the cached like count while the mutation is pending. This way, two buttons clicked before either re-renders can each increment the count.

```tsx
like({
  input: { id: post.id },
  optimistic: (current) => (current.likes === undefined ? undefined : { likes: current.likes + 1 }),
  persist: false,
  view: PostView,
});
```

Views that select `likes` update immediately. Views that only select other fields, such as `title`, do not re-render. If the mutation fails, fate rolls back the optimistic update.

fate reruns pending functions in submission order when confirmed data changes. Each function receives the cached record after earlier pending updates. Keep the function synchronous and pure. Cached fields can be missing. Return `undefined` to skip the update, or return one patch containing all the fields to update. The function can also read the mutation input as its second argument. Use a view or selection to request any result fields a conditional patch might update.

An object with fixed values, such as `optimistic: { archived: true }`, reapplies those values on every replay. Use a [registered updater](/docs/guide/persistence.md#actions-mutations) for offline replay. If live updates can include this mutation before its response arrives, use [versioned snapshots](/docs/integrations/server.md#optimistic-reconciliation) to prevent double counting.

The live examples use [`peekView`](/docs/guide/client-state.md#synchronous-reads-outside-components) to read the count at click time and apply a fixed patch. This can hide concurrent changes until the server responds.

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

Use the same view when reading the playlist. If a newer playlist arrives while the mutation is pending, fate keeps the newer membership when the older response arrives. Selecting just IDs preserves cached song details.

Omit `insert` and `remove` for this relationship. Those options apply a separate edit when the mutation succeeds. A song's revision cannot tell fate whether a playlist already includes that edit.

When you use `insert`, fate keeps the inserted item until the server includes it in the list. Once that happens, a newer complete, versioned array can remove it by omitting it.

For large, filtered or paginated lists, [invalidate the list](#invalidating-lists) and let the server return the current page. Use [`useRefetch`](/docs/guide/requests.md#refreshing-requests) if the change needs to appear immediately.

#### Migrating from automatic insertion

Earlier versions appended mutation results automatically. Add an `insert` option to calls that relied on that behavior. The strings `'before'` and `'after'` still enable automatic list matching, but prefer an explicit target. `'none'` is now the default.

### Removing Items from Lists

Let's say we want to move a post from the inbox to an archive. Pass the inbox list as `remove.from` and the post's view ref as `remove.node`. Use `insert` in the same call to add the post to the archive.

```tsx
await fate.mutations.post.archive({
  input: { id: postRef.id },
  optimistic: { archived: true },
  remove: { from: inbox, node: postRef },
  insert: { into: archivedPosts, position: 'before' },
});
```

The post disappears from the inbox immediately. If the mutation fails, fate rolls back both list changes. The post itself stays in the cache. Pass an array of removal objects to remove more than one item or update several lists.

```tsx
await fate.mutations.post.archive({
  input: { id: postRef.id },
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
  input: { id: postRef.id },
  invalidate: [inbox],
});
```

Use the original array or connection returned by the same client. When the mutation succeeds, fate marks the list stale and keeps its current items visible. The next `cache-first` request fetches the list again. Lists with other filters keep their cached results. To refresh the list immediately, use [`useRefetch`](/docs/guide/requests.md#refreshing-requests).

Refreshing the first page replaces the previously loaded pages. You can load more pages from the refreshed list.

### Invalidating Records

Let's add a comment to a post. If the mutation doesn't return the post's updated comment count, pass the post's view ref to `invalidate`.

```tsx
await fate.mutations.comment.add({
  input: { content, postId: postRef.id },
  invalidate: [postRef],
});
```

When the mutation succeeds, fate marks the post's cached fields stale. A `cache-first` request refreshes the fields it selects. If it selects only the title, the comment count stays stale until a request selects it. You can pass both view refs and lists to `invalidate` in the same call.

If a change arrives from another client, pass the same targets directly to `fate.invalidate`. For example, a notification may name a post that a link is still prefetching.

```tsx
fate.invalidate([fate.ref('Post', postId, PostView)]);
```

This marks the record stale even when only one view is named. A response that started before the notification cannot restore its old fields, even on a first load. Invalidation keeps cached values readable and starts no request. Use your normal refresh policy for visible data. Hide stale content explicitly when the viewer must check access again.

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

By default, fate saves all server record types. If an inbox can show private messages but should keep their contents in memory, choose which types to save on the client.

```tsx
persistence: createPersistence({
  filter: (type) => type !== 'PrivateMessage',
  key: `workspace:${workspaceId}:user:${userId}`,
  storage: createIndexedDBStorage(),
}),
```

To save only inbox items, use `filter: (type) => type === 'InboxItem'`. TypeScript infers `type` as the union of server type names registered by generated clients in your TypeScript project. For a standalone filter, import `ServerTypeName` from `@nkzw/fate`. Without a generated client, it falls back to `string`.

fate calls the filter once per registered server type when creating the client. The same decision applies to requests, fields loaded later by a view, live updates and mutation results.

An inbox item can still save a reference to a private message by ID. After a reload, a view that needs the message fetches it again. Saving stops at an excluded record. Embedded fields follow their parent. [Client state](/docs/guide/client-state.md) relationships keep only the ID for excluded types, or for all server types when `maxBytes` cannot fit the cache metadata. If refetching needs another field, load the record through its root query first.

Tabs sharing a persistence key can keep using the same filtered cache when you add, remove or rename memory-only types, as long as the included types and `hydrationScope` stay the same. Default and generated scopes can change when the schema changes.

Changing which types you save, starting to exclude types or removing the last exclusion resets the read cache. Upgrading a filtered cache from 3.1.0 or earlier also resets it once. Saved client state and compatible queued edits survive the reset. Reload older tabs before saving more changes.

The filter applies to normalized server records. Request arguments, IDs, cursors, value roots and data copied into client state can still be stored. Durable mutations save their inputs and optimistic patches. Use [`persist: false`](#skipping-persistence) for a mutation whose input must stay in memory.

When any type is excluded, fate skips raw entity selections made with `value` and keeps raw entity mutation responses out of storage because they can contain nested records. If another tab delivers a queued mutation, the waiting tab can retrieve its result from the server receipt without executing the mutation again.

### Refreshing Data

Use `maxAge` to choose how long to keep saved data. Set `requestMode: { staleAfter: 60_000 }` on the client to show restored data immediately and refresh it on a read once it's at least a minute old. Restoring data preserves its original fetch time.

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

### Cache Size

When storage reaches `maxBytes`, fate removes expired data and the least recently used saved requests. Shared objects remain available while another saved request needs them.

Pending mutations are never evicted to make room for cached data. If a new mutation cannot fit, it fails before being applied optimistically or sent to the server. Already accepted mutations can still finish, even if their saved results temporarily exceed the budget.

### Actions & Mutations

To increment a like count while offline, define the optimistic function alongside the mutation. fate stores the mutation name and input and looks up the function again after restart.

```ts
const like = mutation<Post, { id: string }, Post>('Post', {
  optimistic: (current) => (current.likes === undefined ? undefined : { likes: current.likes + 1 }),
});
```

With persistence and a [durable mutation transport](#server-deduplication) configured, select the registered updater with `optimistic: true`. Pass a view or selection that includes the fields the server should return. The saved selection stays the same across retries, even when the optimistic patch depends on changing cache data.

```tsx
const [result, like, isPending] = useFateAction(fate.actions.post.like, null);

like({
  input: { id: post.id },
  optimistic: true,
  view: PostView,
});
```

fate saves the mutation before applying the optimistic update or sending it to the server. Reloading reapplies the updater over the saved confirmed data. When the connection returns and the app is running, fate sends the mutation with the original ID.

By default, fate pauses delivery only when `navigator.onLine` is `false`. If your runtime doesn't provide that signal, fate tries to send queued mutations. To use your own connectivity check, pass `online: () => isConnected()` to `createPersistence`. If your runtime doesn't emit an `online` event, call `fate.persistence?.retry()` when connectivity returns.

Mutations are delivered in the order they were saved, one at a time per persistence key. Tabs sharing a key coordinate delivery. Temporary failures are retried. Authentication failures wait for the user to sign in again. A terminal client error rolls back the optimistic update.

For native HTTP and Void, throw `FateRequestError` with `UNAUTHORIZED` when the user needs to sign in again. Use `FORBIDDEN` in a mutation resolver to refuse that write. fate rolls back the optimistic update, keeps the failed input for inspection and continues with the next saved mutation. A 401 or 403 for the entire HTTP request still pauses delivery.

Upgrade servers before clients. Older versions of `createMutationIdempotency` report a missing or mismatched account as `FORBIDDEN`, which newer clients treat as a final refusal. The updated helper returns `UNAUTHORIZED` so delivery can resume with the original account. Custom idempotency adapters must do the same.

The mutation promise stays pending until confirmation, which can take until the user is back online. [`useFateAction`](/docs/guide/actions.md) lets users navigate away, but later calls queued on the same hook wait in memory. To save several edits offline, call `fate.mutations` directly for each edit and [wait for local persistence](#waiting-for-local-persistence). After a reload, use [Persistence State](#persistence-state) to show pending or failed changes.

We can add client fields or change computations without invalidating saved server mutations. Their recovery data contains server fields; saved client fields use [migrations](/docs/guide/client-state.md#migrations). If the server schema scope changes or a mutation is removed, fate keeps the mutation's input and marks it as failed.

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

The same option works with `fate.actions`.

#### Creating Objects Offline

Use client-generated IDs when creating objects that later offline mutations depend on. For example, creating a comment and then editing it can use the same ID for both calls.

If the server assigns IDs, wait for the creation result before sending a dependent mutation. fate does not rewrite IDs inside mutation inputs or cancel later mutations when a creation fails.

Inputs and fixed optimistic patches must be serializable. Inline callbacks require `persist: false`. For uploads, save the content first and queue a reference to it, or use `persist: false`.

### Choosing Which Mutations to Save

With native HTTP or Void, pass `durableMutations` to the generated `createFateClient` or to `createHTTPTransport`. By default, all server mutations are queued when persistence is enabled. Use `durableMutations: []` to persist only client state and cached reads, or list the server mutations that can be retried.

```ts
const client = createFateClient({
  durableMutations: ['post.like', 'post.unlike'],
  persistence,
  url: '/fate',
});
```

Other server mutations send immediately, including calls through `actions`. For an individual call, `persist: false` always sends immediately. Requesting `persist: true` for a mutation outside the list fails before sending. Only queued mutations need server deduplication.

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

### Receipt Retention

Let's say a user likes a post, but closes the app before receiving the server response. When they return, fate retries the mutation with the same ID. The server reads its saved receipt and returns the result without adding another like.

By default, a queued mutation expires after **30 days**, including time spent offline. We can change this with `mutationMaxAge` on `createPersistence`. The server's `createMutationIdempotency` also defaults to 30 days through its `maxAge` option. To allow a longer lifetime, configure both sides.

The mutation ID includes its creation time and expiry. Retries and page reloads keep the same ID, so changing the configuration only affects new mutations. The server rejects mutations from a client clock more than five minutes ahead. A clock that is behind gives the mutation less time to reach the server.

#### Cleaning Up Receipts

Save the receipt's optional `expiresAt` timestamp with its result. We can delete expired receipts once every server handling these mutations enforces expiry. Allow some extra time for differences between server clocks. For example, a daily job could delete receipts that expired more than a day ago.

This is why mutations have a fixed deadline. If we deleted a receipt while its mutation could still be retried, the server would have no way to know that it had already applied the change. Rejecting expired mutations lets us clean up receipts without applying the same mutation again.

Native HTTP delivery uses protocol version 4 for all mutations. Older native servers reject these requests before executing them. Custom durable transports must also enforce expiry and preserve the `MUTATION_EXPIRED` error (HTTP 410).

#### Handling Expired Mutations

When a mutation expires, the server returns `MUTATION_EXPIRED`, even if its receipt has already been deleted. fate rolls back the optimistic update and keeps the input in persistence with `status: 'failed'` and `failureReason: 'expired'`.

For our like button, the server may have applied the like before the user closed the app. We should refresh the post before deciding whether to offer another attempt. fate doesn't assign a new ID or retry the expired mutation automatically. After handling the failure, call `session.discard(id)` to remove it from the queue.

When the receipt and database changes share a transaction, the server applies each mutation ID at most once within its lifetime. A mutation can still expire before reaching the server. Effects outside that transaction need their own idempotency support.

#### Existing Receipts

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

Forward the entire identity on every attempt. When `identity.replayOnly` is true, the endpoint must return the saved result or a 404 without running the mutation. `createMutationIdempotency` handles this for you.

We can also send saved mutations through an existing GraphQL route. Set `durableMutations` to the supported mutation names without passing a custom `mutateDurably` adapter. fate sends each listed mutation separately, adding `@fateDurable` to the operation and its identity to `extensions.fateMutation`.

Set up the server before enabling this option. Declare `directive @fateDurable on MUTATION`, then wrap the single mutation with `createMutationIdempotency` in your execution middleware. For requests with `identity.replayOnly`, return the saved GraphQL result or a 404 without running the mutation. A server without the directive rejects the operation during GraphQL validation.

For a custom GraphQL adapter that supports only some mutations, pass `durableMutations: ['setLocale', 'updateSettings']` alongside `mutateDurably`. Other mutations send immediately. Explicit `persist: true` fails for an unsupported mutation, and previously queued calls remain saved if the adapter stops supporting them. Omitting the list means the adapter supports every mutation.

You can use persistence for cached reads and client state before adding a durable mutation adapter. Server mutations send immediately by default in that setup. Pass `persist: true` when a call must be saved before delivery. It fails before sending if persistence or the adapter is missing.

Without a durable adapter, queued mutations stay saved until the adapter is available again. Use the same list in every tab sharing a persistence key. If you narrow `durableMutations`, an excluded mutation that was never sent is marked as failed. Its input stays available for inspection or removal, and the queue continues. If delivery was already attempted, the server might have applied the change. Delivery pauses until a client that supports that mutation can recover the result using the original ID.

For GraphQL, return a standard `extensions.code` or numeric `extensions.http.status` for terminal client errors. Unrecognized execution errors remain retryable for saved mutations.

To refuse a saved GraphQL mutation permanently, return HTTP 200 with a null mutation result and a single error on the mutation field with `extensions.code: 'FORBIDDEN'`. Use `UNAUTHENTICATED` or `UNAUTHORIZED` when the user needs to sign in again. A 403 for the whole request or a `FORBIDDEN` error on a nested field keeps the mutation queued because the write may already have succeeded.

### Persistence State

Use `fate.persistence` to observe pending changes and storage errors:

```tsx
const session = fate.persistence!;
await session.ready;

const unsubscribe = session.subscribe(() => {
  const { status, error, mutations } = session.getSnapshot();
  // Show pending changes or report a storage error.
});
```

Each mutation exposes its ID, name, input, status (`queued`, `sending`, or `failed`), and last error. `getSnapshot()` also works with React's `useSyncExternalStore`.

If the initial restore fails, `ready` rejects and the snapshot reports `status: 'error'`. Reads can still use in-memory data and fetch from the server. Immediate server mutations still run. Durable mutations reject without sending, and saved client state stays protected from writes. Client state may show defaults, so check the snapshot before treating a draft as empty.

Persistence stays unavailable for that session. Create a new client to try restoring again. A later cache read failure after a successful restore can fall back to the network without disabling persistence.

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

Change `hydrationScope` when deploying incompatible data models or mutation inputs. Incompatible saved reads are discarded; incompatible queued mutations remain visible as failures so the app can handle them.

### Other Storage Backends

To use storage other than IndexedDB, implement `PersistenceStorage`:

```ts
interface PersistenceStorage {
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

`readMany` is optional. Return one value per input key in the same order, including `undefined` for missing keys. fate requests bounded batches; adapters without this method use bounded concurrent `read` calls. The IndexedDB adapter reads each batch in one transaction.

`exclusive` coordinates tabs or processes sharing storage. Different lock names must be independent and allow nesting. `subscribe` notifies other clients after a write commits; without it, clients check during delivery and explicit retries.

The IndexedDB adapter uses Web Locks to coordinate writes and mutation delivery across tabs. When Web Locks are unavailable, it queues operations for the same database and key within each tab. Writes still persist, but simultaneous edits from different tabs can overwrite each other.

Browser storage can be cleared or evicted, so choose another backend if your app needs stronger retention. Use refetching or [Live Views](/docs/guide/live-views.md) to receive fresh server data.

## Vue

_fate_ supports Vue through `vue-fate`, with the same views, requests, cache, and mutations as the React adapter. Request and view composables expose reactive Vue resources, with `<Suspense>` support for loading states.

### Installation

Install `vue-fate` in your Vue client:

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

The `client` prop accepts a plain client, a ref, a computed value, or a getter. When you switch clients, Vue updates the provider and its descendants together. Calling a resource's `ready()` after the switch waits for Vue to apply pending prop changes before reading the result. Pass a getter for inputs that can change, such as `() => request.data.value?.posts`. Passing the connection itself keeps that snapshot even after a switch.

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

Live subscriptions start when the component mounts and stop when it unmounts. Server rendering reads the data without opening a stream. In a standalone browser `effectScope()` with the app's injection context, subscriptions start immediately and stop when you call `scope.stop()`. Call `dispose()` to stop an individual resource earlier.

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

_fate_ comes with devtools that show what your client is doing while you build your app. They run as a panel in [Vite DevTools](https://devtools.vite.dev/), next to the other tools for your app.

<p align="center">
  <img alt="The fate devtools panel in Vite DevTools" src="/public/devtools.png#gh-light-mode-only" width="100%">
  <img alt="The fate devtools panel in Vite DevTools" src="/public/devtools-dark.png#gh-dark-mode-only" width="100%">
</p>

The panel shows:

- **Cache:** every normalized record, grouped by type. For each record you can see the fields fate has loaded, which fields are stale, which lists contain it, and which records refer to it. Click a reference to jump to that record.
- **Requests:** the requests your screens keep alive, their roots and arguments, the fields they select, and how many components are observing them.
- **Network:** every call fate makes through its transport (`byId`, `list`, `query`, mutations, and live subscriptions), with timing, selections, arguments, and responses or errors.
- **Lists:** connection and list state, including items, cursors, and pagination.
- **Changes:** a log of cache writes, including invalidations and optimistic updates.

From the panel you can invalidate or remove a record, log a record to the browser console (as `$fate`), and run garbage collection.

### Installation

Install the devtools and Vite DevTools as development dependencies of your client:

::: code-group

```bash [npm]
npm add -D @nkzw/fate-devtools @vitejs/devtools
```

```bash [pnpm]
pnpm add -D @nkzw/fate-devtools @vitejs/devtools
```

```bash [yarn]
yarn add -D @nkzw/fate-devtools @vitejs/devtools
```

:::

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

The devtools don't change how _fate_ behaves. When you connect a client, the devtools wrap its transport to record network activity and listen to cache changes. The page then sends snapshots to the panel over a [`BroadcastChannel`](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel). Snapshots are only sent while a panel is open. When you disconnect, the client's original transport is restored.

Because the panel and your app talk over a `BroadcastChannel`, the panel works anywhere on the same origin: in the Vite DevTools dock, in a separate tab, or in a popup. When more than one page or client is connected, use the picker in the panel's toolbar to switch between them.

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

In the full starter, set `CLIENT_DOMAIN` to your frontend origin. Hono owns credentialed CORS and applies CSRF checks to browser form submissions, including uploads. Keep [Yoga CORS](https://the-guild.dev/graphql/yoga-server/docs/features/cors) disabled when using this setup. If you add an origin, update the shared policy in `server/src/lib/origins.ts` and test both `/graphql` and `/graphql/stream`.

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

fate derives entity types, query arguments, and mutation inputs and results from the schema. Use `field` when a fate root name differs from its GraphQL query field, for example `viewer: { field: 'currentUser' }`.

TypeScript types disappear at build time. The generated client can still include type, field, argument and enum names from the schema, even for operations you haven't mapped. Generate from a public schema and enforce access on the server.

You can also define a mapping manually with [data views](/docs/integrations/server.md#data-views) and a `Root` export.

### Vite Plugin

Configure the fate Vite plugin with the GraphQL transport and point it at the mapping module:

::: code-group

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

:::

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

These types describe the fields you can select; the view exposes only the fields it selects. Connections appear as node arrays for composing views. Use `GraphQLTypes` for the original schema shapes or `GraphQLResponses` for response types with fate's `{ items, pagination }` connections.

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

fate fetches the fields from `PostView` for posts and from `UserView` for users. Checking `__typename` gives each card a ref of the right type to resolve with `useView`. The same composition works for interfaces. Each concrete type needs an `id` so fate can identify its objects in the cache.

### Creating a Client

Create the client with your GraphQL endpoint and provide it through the `FateClient` provider:

::: code-group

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

:::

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

[Deferred fields](/docs/guide/deferred-views.md) load when a component reads them. This uses ordinary GraphQL queries; incremental `@defer` responses are not supported yet.

### Streaming Batched Reads

For a server that supports GraphQL `@defer` and the `v0.2` incremental delivery protocol, enable streaming when creating your client:

```tsx
const fate = createFateClient({
  streaming: true,
  url: 'https://api.example.com/graphql',
});
```

Reads still share one HTTP request. Each read is wrapped in its own labeled `@defer` fragment and resolves when that operation's complete result arrives. Separate requests under separate Suspense boundaries can render independently, while one request continues to wait for all the data it declares.

The transport negotiates `multipart/mixed;incrementalSpec=v0.2` and also accepts complete JSON responses. Mutations continue to use ordinary JSON responses. Streaming is disabled by default; enable it only after configuring your server and verifying that your proxy forwards response chunks promptly. If a multipart response omits the `incrementalSpec` parameter, the transport retries the read-only batch once as an ordinary query before delivering any results. An explicitly unsupported protocol version or an invalid stream still produces an error.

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

Pass root arguments on the request and field arguments in the view.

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

Your GraphQL server owns subscription lifetimes. The native `live.session` option does not apply. If a subscription captures a viewer at connection time, end it when that session expires or the viewer loses access.

The starter treats topic metadata as public. It reads each changed row with the subscriber's context. Publish IDs and changed paths. For private topics, check access before subscribing to each entity or list, including deletions and invalidations. Keep private values out of cursors and shared event errors.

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

::: code-group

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

:::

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

A cursor without a page size (`after` or `before`) requests 20 items by default, including on nested Prisma and Drizzle lists. The adapter reads one additional row to determine whether another page exists.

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

A viewer's open threads belong on the viewer. Use `queryByOwner` when an ordinary relation cannot express the membership or ordering. The client can request `viewer.threads` without knowing the viewer's ID.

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

fate calls the query once per selected field in a source plan, with distinct string `ownerIds`, the field's `args`, and the same pagination window for each owner. Return a map of owner IDs to entries in display order. Apply `take` **per owner**, including the extra entry for pagination. An omitted owner gets an empty list. For a list spanning several owners, batch the membership lookup across the authorized IDs. fate batches the visible members by type across owners using the registered sources. Provide `byIds` when writing a custom source to avoid individual reads.

Forward the full resolver input so the viewer query receives pagination arguments and field errors. Subsequent pages and live refreshes read the owner by ID, so enforce access in `queryByOwner` on every read. Register a by-ID procedure for the owner when using tRPC.

```tsx
import type { SourceInput } from '@nkzw/fate/server';

const viewer = {
  type: 'User',
  resolve: ({ ctx, input }: { ctx: AppContext; input: SourceInput }) =>
    sources.resolveById({ ctx, id: ctx.userId, input, view: userDataView }),
};
```

Publish changes with `live.connection('User.threads', { id: userId }).invalidate()`. Even an edge event refreshes the list through the subscriber's query. [Authorize the scoped topic](/docs/guide/live-views.md#authorizing-subscriptions) separately from broadcasts. The generated transport marks the list as mixed automatically. For a hand-written transport, include `mixedLists: ['User.threads']`.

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

For a row like `{ id: 'p1', author: { id: 'u1' } }`, use `author: reference(user)`. If the post already includes the user data, keep using `author: user`. For a list of related records, see [custom lists on a record](#custom-lists-on-a-record).

Register exactly one source with the referenced view and a `byIds` handler in the same registry. Return rows with an `id` in any order. Enforce access in the handler and omit records the viewer can't read. A missing key or omitted row resolves to `null`. Even a selection of just `author.id` goes through the handler. Declaring a reference alone doesn't expose the user as a top-level by-ID or live operation.

fate batches distinct IDs from the visible page at each level. A source that chooses columns can read `plan.root.selectedFields` for local fields like `authorId`. The user source receives its own selection and arguments. Forward the full resolver `input` so compatible reads can share rows within a read-only native request. Each selection still runs its own field checks.

A server `memo` can select a field through a chain of references, such as `select: { author: { team: { name: true } } }`. Select a specific field, including `id` if that's all you need. Paths that mix references with embedded relations or lists aren't supported as memo dependencies.

#### Batching reads by ID

When several components read individual records, the native client can send their operations in one HTTP request. Prisma and Drizzle combine matching `byId` operations into one `byIds` lookup per source, selection and set of arguments. Drizzle splits large SQLite lookups to stay within D1’s [parameter limit](https://developers.cloudflare.com/d1/platform/limits/). Each operation receives its rows in the requested order and runs its own field checks. Requests containing a mutation skip this optimization.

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

Native request batches and live control POSTs require `Content-Type: application/json`. The built-in client sets it automatically. A missing or unsupported media type returns HTTP 415 before fate reads the body. If your app uses cookies for authentication, restrict credentialed CORS to trusted origins and keep your [CSRF protection](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) in place.

By default, `createFateServer` accepts up to 1 MiB and 250 operations per POST, including native live control requests. Set `maxBodyBytes` and `maxOperations` to positive integers to adjust these limits. The server counts bytes as the body arrives and returns HTTP 413 before running any operations if either limit is exceeded. The native client batches reads and mutations separately. Each batch has its own limits.

A native or Void request can submit up to 1,000 IDs across all `byId` operations, including duplicates. Set `maxIds` on `createFateServer` to change this limit. The server rejects the whole request with HTTP 413 and `BAD_REQUEST` before creating context or running a resolver. Split larger reads at the call site. The server never truncates the list of IDs.

Generated tRPC procedures enforce the same default per `byId` call. Set `maxIds` on `createPrismaFate`, `createDrizzleFate` or `createSourceProcedures` to adjust it. A tRPC HTTP batch can contain multiple calls.

#### Validating query and list arguments

On native and Void servers, add an optional `args` schema to a custom query or list in `createFateServer`. This uses the same validation as a mutation's `input`. You can use any Standard Schema validator or an object with a `parse(value)` method. Both can be asynchronous.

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

The schema receives the root arguments, or `{}` when omitted, and must return a plain object. The resolver receives that result as `input.args`, including defaults and transforms. With a typed Standard Schema, `InferFateAPI` uses the schema's input type and the resolver sees its output type. If validation fails, fate skips that resolver and returns `VALIDATION_ERROR` for the operation. Other reads in the batch can still succeed.

For lists, declare only the application filters. fate handles `first`, `last`, `after`, `before` and `cursor` separately and adds pagination back to the validated filters, honoring `maxPageSize`. Keep these keys out of the schema's output.

Live list subscriptions also validate filters before authorization. Void chooses its channel before the server checks the filters, so send filters in their final form. For example, trim the search term before subscribing. Void refuses a subscription if applying defaults or transforms would change its channel.

Omitting `args` keeps the existing behavior. Use a [field argument schema](#validating-field-arguments) to validate individual selections separately.

#### Reporting unexpected errors

A batch can return HTTP 200 even when one operation fails. Pass `onError` to `createFateServer` to send the original error to your monitoring service. The response to the client stays the same.

```ts
const fate = createFateServer({
  ...serverOptions,
  onError(error, { kind, name, field }) {
    logger.error({ error, kind, name, field });
  },
});
```

The second argument is a `FateServerFailure` from `@nkzw/fate/server`. Its `kind` identifies the operation or live subscription, or is `request` for failures such as creating the context. The `name` is the procedure name or entity type when available. With `fieldErrors: true`, `field` identifies the failed field path.

Each failed operation or field is reported separately, even when two operations share a source read. The metadata omits requests, inputs, arguments and record IDs. The original error can still contain sensitive data.

fate skips `FateRequestError` and `FateFieldError`. It doesn't log by default, wait for the handler to finish or propagate errors from the handler. On runtimes that stop work after sending the response, use the runtime's `waitUntil` API to keep asynchronous reporting alive.

#### Limiting request complexity

Even without a cost estimate, native requests and live controls allow at most 64 fields per path and 16,384 path segments per operation, counting repeated paths. Mixed lists enforce the same structural limits. Each read operation can use up to 64 alias groups across all mixed-list members and nested reads. A group contains fields that can be requested together without conflicting aliases. Selections without aliases don't use this budget. Split larger selections across requests.

A page size limit applies to each list separately. A request for 100 posts with 100 comments each can still return 10,000 comments. Set `complexity` on `createFateServer` to limit the combined work of a native HTTP request, including requests through [Void](/docs/integrations/void.md#server-setup).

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

All three limits are optional positive safe integers. New HTTP and Void projects use the values above. The Prisma and Drizzle tRPC starters also cap pages at 120 items, HTTP batches at 32 operations and request bodies at 1 MiB. Existing applications need to set their own limits. When you omit `complexity`, fate skips the cost estimate.

| Limit        | What fate counts                                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `depth`      | The longest selection path. The operation root has depth 1.                                                                                     |
| `breadth`    | The total number of operation roots and selected fields in the batch. Shared paths count once per operation. Distinct aliases count separately. |
| `complexity` | The same roots and fields, weighted by the estimated number of records at each level.                                                           |

For example, requesting two posts with three comments each and selecting only `comments.id` has depth 3 and breadth 3. Its complexity is **14** — two posts, six comments and six comment IDs. Adding `comments.body` costs six more units because the two fields share the same comments.

The cost estimate uses the page size after applying `maxPageSize` to `first`, `last` or the default. A by-ID read uses the number of IDs. Each multiplier is at least one. For an unpaginated nested relation with no `maxPageSize`, fate estimates ten rows, and the actual result can be larger. Set [a page size limit](#limiting-page-sizes) to bound these relations. For mixed lists, fate counts all selected type branches conservatively.

The complexity estimate includes fields read by server memos. A memo and an explicit selection of the same field on the same view share that cost. Only explicit selections count toward depth and breadth.

The estimate uses registered data views. For custom queries and lists, declare the result `type` when there is no matching root, and set `defaultSize` if a custom list uses a different default. Fields without a known view still count, but fate cannot infer the work inside a resolver. Limit expensive custom queries in the resolver too.

If any limit is exceeded, fate rejects the entire batch with `BAD_REQUEST` before running context, resolvers or mutations. Size the limits for the operations your busiest page batches together, including any live recovery reads.

Native live subscriptions are checked when registered or resumed. Each subscription selects one event record, including any nested lists. The server does no complexity accounting during event delivery. An oversized live control batch receives HTTP 413 so the client can retry in smaller groups. A single over-budget subscription receives HTTP 400. Unsubscribing is free.

#### Limiting page sizes

Pass `maxPageSize: 500` to `createFateServer` to allow up to 500 items per page. The maximum is optional. It applies independently to each root or nested connection, including mixed lists and lists queried by owner. If a read or mutation requests `first: 1000` with a limit of 500, fate returns up to 500 items. Use `hasNext` and `nextCursor` to continue. The same rule applies to `last` with `hasPrevious` and `previousCursor`. Invalid arguments such as negative sizes or specifying both `first` and `last` still fail with `BAD_REQUEST`.

With a maximum configured, nested lists without pagination arguments get up to 20 items, or fewer if the maximum is smaller. Without a maximum those unpaginated nested relations still return all rows.

You can set the same option on the Prisma and Drizzle adapters, including `createPrismaFate` and `createDrizzleFate`. When both server and adapter specify a maximum, the smaller one applies. Standalone resolvers accept `createResolver({ maxPageSize, ... })` and tRPC procedures can use `withConnection(procedure, { maxPageSize })`.

With `maxPageSize`, each native or Void mutation needs a registered data view for its result `type`. A view registered only on the source adapter is enough. It does not need a public by-ID endpoint. Before calling the mutation resolver, fate caps list sizes in `selectionArgs`, including lists read by server memos. Forward `select` and `selectionArgs` together so the adapter uses the same defaults. Durable retries look up existing receipts before checking the result window. The batch complexity check still applies to the whole request.

Forward the resolver's `input` when reading through a source. With a maximum configured, custom native list resolvers, `withConnection` queries and mixed list queries receive the effective `first` or `last` in their arguments, even if the caller omitted the size. For custom database queries, honor the supplied `take` (including the lookahead row) or enforce your own limit. A page limit does not bound the total work of an entire request.

After a gap in live events, fate refreshes the rows loaded on each side of the list’s starting cursor. It requests the loaded range together where possible and follows fresh cursors if the server caps a page. Shared previews may need separate pages to preserve their pagination cursors. Readers keep the previous rows until the refresh completes.

The native HTTP transport sends enlarged recovery reads separately so they cannot consume another request’s complexity budget. If the server rejects a larger read with HTTP 400 or 413, fate retries at the original page size and uses that size for the rest of the recovery.

Configure the Vite plugin with the native transport:

::: code-group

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

:::

Client generation runs the server module in Node. It uses your Vite aliases, `ssr.noExternal` rules, and the `resolveId` and `load` hooks of active app plugins to load virtual modules. Keep runtime-only work such as [accessing Worker bindings](/docs/integrations/cloudflare.md#worker-bindings-during-client-generation) inside request handlers.

With the native transport, the Vite plugin handles the HTTP transport setup. If you need to create a client manually, use `createFateClient` with the same route:

::: code-group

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

:::

The native and Void clients group calls made in the same turn into one HTTP request for reads and another for mutations. An over-budget read cannot reject a simultaneous mutation. Mutations in the same batch share a complexity budget. The two requests can finish in either order, so await a mutation before issuing a read that depends on it. The `/fate/live` route is used for [Live Views](/docs/guide/live-views.md).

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

Native HTTP mutation resolvers receive a `mutationId` for a [functional optimistic update](/docs/guide/actions.md#optimistic-updates) or a durable mutation. Record the ID with the database write and use `withOptimisticSnapshot` from `@nkzw/fate` to attach metadata to the entity record returned by a mutation, a read, or a live source.

```ts
return withOptimisticSnapshot(post, {
  appliedMutationIds,
  revision: postRevision,
});
```

Use an increasing revision for each entity. Read the entity and its applied mutation IDs from the same committed state. Include the IDs of any operations the viewer might still have pending whose effects are already reflected in the snapshot. Scope those IDs to the authorized viewer. fate uses the revision to reject older values and the IDs to avoid replaying an operation already reflected in the cache.

An acknowledgement applies to the fields carried by the snapshot. Send dependent fields together when a multi-field updater needs them at the same revision. Custom transports can return the same versioned records and read immediate mutation IDs from the `MutationContext` argument to `mutate`. Durable delivery reuses the ID from `MutationIdentity`.

For deletes, publish the deletion's revision with `live.delete('Post', id, { revision })`. Custom transports pass it as the second argument to `onDelete`. fate retains the deletion revision for pending mutations, including across offline restart. A recreated record needs a higher revision.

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

fate combines columns from two selections of the same relation only when their filters, ordering and pagination agree. Reuse the same object for shared options such as `where`. Separate objects are treated as independent requirements. Check membership separately when a view also displays a filtered or paginated member list.

Use the Prisma adapter when two memos count the same relation with different filters. The adapter fetches separate counts. A manual `createResolver` read cannot satisfy both from one Prisma `_count` value and will throw.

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

The Drizzle adapter loads the selected fields and relations for you. By default,
nested pagination queries each parent separately. On databases that support
window functions, set `nestedPaginationBatching: true` to group parents into
window queries, including cursor-based and many-to-many pages. Each query
returns at most the requested page size plus one row per parent. Large parent
sets are split into bounded batches.

Independent sibling relations load concurrently. Nested hydration shares a limit
of 10 active database queries across sibling and recursive relations in each
source fetch; set `nestedPaginationConcurrency` to match your database pool. Query slots are released
before recursively hydrating children.

Both paths preserve the same ordering, cursors, and page metadata.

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

A resolver, its `authorize.check`, and its dynamic `select` receive only the arguments declared on that field. If the field has no arguments, `args` is `undefined`. The same rule applies to `memo`. Keep root filters on `input.args` and forward the entire `input` to source adapters so they receive `input.selectionArgs` too. See [Upgrading to fate 3.0](/docs/guide/upgrading-to-3.md) for examples.

A source must return each input requested by a resolver's `select` before fate can run its authorization check or `resolve` callback. A database `null` is valid. A missing key or `undefined` is an error. Drizzle accepts column selections only and checks them at setup, or before the query for dynamic selections.

Independent resolver fields on a record run concurrently. Each field waits for its own authorization check. Sibling resolvers see the same source record, so use `memo` with an explicit `select` for computations that depend on other fields. Memos run after resolvers, and independent memos can run together.

The result of a server `memo` or `resolver` always replaces the stored value of the same name. JSON omits fields that resolve to `undefined`. For field-level access control, use `authorize.check`. Only `true` allows the field to resolve. On denial, fate skips `resolve` and sends an explicit `null`.

Data views can define computed fields with their own data dependencies. Let's say we want to show a user's email only to that user, and include a comment count on each post. We can define both fields with `memo`:

```tsx
import { memo, count } from '@nkzw/fate/server';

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

When a memo selects its own name, as in `email: true` above, it reads the stored column. In any other memo on that view, `email: true` reads the result of the `email` memo, including `null` when access is denied. This works even when the client never asks for `email`. Dependencies run once per record and stay out of the response unless selected.

Read these values from the second argument of `resolve`. The first argument gives server code access to the source record. Annotating it with `UserItem` or `PostItem` lets TypeScript infer dependency types from the stored fields. Handle any changes in type or nullability introduced by computed fields.

Select specific fields on a relationship. For example, `select: { author: { name: true } }` gives the resolver `author.name` and keeps other fields private. TypeScript flags whole relationships such as `author: true` when it can infer the view and selection. The server also checks dependencies when planning a request.

`field()` is deprecated and will be removed in fate 4.0. Replace `select: { name: field('author.name') }` with the nested selection above and read `author.name` instead of `name`. For a different result name, import `alias` from `@nkzw/fate/server` and use `select: { headline: alias('title', true) }`. The same syntax works for [client computed fields](/docs/guide/client-state.md#computed-fields).

With `maxPageSize` enabled, a list dependency such as `select: { comments: { id: true } }` reads a [bounded page](#limiting-page-sizes), even when the client selects only the memo. The resolver receives an array of objects with an `id` each. Use `count('comments')` for the total.

#### Validating field arguments

Add `args` to a server `resolver` or `memo` to validate arguments for that field. Use a Standard Schema validator or an object with a `parse(value)` method. The schema receives `{}` when the client omits the arguments and must return a plain object.

```ts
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

The resolver's dynamic `select`, the field's `authorize.check` and `resolve` share the parsed arguments. A memo receives them after `ctx`, as its fourth parameter. Let TypeScript infer the schema's output by annotating the row parameter as shown above. Fields without a schema still receive the original arguments.

Native and Void servers validate each selected field once per path, including aliases and memo dependencies. Invalid arguments return `VALIDATION_ERROR` for that operation before a source read or mutation runs. Native live subscriptions validate when subscribing and reuse the result across events.

For custom operations, register the result view, declare the result type and forward `selectionArgs` unchanged to the source or `createResolver`. This lets fate prepare asynchronous schemas before calling your resolver. Standalone source plans and direct calls to `createResolver` without a prepared selection require synchronous schemas.

#### Authorizing a field

Both `memo` and `resolver` accept an `authorize` object. The check receives the stored `id`, the context and the field's arguments. If the decision also depends on a stored column such as the post's owner, declare it in `authorize.select`.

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

Here the check sees only `{ id, ownerId }`. It sees the stored owner even when another field computes a different `ownerId`. The client cannot change those inputs by selecting extra fields. A column requested only for authorization stays out of the response and other field callbacks. Declare dependencies for `resolve` separately in the field's own `select`.

Use flat scalar columns, including dates. A source must return the stored ID and every requested column. A missing or `undefined` value fails the request before the check runs. A nullable column can contain `null`, so handle it explicitly. Custom sources should read the fields in `plan.root.selectedFields` and the corresponding nested plans.

##### Migrating existing checks

The callback form `authorize: (row, ctx) => …` is deprecated and still receives the existing source record, which can vary with the selection and include earlier field results. Upgrading alone leaves those checks unchanged. Development builds warn when a view declares a legacy callback.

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

::: code-group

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

:::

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

`moduleName` is the import specifier **from the generated file** to your server module. Set `clientModule` to `'react-fate'` or `'vue-fate'` for those adapters. It defaults to `'@nkzw/fate'`.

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

::: code-group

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

:::

_And you are all set. Happy building!_

## Void Integration

`void-fate` is the [Void](https://void.cloud) adapter for fate. Deploy your app directly to your own Cloudflare account or to the Void platform with the same integration.

### New Project

For a new Void app, start from the Void template. It includes the client, Void routes, Drizzle setup, live transport, auth wiring, and generated fate client setup.

```sh
vp create fate -- --template void
```

Use Vue instead of React with:

```sh
vp create fate -- --template void --framework vue
```

### Existing Project

`void-fate` requires Void 1.17.0 or later. Use the same version of `void` and your framework adapter (`@void/react` or `@void/vue`).

::: code-group

```sh [React]
pnpm add @nkzw/fate react-fate void-fate void @void/react
```

```sh [Vue]
pnpm add @nkzw/fate vue-fate void-fate void @void/vue
```

:::

### Vite

Use the framework adapter's Vite plugin with the Void transport:

::: code-group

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

:::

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

To limit the work in each Void RPC request, add `complexity: { breadth: 300, complexity: 20_000, depth: 20 }` to `createFateServer`. The [native request limits](/docs/integrations/server.md#limiting-request-complexity) apply to the entire batch, including reads triggered by live events. Void topic subscriptions carry no field selections, so they have no separate selection cost.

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

Void handles subscriptions separately from fate RPCs. Install `onSubscribe` to enforce `live.authorize` on the stream. Without a policy the hook denies every topic. The starter makes posts and comments public. For private posts, [scope the source and restrict live topics](/docs/integrations/server.md#row-level-read-access) together. Only enable `allowAnonymousControl` for public streams. See [Authorizing subscriptions](/docs/guide/live-views.md#authorizing-subscriptions) for root lists and broadcasts.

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

In a webhook or background job, use `createVoidFatePublisher` with the same stream as the live route. Await each publish to handle failures. If your runtime supplies an explicit environment, pass `fateStream.withEnv(env)`.

```ts
import { createVoidFatePublisher } from 'void-fate/server';
import { fateStream } from './live.ts';

const publisher = createVoidFatePublisher(fateStream);

export async function notifyPostChanged(id: string) {
  await publisher.update('Post', id, { changed: ['likes'] });
}
```

Keep using `live` from `createVoidFateLive()` in mutations. The route waits for pending publishes and preserves the mutation result if a publish fails. Calling `live` outside a route or `withContext` drops the update and logs an error once per instance.

### Layout

Wrap your app with the Void fate client for your framework. It creates and
provides the fate client through the matching adapter.

::: code-group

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

:::

`userId` is optional, but passing it lets the client be recreated when the
signed-in user changes. Browser requests include credentials when a `userId` is
present.

In React, put the page's `Suspense` boundary inside `VoidFateClient`. This lets React commit an account change and disconnect the previous user's live stream and mutation queue while the new page loads. If the boundary wraps the provider, React can keep the previous session active until the new page is ready. When the boundary must wrap the provider, key that boundary by account.

### Client State

Pass your [client schema and mutations](/docs/guide/client-state.md) to `VoidFateClient` to make client-only data like drafts available before the first read. Define them outside the component so their identities stay stable. Changing either creates a new client.

```tsx
<VoidFateClient clientSchema={schema} clientMutations={defineMutations} persistence userId={userId}>
  {children}
</VoidFateClient>
```

The schema is part of the hydration scope. Pass the same `clientSchema` to `prefetch` and `prefetchPage`, even when the loader only requests server data. Include `clientMutations` if the loader uses them.

```ts
const result = await prefetchPage(c, (fate) => fate.request(request), { clientSchema: schema });
```

Use [`ClientOf` and `ClientRegistration`](/docs/guide/client-state.md#typed-mutation-helpers) to type the hooks and loader client. Pass `ReturnType<typeof createFateClient>` from `react-fate/client` as the third argument to `ClientOf` to keep the generated server types.

### Persistence

[Persistence](/docs/guide/persistence.md) keeps loaded data across page reloads and queues mutations while a user is offline. Queuing server mutations requires a table for mutation receipts and the server's idempotency store.

#### Client

Pass `persistence` to `VoidFateClient`:

::: code-group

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

:::

The client saves data in IndexedDB for the signed-in user, under the key `void-fate:user:<userId>`. Nothing is saved without a `userId` or during server rendering. When the [layout](#layout) commits a user change, the previous session stops delivering mutations. That user's saved data and queued mutations stay on the device for their next sign-in.

To keep drafts and cached reads on disk while sending all server mutations immediately, pass `durableMutations={[]}`. This requires no receipts table. To queue only certain mutations, list their generated names, such as `durableMutations={['post.like']}`. In Vue, set the same option on `createFateClient`. Omitting the list keeps all server mutations eligible for persistence.

To change the defaults, pass options instead of `true`. They are the same as for [`createPersistence`](/docs/guide/persistence.md#client-setup), plus `name` for the IndexedDB database and an optional `key`:

```tsx
<VoidFateClient
  origin={origin}
  persistence={{ key: `app:user:${userId}`, maxAge: 3 * 24 * 60 * 60 * 1000 }}
  userId={userId}
>
  {children}
</VoidFateClient>
```

Use [`filter`](/docs/guide/persistence.md#filtering-server-records) to keep selected server record types in memory. Define the function outside the component so renders reuse the same client.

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

Durable mutations need a table for their receipts. Re-export it from your schema for your database:

::: code-group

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

:::

Then run `vp exec void db generate`, and review and commit the migration.

#### Server

Once persistence is on, the client sends mutations durably, and a server without an idempotency store rejects them. Add `createVoidMutationIdempotency` to your fate server:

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

`scope` must return exactly the client's persistence key for the signed-in user. If you pass a custom `key` to `VoidFateClient`, return the same value here. The server rejects mutations from any other scope.

#### PostgreSQL and MySQL

On PostgreSQL and MySQL, each durable mutation runs in a database transaction with its receipt. A retry waits for the first attempt to finish and then returns its saved result, and a mutation that throws leaves no changes behind.

The resolver's `ctx.db` is that transaction. Resolvers must write through `ctx.db`, not the `db` imported from `void/db`. When you read results through the Drizzle source adapter, give it the context's database so it sees the mutation's writes:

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

D1 cannot hold a transaction open while a resolver runs. Instead, the store claims the mutation, runs the resolver, and then saves its receipt. A retry that arrives while the first attempt is still running gets an error, and the client tries again later.

If a request stops after the resolver ran but before the receipt was saved, a retry 30 seconds later runs the resolver again. On D1, a durable mutation must be safe to run twice. Setting a field, deleting a record, or inserting a record with a client-generated ID are safe. Adding to a count, appending without an ID, or sending a message are not. Adjust the delay with `claimTimeout`.

#### Skipping Persistence

Writes outside your database aren't part of the receipt, so a retry can repeat them. Pass `persist: false` for mutations that upload to Void storage, write to KV or Durable Objects, call other services, or, on D1, aren't safe to repeat:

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

Prefetch a page's data in its loader with `prefetch`. It creates a fresh fate client for the request, runs your callback, and returns a `snapshot` of everything it loaded along with the callback's return value:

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

A root requested by ID returns a ref even when the record doesn't exist, and reading that ref throws a `NOT_FOUND` error. `orMissing` runs a read and returns `null` for missing records instead. Other errors are rethrown.

Server rendering calls your fate server directly, so `prefetch` uses the request's session. If your fate server's context reads request headers, pass them as `headers` in the second argument.

#### Pages

`FatePage` renders a page from the loader's snapshot on a full page load, and from the browser's own data on client navigations:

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

Pass the request mode to `useRequest`. `FatePage` renders depending on `status`:

| Status        | Renders                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `found`       | On a full page load, the page from `snapshot` with `cache-first`, without fetching again. On a client navigation, the same as `navigated`. |
| `navigated`   | The page with `stale-while-revalidate`, showing `preview` while it loads.                                                                  |
| `missing`     | `missing`.                                                                                                                                 |
| `unavailable` | `unavailable`.                                                                                                                             |

A snapshot that arrives with a client navigation may be older than the browser's data, for example after a mutation, so `FatePage` doesn't use it: client navigations fetch in the browser, and the loader's `prefetch` is wasted work there. If the page reads a missing record, `FatePage` shows `missing`, and other errors reach your app's error boundary.

Pass `available={false}` to show `unavailable` for any status, for example while signed out.

`preview` is usually drawn from data already in the cache, such as the post's card from a list. If it suspends, `FatePage` shows `fallback`, or the nearest `Suspense` boundary when you don't pass one. `FatePage` never draws its own loading UI.

`navigated` pages require `record`, which identifies the record the page shows. When it changes, the page starts fresh. Moving from one post to another shows the preview again and clears an earlier `missing` state. While `record` stays the same, the page keeps its state and its request mode, even when a refresh or an action brings a new snapshot or changes the status between `found` and `navigated`. The new snapshot isn't used, and the page keeps showing the browser's data. Pass `record` on `found` pages too: without it, `FatePage` identifies the page by its snapshot, so each new snapshot starts the page fresh.

#### Prefetching client navigations

For React pages that read from fate in the browser, use `prefetchPage` in the loader. It runs the same callback as `prefetch` on a full load and returns `null` for a client navigation or link prefetch. Keep any authorization checks outside the callback.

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

Use the same request in the page's `prefetch` export and in `usePageRequest`. The React Vite plugin supplies `context.fate` when you set `transport: 'void'`. Mount one `VoidFateClient` above the pages in your router.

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

Set `requestMode` on `VoidFateClient` to choose a [default request mode](/docs/guide/requests.md#request-modes), for example by passing `{ staleAfter: 60_000 }`. Equivalent inline values keep the same client. Changing the policy creates a new client.

`usePageRequest` inherits the nearest `FatePage` mode and uses the client default outside a page. Pass `{ mode }` to override the inherited mode. During a Void prefetch visit, the hook shares the visit's revalidation unless the effective mode is `network-only`. Plain `useRequest` uses the client default unless you pass a mode.

If your app already owns a fate client, pass it to `<VoidFateClient client={client}>`. This registers that same instance with the router. Your app remains responsible for connecting persistence and closing live subscriptions. Change the provider’s React `key` when the account changes so private local state stays with its owner. Without the react-fate Vite plugin, set `prefetch.context` to `'void-fate/prefetch-context'` in the Void React plugin.

When Void releases a prefetch, fate cancels pending requests that the page did not use. A request shared with a page keeps running.

A new prefetch normally makes a network request. To reuse a recent result, pass `{ mode: { staleAfter: 30_000 } }` as the third argument to `context.fate.request`. Each visit checks the age on its first read. If the data needs refreshing, the prefetch waits for the refresh while `usePageRequest` can display cached data.

The optional `clientProps` export lets Void skip the page loader on a visit. Omit it when you need a server redirect, permissions check or other loader data. Always enforce permissions in the fate server.

The browser shares pending and completed requests for the same client, selection, variables and `persist.maxAge` during the visit. A partial prefetch still lets the page revalidate. Void releases the prefetched data when it discards the prefetch, and mounted readers keep their own data alive.

#### Hydration

On a full page load, the page's snapshot takes precedence over data `VoidFateClient` restored from disk, which is older. The snapshot replaces restored fields, lists and requests, and keeps anything the browser fetched, wrote or mutated since the page loaded.

`FatePage` hydrates the snapshot with `FateHydrate`, which you can also use on its own for a part of your tree that reads a snapshot. `FateHydrate` doesn't pick a request mode: requests inside it read the snapshot on a full page load, and on client navigations it leaves the client as it is. Prefer `FatePage`, which passes its children the right mode for each case.

#### Security

- Render through `VoidFateClient`, which gives each server render its own fate client. A client shared between requests would mix data between users.
- The snapshot contains everything `load` fetched with the request's session and the `headers` you pass `prefetch`, and is sent to the browser. Only forward the requesting user's own credentials.
- Don't prerender or cache pages that call `prefetch` with a session, for example with ISR. The cached HTML and snapshot would show one user's data to others.

### Custom Paths

The default route pair is `/fate` and `/fate-live`. If your Void app uses
different paths, update your route filenames and configure the matching client paths.

::: code-group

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

:::

Make sure your route filenames match the paths passed to the client.

### Live Transport

Void distributes live updates across requests and connected clients. It tracks a cursor per topic without storing event history.

Void owns the stream, so native `live.session` settings do not apply. For private streams, identify the connection owner and [authorize each subscription](#routes). On Void versions with `revoke`, call `await fateStream.revoke(topic, owner)` to end that owner's subscriptions to a particular topic across tabs. This leaves other topics active. Enforce session lifetime in the Void transport.

Pass `eventSource` to `VoidFateClient` or the generated `createFateClient` to supply your own `EventSource` constructor. Keep the constructor stable across renders. Use `releaseHiddenAfter` to change how long Void keeps a hidden tab's stream open. The default is 60,000 milliseconds. Pass `0` to release it immediately or `false` to keep it open.

Pass `onLiveStatus` to either client to show one reconnect message for all live views. The callback starts with the first subscription. Replacing it on a React render keeps the same client and stream.

```tsx
<VoidFateClient
  onLiveStatus={(status) => setRetryAt(status.state === 'retrying' ? status.retryAt : null)}
>
  {children}
</VoidFateClient>
```

The shared stream reports `connecting`, `open`, `retrying`, `paused` while waiting for a hidden tab, and `closed` when the last subscription ends or the client closes. `retryAt` is a timestamp in milliseconds. See [Void’s connection status guide](https://void.cloud/guide/live#connection-status).

An open stream can still have individual topics retrying or refused. When a subscription resumes, fate uses Void's per-topic `onStatus` callback to refresh the record or loaded list window if Void reports missed events. With an older server that cannot compare topic cursors, the client requests a refresh on every successful resubscription.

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

Add `--framework vue` to the create command to use Vue instead of React.

### Worker bindings during client generation

You can import `env`, `exports`, and `waitUntil` from `cloudflare:workers` at the top of a server module. Read bindings inside a resolver or request handler, when the Worker is running.

```ts
import { env } from 'cloudflare:workers';

export function getDatabase() {
  return env.DB;
}
```

fate evaluates the server module in Node to generate the client. If your Vite plugins supply `cloudflare:workers`, fate uses that module. Otherwise, the generation runner allows these imports and throws if you access a binding during initialization. For example, a top-level `const db = env.DB` would fail. The deployed Worker uses Cloudflare's module.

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

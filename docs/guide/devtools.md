# Devtools

Why does opening a post send another request when we just loaded the feed? You can inspect the post and see which fields you've already loaded in the fate panel in [Vite DevTools](https://devtools.vite.dev/).

<p align="center">
  <img alt="The fate devtools panel in Vite DevTools" src="/public/devtools.png#gh-light-mode-only" width="100%">
  <img alt="The fate devtools panel in Vite DevTools" src="/public/devtools-dark.png#gh-dark-mode-only" width="100%">
</p>

## Following a request

Open the feed in your app and select **Requests**. Find the request for `posts`. You can see its arguments, the fields you selected and how many components are using the request.

Let's say `PostView` selects `title`, but the detail page also displays `content`.

1. Open **Cache** and find a `Post` by its ID. Check whether `content` is missing or marked stale. You can also follow a reference to the author or see which lists contain this post.
2. Open the post in your app. In **Network**, look at the fields fate requested, how long it took and what the server returned. You'll also see mutations, subscriptions and any errors.
3. Go back to **Cache**. You should now see `content` on the same post. You can log the record to the browser console as `$fate`, invalidate it or remove it to try the request again.

To follow an optimistic update, click “Like” and open **Changes**. To see which posts you loaded when you clicked “Load more”, open **Lists** and check the items and cursors. You can also run garbage collection from the panel.

## Installation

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

## Vite Plugin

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

## Connecting a Client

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

## Server-Rendered Apps

Vite DevTools adds its dock to pages through Vite's HTML transform. Frameworks that render HTML on the server, such as [Void](/integrations/void), don't run that transform, so load the dock yourself in development:

```ts
if (import.meta.env.DEV && typeof document !== 'undefined') {
  const script = document.createElement('script');
  script.type = 'module';
  script.src = '/__devtools/embedded.js';
  document.head.append(script);
}
```

The first time you open Vite DevTools in a browser, it asks you to authorize that browser with a code printed in your terminal.

## How It Works

Open the app and the panel in separate tabs on the same origin. You'll see the same updates as you would in the Vite DevTools dock. Use the picker in the toolbar to switch between open pages and clients.

When you connect a client, the devtools listen for cache changes and wrap the transport to record network activity. They send updates over a [`BroadcastChannel`](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel) only while a panel is open. Disconnecting restores the original transport.

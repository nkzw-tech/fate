// Import styles directly so Void can include them in the initial HTML.
import '@nkzw/design/apollo.css';
import '@nkzw/design/cards.css';
import { Page } from '@nkzw/design';
import { FateDevtools } from '@nkzw/fate-devtools/react';
import '../../feed.css';
import Stack, { VStack } from '@nkzw/stack';
import { httpBatchLink } from '@trpc/client';
import { ReactNode, Suspense, useMemo } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { FateClient } from 'react-fate';
import { createFateClient } from 'react-fate/client';
import env from '../src/lib/env.tsx';
import { withClientState } from '../src/state.ts';
import Error from '../src/ui/Error.tsx';
import Header from '../src/ui/Header.tsx';
import AuthClient from '../src/user/AuthClient.tsx';

const transport = import.meta.env.VITE_FATE_TRANSPORT;

// Void renders HTML on the server, so Vite DevTools cannot inject its dock. Load it manually.
if (
  import.meta.env.DEV &&
  typeof document !== 'undefined' &&
  !document.querySelector('script[src="/__devtools/embedded.js"]')
) {
  const script = document.createElement('script');
  script.type = 'module';
  script.src = '/__devtools/embedded.js';
  document.head.insertAdjacentElement('beforeend', script);
}

const Thinking = () => (
  <VStack as="main" gap={32}>
    <Stack center className="muted" verticalPadding={48}>
      Thinking...
    </Stack>
  </VStack>
);

export default function Layout({ children }: { children: ReactNode }) {
  const { data: session, isPending } = AuthClient.useSession();
  const userId = session?.user.id;

  const fate = useMemo(() => {
    const credentialFetch = userId
      ? (input: string | URL | Request, init?: RequestInit) =>
          fetch(input, {
            ...init,
            credentials: 'include',
          })
      : undefined;

    const serverUrl = env('SERVER_URL');
    return withClientState(
      createFateClient(
        (transport === 'graphql'
          ? {
              fetch: credentialFetch,
              streaming: true,
              url: `${serverUrl}/graphql`,
            }
          : transport === 'native'
            ? {
                fetch: credentialFetch,
                liveUrl: `${serverUrl}/fate/live`,
                url: `${serverUrl}/fate/rpc`,
              }
            : {
                ...(credentialFetch ? { fetch: credentialFetch } : null),
                links: [
                  httpBatchLink({
                    fetch: (input, init) =>
                      fetch(input, {
                        ...init,
                        credentials: userId ? 'include' : undefined,
                      }),
                    maxItems: 32,
                    url: `${serverUrl}/trpc`,
                  }),
                ],
                liveUrl: `${serverUrl}/fate`,
              }) as Parameters<typeof createFateClient>[0],
      ),
    );
  }, [userId]);

  return (
    <div className="app" data-nkzw="auto">
      <Page width="wide">
        <Header />
        {isPending ? (
          <Thinking />
        ) : (
          <FateClient client={fate} key={userId}>
            {import.meta.env.DEV && <FateDevtools />}
            <ErrorBoundary
              fallbackRender={({ error }) => (
                <VStack as="main" gap={32}>
                  <Error error={error} />
                </VStack>
              )}
            >
              <Suspense fallback={<Thinking />}>{children}</Suspense>
            </ErrorBoundary>
          </FateClient>
        )}
      </Page>
    </div>
  );
}

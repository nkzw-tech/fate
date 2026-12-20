import '../src/App.css';
import { FateDevtools } from '@nkzw/fate-devtools/react';
import Stack from '@nkzw/stack';
import { httpBatchLink } from '@trpc/client';
import { ReactNode, Suspense, useMemo } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { FateClient } from 'react-fate';
import { createFateClient } from 'react-fate/client';
import env from '../src/lib/env.tsx';
import { withClientState } from '../src/state.ts';
import Card from '../src/ui/Card.tsx';
import Error from '../src/ui/Error.tsx';
import Header from '../src/ui/Header.tsx';
import Section from '../src/ui/Section.tsx';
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
  <Section>
    <Stack center className="animate-pulse text-gray-500 italic" verticalPadding={48}>
      Thinking...
    </Stack>
  </Section>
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
    <div className="min-h-screen bg-background text-foreground">
      <div className="min-h-screen bg-[radial-gradient(circle_at_20%_20%,rgba(59,130,246,0.08),transparent_35%),radial-gradient(circle_at_80%_0,rgba(99,102,241,0.08),transparent_28%)]">
        <Header />
        {isPending ? (
          <Thinking />
        ) : (
          <FateClient client={fate} key={userId}>
            {import.meta.env.DEV && <FateDevtools />}
            <ErrorBoundary
              fallbackRender={({ error }) => (
                <Section>
                  <Card>
                    <Error error={error} />
                  </Card>
                </Section>
              )}
            >
              <Suspense fallback={<Thinking />}>{children}</Suspense>
            </ErrorBoundary>
          </FateClient>
        )}
      </div>
    </div>
  );
}

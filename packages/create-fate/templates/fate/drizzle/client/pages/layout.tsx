/// <reference types="fbtee/ReactTypes.d.ts" />
// Import styles directly so Void can include them in the initial HTML.
import '@nkzw/design/apollo.css';
import '@nkzw/design/cards.css';
import { Page } from '@nkzw/design';
import Stack, { VStack } from '@nkzw/stack';
import '../src/feed.css';
import { httpBatchLink } from '@trpc/client';
import { ReactNode, Suspense, useMemo } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { FateClient } from 'react-fate';
import { createFateClient } from 'react-fate/client';
import env from '../src/lib/env.tsx';
import LocaleContext from '../src/lib/LocaleContext.tsx';
import Error from '../src/ui/Error.tsx';
import Header from '../src/ui/Header.tsx';
import AuthClient from '../src/user/AuthClient.tsx';

const Thinking = () => (
  <VStack as="main" gap={32}>
    <Stack center className="muted" verticalPadding={48}>
      <fbt desc="Text for thinking/loading screen">Thinking...</fbt>
    </Stack>
  </VStack>
);

export default function Layout({ children }: { children: ReactNode }) {
  const { data: session, isPending } = AuthClient.useSession();
  const userId = session?.user.id;

  const fate = useMemo(
    () =>
      createFateClient({
        links: [
          httpBatchLink({
            fetch: (input, init) =>
              fetch(input, {
                ...init,
                credentials: userId ? 'include' : undefined,
              }),
            maxItems: 32,
            url: `${env('SERVER_URL')}/trpc`,
          }),
        ],
        liveUrl: `${env('SERVER_URL')}/fate`,
        ...(userId
          ? {
              fetch: (input: RequestInfo | URL, init?: RequestInit) =>
                fetch(input, {
                  ...init,
                  credentials: 'include',
                }),
            }
          : null),
      }),
    [userId],
  );

  return (
    <LocaleContext>
      <div className="app" data-nkzw="auto">
        <Page width="standard">
          <Header />
          {isPending ? (
            <Thinking />
          ) : (
            <FateClient client={fate} key={userId}>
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
    </LocaleContext>
  );
}

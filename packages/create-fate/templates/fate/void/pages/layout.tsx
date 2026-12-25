// Import styles directly so Void can include them in the initial HTML.
import '@nkzw/design/apollo.css';
import '@nkzw/design/cards.css';
import { Page } from '@nkzw/design';
import Stack, { VStack } from '@nkzw/stack';
import '../src/feed.css';
import { useShared } from '@void/react';
import { ReactNode, Suspense } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { VoidFateClient } from 'void-fate/react';
import LocaleContext from '../src/lib/LocaleContext.tsx';
import type { SharedData } from '../src/lib/shared.ts';
import Error from '../src/ui/Error.tsx';
import Header from '../src/ui/Header.tsx';

const Thinking = () => (
  <VStack as="main" gap={32}>
    <Stack center className="muted" verticalPadding={48}>
      <fbt desc="Text for thinking/loading screen">Thinking...</fbt>
    </Stack>
  </VStack>
);

export default function Layout({ children }: { children: ReactNode }) {
  const shared = useShared<SharedData>();
  const userId = shared.auth.user?.id;
  const origin = typeof window === 'undefined' ? shared.origin : window.location.origin;

  return (
    <LocaleContext>
      <VoidFateClient origin={origin} userId={userId}>
        <div className="app" data-nkzw="auto">
          <Page width="wide">
            <Header />
            <ErrorBoundary
              fallbackRender={({ error }) => (
                <VStack as="main" gap={32}>
                  <Error error={error} />
                </VStack>
              )}
            >
              <Suspense fallback={<Thinking />}>{children}</Suspense>
            </ErrorBoundary>
          </Page>
        </div>
      </VoidFateClient>
    </LocaleContext>
  );
}

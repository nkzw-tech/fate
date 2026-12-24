// Import styles directly so Void can include them in the initial HTML.
import '@nkzw/design/apollo.css';
import '@nkzw/design/cards.css';
import { Notice, Page } from '@nkzw/design';
import { ReactNode, Suspense, useMemo } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import '../src/App.css';
import { FateClient } from 'react-fate';
import { createFateClient } from 'react-fate/client';
import LocaleContext from '../src/lib/LocaleContext.tsx';
import LocaleSwitcher from '../src/ui/LocaleSwitcher.tsx';

const graphQLURL = import.meta.env.VITE_GRAPHQL_URL;
const graphQLLiveURL = import.meta.env.VITE_GRAPHQL_LIVE_URL;

const Loading = () => (
  <main>
    <fbt desc="layout: Loading...">Loading...</fbt>{' '}
  </main>
);

export default function Layout({ children }: { children: ReactNode }) {
  const fate = useMemo(
    () =>
      createFateClient({
        live: graphQLLiveURL ? { url: graphQLLiveURL } : false,
        url: graphQLURL,
      }),
    [],
  );

  return (
    <LocaleContext>
      <div data-nkzw="auto">
        <Page width="reading">
          <div className="language nkzw-row nkzw-between">
            <img alt="fate" height={36} src="/fate-logo.svg" width={67} />
            <LocaleSwitcher />
          </div>
          <FateClient client={fate}>
            <ErrorBoundary
              fallbackRender={({ error }) => (
                <main>
                  <Notice title="Error" tone="danger">
                    {String(error)}
                  </Notice>
                </main>
              )}
            >
              <Suspense fallback={<Loading />}>{children}</Suspense>
            </ErrorBoundary>
          </FateClient>
        </Page>
      </div>
    </LocaleContext>
  );
}

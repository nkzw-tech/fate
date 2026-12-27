// Import styles directly so Void can include them in the initial HTML.
import '@nkzw/design/apollo.css';
import { Box, Page } from '@nkzw/design';
import '../src/style.css';
import { Link } from '@void/react';
import { Suspense, type PropsWithChildren } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { FateClient } from 'react-fate';
import { getTaskClient } from '../src/lib/taskClient.ts';

export default function Layout({ children }: PropsWithChildren) {
  return (
    <div data-nkzw="auto">
      <Page width="reading">
        <nav aria-label="Main navigation" className="nkzw-row">
          <img alt="fate" height={36} src="/fate-logo.svg" width={67} />
          <Link className="nkzw-button" href="/">
            Tasks
          </Link>
          <Link className="nkzw-button" href="/about">
            About
          </Link>
        </nav>
        <Box as="section">
          <main>
            <ErrorBoundary fallbackRender={({ error }) => <p role="alert">{String(error)}</p>}>
              <FateClient client={getTaskClient()}>
                <Suspense fallback={<p>Restoring tasks…</p>}>{children}</Suspense>
              </FateClient>
            </ErrorBoundary>
          </main>
        </Box>
      </Page>
    </div>
  );
}

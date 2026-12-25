import type { Comment, Post } from '@app/server/src/trpc/views.ts';
import { Card, SearchField } from '@nkzw/design';
import Stack, { VStack } from '@nkzw/stack';
import { fbs } from 'fbtee';
import { Suspense, useDeferredValue, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { useRequest, useView, view, ViewRef } from 'react-fate';
import CommentCard, { CommentView } from '../src/ui/CommentCard.tsx';
import Error from '../src/ui/Error.tsx';

const CommentPostView = view<Post>()({
  commentCount: true,
  id: true,
  title: true,
});

const CommentSearchView = view<Comment>()({
  ...CommentView,
  id: true,
  post: CommentPostView,
});

const isDevelopment = import.meta.env.DEV;

const CommentResult = ({ comment: commentRef }: { comment: ViewRef<'Comment'> }) => {
  const comment = useView(CommentSearchView, commentRef);
  const post = useView(CommentPostView, comment.post);

  return <CommentCard comment={comment} link post={post} />;
};

const SearchResults = ({ isStale, query }: { isStale: boolean; query: string }) => {
  const { commentSearch } = useRequest({
    commentSearch: { args: { query }, list: CommentSearchView },
  });

  if (commentSearch.length === 0) {
    return (
      <p>
        <fbt desc="No matches text">
          No matches for{' '}
          <i>
            &quot;<fbt:param name="query">{query}</fbt:param>&quot;
          </i>
        </fbt>
      </p>
    );
  }

  return (
    <VStack aria-busy={isStale} className="results" gap={12}>
      {commentSearch.map((comment) => (
        <CommentResult comment={comment} key={comment.id} />
      ))}
    </VStack>
  );
};

export default function SearchPage() {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const isStale = query !== deferredQuery;

  return (
    <VStack as="main" className="search" gap={16}>
      <h1>
        <fbt desc="Search page title">Search comments</fbt>
      </h1>
      <Card>
        <Stack alignCenter gap={12} wrap>
          <SearchField
            autoFocus
            label={fbs('Search comments...', 'Search input placeholder')}
            onChange={setQuery}
            placeholder={fbs('Search comments...', 'Search input placeholder')}
            value={query}
          />
          {isDevelopment ? (
            <div className="muted">
              <fbt desc="Slowdown label explanation">500ms artificial slowdown</fbt>
            </div>
          ) : null}
        </Stack>

        <ErrorBoundary FallbackComponent={Error}>
          <Suspense
            fallback={
              <h2>
                <fbt desc="Text for thinking/loading screen">Thinking…</fbt>
              </h2>
            }
          >
            {query.trim().length > 0 ? <SearchResults isStale={isStale} query={query} /> : null}
          </Suspense>
        </ErrorBoundary>
      </Card>
    </VStack>
  );
}

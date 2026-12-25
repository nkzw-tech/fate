import { Card, SearchField } from '@nkzw/design';
import Stack, { VStack } from '@nkzw/stack';
import { Suspense, useDeferredValue, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { useRequest, useView, view, ViewRef } from 'react-fate';
import type { Comment, Post } from '../src/fate/views.ts';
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
        No matches for <i>&quot;{query}&quot;</i>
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
      <h1>Search comments</h1>
      <Card>
        <Stack alignCenter gap={12} wrap>
          <SearchField
            autoFocus
            label="Search comments..."
            onChange={setQuery}
            placeholder="Search comments..."
            value={query}
          />
          {isDevelopment ? <div className="muted">500ms artificial slowdown</div> : null}
        </Stack>

        <ErrorBoundary FallbackComponent={Error}>
          <Suspense fallback={<h2>Thinking…</h2>}>
            {query.trim().length > 0 ? <SearchResults isStale={isStale} query={query} /> : null}
          </Suspense>
        </ErrorBoundary>
      </Card>
    </VStack>
  );
}

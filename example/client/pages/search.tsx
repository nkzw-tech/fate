import { Button, Card, SearchField } from '@nkzw/design';
import { Markdown } from '@nkzw/design/markdown';
import type { Comment, Post, User } from '@nkzw/fate-server/src/trpc/views.ts';
import Stack, { VStack } from '@nkzw/stack';
import { Suspense, useDeferredValue, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { useListView, useRequest, useView, view, viewFor, ViewRef } from 'react-fate';
import type { GeneratedClientRoots } from '../.fate/client.generated.ts';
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
const transport = import.meta.env.VITE_FATE_TRANSPORT;
const supportsCommentSearch = !transport || transport === 'trpc';

const PostResultView = view<Post>()({ content: true, title: true });
const UserResultView = view<User>()({ name: true });
const MixedResultView = view<Post | User>()({
  ...viewFor('Post', PostResultView),
  ...viewFor('User', UserResultView),
});
const MixedResultConnection = {
  items: { node: MixedResultView },
  pagination: { hasNext: true, nextCursor: true },
} as const;

const PostResult = ({ result }: { result: ViewRef<'Post'> }) => {
  const post = useView(PostResultView, result);
  return (
    <div>
      <h3>{post.title}</h3>
      <Markdown headingOffset={3}>{post.content}</Markdown>
    </div>
  );
};

const UserResult = ({ result }: { result: ViewRef<'User'> }) => {
  const user = useView(UserResultView, result);
  return <p>{user.name}</p>;
};

const MixedSearchResults = ({ isStale, query }: { isStale: boolean; query: string }) => {
  const request = { search: { args: { first: 20, query }, list: MixedResultConnection } };
  const { search } = useRequest<typeof request, GeneratedClientRoots>(request);
  const [items, loadNext] = useListView(MixedResultConnection, search);

  return (
    <VStack aria-busy={isStale} className="results" gap={12}>
      {items.length === 0 ? (
        <p>
          No matches for <i>&quot;{query}&quot;</i>
        </p>
      ) : null}
      {items.map(({ node: result }) => {
        const key = `${result.__typename}:${result.id}`;
        switch (result.__typename) {
          case 'Post':
            return <PostResult key={key} result={result} />;
          case 'User':
            return <UserResult key={key} result={result} />;
        }
        return null;
      })}
      {loadNext ? (
        <Button onClick={loadNext} variant="quiet">
          Load more results
        </Button>
      ) : null}
    </VStack>
  );
};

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
  const [comments, setComments] = useState(false);
  const deferredQuery = useDeferredValue(query);
  const isStale = query !== deferredQuery;
  const Results = comments ? SearchResults : MixedSearchResults;

  return (
    <VStack as="main" className="search" gap={16}>
      <h1>Search</h1>
      <Card>
        <Stack alignCenter gap={12} wrap>
          <SearchField
            autoFocus
            label={comments ? 'Search comments...' : 'Search posts and users...'}
            onChange={setQuery}
            placeholder={comments ? 'Search comments...' : 'Search posts and users...'}
            value={query}
          />
          {supportsCommentSearch ? (
            <Button onClick={() => setComments(!comments)} size="small">
              {comments ? 'Search posts and users' : 'Search comments'}
            </Button>
          ) : null}
          {isDevelopment && comments ? (
            <div className="muted">500ms artificial slowdown</div>
          ) : null}
        </Stack>

        <ErrorBoundary FallbackComponent={Error}>
          <Suspense fallback={<h2>Thinking…</h2>}>
            {query.trim().length > 0 ? <Results isStale={isStale} query={query} /> : null}
          </Suspense>
        </ErrorBoundary>
      </Card>
    </VStack>
  );
}

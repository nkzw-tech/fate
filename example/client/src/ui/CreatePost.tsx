import Stack, { VStack } from '@nkzw/stack';
import { KeyboardEvent, useState } from 'react';
import { temporaryId, useFateAction, useFateClient, useView, ViewRef } from 'react-fate';
import { Button } from '../ui/Button.tsx';
import Card from './Card.tsx';
import H3 from './H3.tsx';
import Input, { CheckBox } from './Input.tsx';
import { PostView } from './PostCard.tsx';
import { UserCardView } from './UserCard.tsx';

export default function CreatePost({ user: userRef }: { user: ViewRef<'User'> | null }) {
  const fate = useFateClient();
  const user = useView(UserCardView, userRef);
  const [contentValue, setContentValue] = useState('');
  const [titleValue, setTitleValue] = useState('');
  const [missingOptimisticContent, setMissingOptimisticContent] = useState(false);
  const [missingMutationSelection, setMissingMutationSelection] = useState(false);

  const [error, createPost, isPending] = useFateAction(async () => {
    const content = contentValue.trim();
    const title = titleValue.trim();

    if (!content || !title || !user) {
      return;
    }

    const result = await fate.mutations.post.add({
      input: { content, title },
      insert: 'before',
      optimistic: missingOptimisticContent
        ? {
            author: user,
            comments: [],
            id: temporaryId(),
            title,
          }
        : {
            author: user,
            commentCount: 0,
            comments: [],
            content,
            id: temporaryId(),
            likes: 0,
            title,
          },
      ...(missingMutationSelection ? null : { view: PostView }),
    });

    if (!result.error) {
      setContentValue('');
      setTitleValue('');
    }

    return result.error?.message;
  }, null);

  const maybeSubmitPost = (event: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      createPost();
    }
  };

  const postingIsDisabled =
    isPending || titleValue.trim().length === 0 || contentValue.trim().length === 0;

  return (
    <Card>
      <VStack action={createPost} as="form" gap={16}>
        <H3>Create a Post</H3>
        <Input
          className="w-full"
          disabled={isPending}
          maxLength={200}
          onChange={(event) => setTitleValue(event.target.value)}
          onKeyDown={maybeSubmitPost}
          placeholder="Post Title"
          value={titleValue}
        />
        <textarea
          className="squircle border-input flex min-h-20 w-full border bg-background px-3 py-2 text-sm text-foreground shadow-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0 focus-visible:ring-offset-background focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:bg-neutral-900/40"
          disabled={isPending}
          maxLength={50_000}
          onChange={(event) => setContentValue(event.target.value)}
          onKeyDown={maybeSubmitPost}
          placeholder={'Share your thoughts about fate...'}
          value={contentValue}
        />
        <Stack alignCenter between className="text-sm" gap={16}>
          <span className="font-bold">Mutation Debug Options</span>
          <Stack alignCenter as="label" gap>
            <CheckBox
              checked={missingMutationSelection}
              disabled={isPending}
              onChange={(event) => setMissingMutationSelection(event.target.checked)}
            />
            Missing mutation selection
          </Stack>
          <Stack alignCenter as="label" gap>
            <CheckBox
              checked={missingOptimisticContent}
              disabled={isPending}
              onChange={(event) => setMissingOptimisticContent(event.target.checked)}
            />
            Missing optimistic content
          </Stack>
        </Stack>
        {error && !isPending && <p role="alert">{error}</p>}
        <Stack alignCenter end gap={16}>
          <Button disabled={postingIsDisabled} size="sm" type="submit" variant="secondary">
            Post comment
          </Button>
        </Stack>
      </VStack>
    </Card>
  );
}

import { Button, Card, Checkbox, Field, Fieldset, TextField } from '@nkzw/design';
import { MarkdownEditor } from '@nkzw/design-editor';
import Stack, { VStack } from '@nkzw/stack';
import { fbs } from 'fbtee';
import { KeyboardEvent, useState } from 'react';
import { temporaryId, useFateAction, useFateClient, useView, ViewRef } from 'react-fate';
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

  const maybeSubmitPost = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      !event.nativeEvent.isComposing &&
      event.key === 'Enter' &&
      (event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      createPost();
    }
  };

  const contentLabel = fbs('Content', 'Post content label');
  const postingIsDisabled =
    isPending || titleValue.trim().length === 0 || contentValue.trim().length === 0;

  return (
    <Card>
      <VStack action={createPost} as="form" gap={16}>
        <h3>
          <fbt desc="CreatePost: Create a post">Create a post</fbt>
        </h3>
        <Field label={fbs('Title', 'Post title label')}>
          {(control) => (
            <TextField
              {...control}
              disabled={isPending}
              maxLength={200}
              onChange={(event) => setTitleValue(event.target.value)}
              onKeyDown={maybeSubmitPost}
              value={titleValue}
            />
          )}
        </Field>
        <div className="nkzw-form-field">
          <span className="nkzw-label">{contentLabel}</span>
          <MarkdownEditor
            action={createPost}
            aria-label={contentLabel}
            className="post-editor"
            onChange={setContentValue}
            placeholder={fbs('Share your thoughts about fate...', 'CreatePost: placeholder')}
            readOnly={isPending}
            toolbar={false}
            value={contentValue}
          />
        </div>
        <Fieldset
          legend={<fbt desc="CreatePost: Mutation debug options">Mutation debug options</fbt>}
        >
          <VStack gap={8}>
            <Checkbox
              checked={missingMutationSelection}
              disabled={isPending}
              label={
                <fbt desc="CreatePost: Missing mutation selection">Missing mutation selection</fbt>
              }
              onChange={setMissingMutationSelection}
            />
            <Checkbox
              checked={missingOptimisticContent}
              disabled={isPending}
              label={
                <fbt desc="CreatePost: Missing optimistic content">Missing optimistic content</fbt>
              }
              onChange={setMissingOptimisticContent}
            />
          </VStack>
        </Fieldset>
        {error && !isPending && <p role="alert">{error}</p>}
        <Stack alignCenter end gap={16}>
          <Button disabled={postingIsDisabled} size="small" type="submit">
            <fbt desc="Create post button">Create post</fbt>{' '}
          </Button>
        </Stack>
      </VStack>
    </Card>
  );
}

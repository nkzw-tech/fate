import safeParse from '@nkzw/core/safeParse.js';
import { Button, Card, Field, TextField } from '@nkzw/design';
import Stack, { VStack } from '@nkzw/stack';
import { fbs } from 'fbtee';
import { ChangeEvent, useState } from 'react';
import { useFateAction, useFateClient, useView, view, ViewRef } from 'react-fate';
import { User } from '../fate/server.ts';
import AuthClient from '../user/AuthClient.tsx';

export type SessionUser = {
  id?: string | null;
  name?: string | null;
  username?: string | null;
};

export const UserView = view<User>()({
  id: true,
  name: true,
  username: true,
});

export const UserCardView = view<User>()({
  email: true,
  id: true,
  name: true,
  username: true,
});

const UserNameForm = ({ user }: { user: SessionUser }) => {
  const fate = useFateClient();
  const [name, setName] = useState(user.name ?? '');
  const [error, setError] = useState<string | null>(null);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    setError(null);
    setName(event.target.value);
  };

  const [, submitAction, isPending] = useFateAction(async () => {
    const id = user?.id;
    if (!id) {
      return;
    }

    const newName = name.trim();
    setName(newName);

    if (newName === user.name) {
      setError(null);
      return;
    }

    try {
      setError(null);
      const result = await fate.mutations.user.update({
        input: { name: newName },
        optimistic: {
          id,
          name: newName,
        },
        view: UserView,
      });
      if (result.error) {
        setError(result.error.message);
        return;
      }
      await AuthClient.updateUser({ name: newName });
    } catch (error) {
      setError(
        (error instanceof Error &&
          error.message &&
          safeParse<Array<{ message: string }>>(error.message)?.[0]?.message) ||
          fbs('Failed to update user name.', 'User name update error'),
      );
    }
  }, null);

  const trimmedName = name.trim();
  const originalName = user.name ?? '';
  const isSaveDisabled = !user.id || !trimmedName || trimmedName === originalName || isPending;

  return (
    <div>
      <VStack action={submitAction} as="form" gap={12}>
        <Field error={error} label={<fbt desc="Headline for update name section">Update name</fbt>}>
          {(control) => (
            <TextField
              {...control}
              disabled={isPending}
              name="name"
              onChange={handleChange}
              placeholder={fbs('Name', 'UserCard: placeholder')}
              value={name}
            />
          )}
        </Field>
        <div>
          <Button disabled={isSaveDisabled} size="small" type="submit">
            <fbt desc="Button for saving">Save</fbt>{' '}
          </Button>
        </div>
      </VStack>
    </div>
  );
};

export default function UserCard({ viewer: viewerRef }: { viewer: ViewRef<'User'> }) {
  const viewer = useView(UserCardView, viewerRef);

  return (
    <Card>
      <VStack between gap={16}>
        <VStack gap={16}>
          <h2>
            <fbt desc="Your account headline">Your account</fbt>
          </h2>
          <Stack alignCenter between gap={16}>
            <p className="muted">
              <fbt desc="Signed in user">
                Signed in as <fbt:param name="name">{viewer.name}</fbt:param>
                <fbt:param name="email">{viewer.email ? ` <${viewer.email}>` : ''}</fbt:param>.
              </fbt>
            </p>
          </Stack>
        </VStack>
        <UserNameForm user={viewer} />
      </VStack>
    </Card>
  );
}

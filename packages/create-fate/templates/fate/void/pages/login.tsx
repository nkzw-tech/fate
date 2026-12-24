import { Button, Card, Field, TextField } from '@nkzw/design';
import Stack, { VStack } from '@nkzw/stack';
import { useRouter, useShared } from '@void/react';
import { fbs } from 'fbtee';
import { ExternalLinkIcon } from 'lucide-react';
import { useActionState, useEffect, useState } from 'react';
import type { SharedData } from '../src/lib/shared.ts';
import AuthClient from '../src/user/AuthClient.tsx';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const router = useRouter();
  const { auth } = useShared<SharedData>();

  const [, signInAction] = useActionState(async () => {
    await AuthClient.signIn.email(
      {
        email,
        password,
      },
      {
        onError: () => {},
        onRequest: () => {},
        onSuccess: () => {
          router.flushAll();
          void router.visit('/', { replace: true });
        },
      },
    );

    return null;
  }, null);

  useEffect(() => {
    if (auth.user) {
      router.flushAll();
      void router.visit('/', { replace: true });
    }
  }, [auth.user, router]);

  if (auth.user) {
    return null;
  }

  return (
    <VStack as="main" gap={32}>
      <VStack center gap={16}>
        <h1>
          <fbt desc="Sign in button">Sign in</fbt>
        </h1>
        <Card className="login">
          <VStack action={signInAction} as="form" gap={12}>
            <Field label={fbs('Email', 'Email label')}>
              {(control) => (
                <TextField
                  {...control}
                  autoComplete="email"
                  name="email"
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  type="email"
                  value={email}
                />
              )}
            </Field>
            <Field label={fbs('Password', 'Password label')}>
              {(control) => (
                <TextField
                  {...control}
                  autoComplete="current-password"
                  name="password"
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  type="password"
                  value={password}
                />
              )}
            </Field>
            <div>
              <Button type="submit">
                <fbt desc="Sign in button">Sign in</fbt>{' '}
              </Button>
            </div>
          </VStack>
        </Card>
        {import.meta.env.DEV && (
          <p className="muted">
            <fbt desc="Example account instructions">
              Try one of the{' '}
              <Stack
                alignCenter
                as="a"
                className="inline-link"
                gap={4}
                href="https://github.com/nkzw-tech/fate/blob/main/packages/create-fate/templates/fate/void/seedData.ts#L1"
                rel="noreferrer"
                target="_blank"
              >
                example accounts <ExternalLinkIcon size={16} />
              </Stack>{' '}
              in the seed data.
            </fbt>{' '}
          </p>
        )}
      </VStack>
    </VStack>
  );
}

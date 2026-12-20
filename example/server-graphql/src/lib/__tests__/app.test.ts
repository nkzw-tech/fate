import { afterEach, expect, test, vi } from 'vite-plus/test';

vi.mock('../../graphql/schema.tsx', async () => {
  const { createSchema } = await import('graphql-yoga');
  return { default: createSchema({ typeDefs: 'type Query { hello: String }' }) };
});
vi.mock('../../prisma/prisma.tsx', () => ({ default: { $connect: vi.fn() } }));

afterEach(() => {
  vi.unstubAllEnvs();
});

test('limits the body before auth and GraphQL process requests', async () => {
  vi.stubEnv('BETTER_AUTH_SECRET', 'test-auth-schema-secret-with-enough-entropy');
  vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:9000');
  vi.stubEnv('CLIENT_DOMAIN', 'http://localhost:5173');
  vi.stubEnv('DATABASE_URL', 'postgresql://fate:echo@localhost:5432/fate');

  const { default: app } = await import('../../app.tsx');
  for (const path of ['/api/auth/sign-up/email', '/graphql']) {
    const result = await app.request(path, {
      body: 'a'.repeat(1_048_577),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    expect(result.status).toBe(413);
  }
});

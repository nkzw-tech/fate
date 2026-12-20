import { afterEach, expect, test, vi } from 'vite-plus/test';

afterEach(() => {
  vi.unstubAllEnvs();
});

test('keeps session checks backed by the database', async () => {
  vi.stubEnv('BETTER_AUTH_SECRET', 'test-auth-schema-secret-with-enough-entropy');
  vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:9000');
  vi.stubEnv('CLIENT_DOMAIN', 'http://localhost:5173');
  vi.stubEnv('DATABASE_URL', 'postgresql://fate:echo@localhost:5432/fate');

  const { auth } = await import('../auth.tsx');
  const { options, rateLimit } = await auth.$context;
  expect(rateLimit.enabled).toBe(false);
  const { checkServerOrigins } = await import('../origins.ts');
  checkServerOrigins();
  vi.stubEnv('NODE_ENV', 'production');
  expect(checkServerOrigins).toThrow('exact HTTPS origins');
  expect(options.database).toBeDefined();
  expect(options).not.toHaveProperty('session.cookieCache.enabled', true);
});

test('pins the production auth origin and enables rate limits', async () => {
  vi.resetModules();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('DEV', true);
  vi.stubEnv('BETTER_AUTH_SECRET', 'test-auth-schema-secret-with-enough-entropy');
  vi.stubEnv('BETTER_AUTH_URL', 'https://api.example.com');
  vi.stubEnv('CLIENT_DOMAIN', 'https://example.com');
  vi.stubEnv('DATABASE_URL', 'postgresql://fate:echo@localhost:5432/fate');

  const { auth } = await import('../auth.tsx');
  const { checkServerOrigins, resolveCorsOrigin } = await import('../origins.ts');
  checkServerOrigins();
  expect(resolveCorsOrigin('http://localhost:5173')).toBeUndefined();
  const { baseURL, rateLimit } = await auth.$context;
  expect(baseURL).toBe('https://api.example.com/api/auth');
  expect(rateLimit.enabled).toBe(true);
});

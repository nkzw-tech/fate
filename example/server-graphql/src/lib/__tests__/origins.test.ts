import { expect, test, vi } from 'vite-plus/test';
import app from '../../app.tsx';

vi.mock('graphql', async () => {
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('graphql');
});
vi.mock('../../prisma/prisma.tsx', () => ({ default: { $connect: async () => {} } }));
vi.mock('../auth.tsx', () => ({ auth: { api: { getSession: async () => null } } }));

vi.mock('../env.tsx', () => ({ default: () => 'https://app.example' }));

const origin = 'https://app.example';

test.each([origin, 'https://other.example'])(
  'only allows the configured client origin %s',
  async (site) => {
    const response = await app.request('/graphql', {
      body: JSON.stringify({ query: '{ __typename }' }),
      headers: { 'content-type': 'application/json', origin: site },
      method: 'POST',
    });
    expect(response.headers.get('access-control-allow-origin')).toBe(
      site === origin ? origin : null,
    );
    if (site === origin) {
      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    }
  },
);

test.each(['/graphql', '/graphql/stream'])(
  'checks the origin of form posts to %s',
  async (path) => {
    const response = await app.request(path, {
      body: new URLSearchParams({ query: '{ __typename }' }),
      headers: { origin: 'https://other.example' },
      method: 'POST',
    });
    expect(response.status).toBe(403);
  },
);

test('allows the client to preflight stream requests', async () => {
  const response = await app.request('/graphql/stream', {
    headers: { 'access-control-request-method': 'POST', origin },
    method: 'OPTIONS',
  });
  expect(response.headers.get('access-control-allow-origin')).toBe(origin);
  expect(response.headers.get('access-control-allow-credentials')).toBe('true');
});

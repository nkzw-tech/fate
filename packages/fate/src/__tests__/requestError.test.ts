import { expect, test, vi } from 'vite-plus/test';
import {
  createGraphQLTransport,
  createHTTPTransport,
  FateRequestError,
  GraphQLRequestError,
} from '../index.ts';

const http = (response: Response) =>
  createHTTPTransport({ fetch: async () => response, live: false, url: '/fate' }).fetchQuery!(
    'viewer',
    new Set(['id']),
  );

const graphql = (response: Response) =>
  createGraphQLTransport({
    fetch: async () => response,
    live: false,
    roots: { viewer: { type: 'User' } },
    types: [{ type: 'User' }],
    url: '/graphql',
  }).fetchQuery!('viewer', new Set(['name']));

for (const [name, query, ErrorType] of [
  ['HTTP', http, FateRequestError],
  ['GraphQL', graphql, GraphQLRequestError],
] as const) {
  test.each([
    { message: 'Bad Gateway', statusText: 'Bad Gateway' },
    { message: 'HTTP 502', statusText: '' },
  ])(`${name} reports an HTML error page as "$message"`, async ({ message, statusText }) => {
    const page = '<!doctype html><html><body><h1>502 Bad Gateway</h1></body></html>';
    const response = new Response(page, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
      status: 502,
      statusText,
    });
    const cancel = vi.spyOn(response.body!, 'cancel');
    const failure = query(response);
    await expect(failure).rejects.toBeInstanceOf(ErrorType);
    await expect(failure).rejects.toMatchObject({ message, status: 502 });
    expect(cancel).toHaveBeenCalledOnce();
  });

  test.each(['Try again in a minute.', '"Too busy"'])(
    `${name} keeps the plain-text error %s`,
    async (message) => {
      const response = new Response(message, {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
        status: 503,
        statusText: 'Service Unavailable',
      });
      await expect(query(response)).rejects.toMatchObject({ message, status: 503 });
    },
  );

  test(`${name} keeps the HTTP status when the error body cannot be read`, async () => {
    const response = new Response('Unavailable', { status: 503 });
    await response.text();
    await expect(query(response)).rejects.toMatchObject({ message: 'HTTP 503', status: 503 });
  });
}

test('a failed HTTP response keeps its protocol error message', async () => {
  const error = { code: 'UNAUTHORIZED', message: 'You must be logged in.' };
  const response = Response.json(
    { results: [{ error, id: '1', ok: false }], version: 4 },
    { status: 401 },
  );
  await expect(http(response)).rejects.toMatchObject({ ...error, status: 401 });
});

import { describe, expect, test } from 'vite-plus/test';
import { dataView, resolver } from '../data-view.ts';
import { clientRoot, createClient, createHTTPTransport, errorBoundary, view } from '../index.ts';
import { createFateServer, resolveSourceById } from '../server.ts';
import { createSourceRegistry } from '../server/executor.ts';
import type { SourceDefinition } from '../server/source.ts';
import { singleSource } from './fixtures/single-source.ts';

// `fieldErrors: true` captures resolver failures for `byId` and `list`
// operations only. A root that resolves a single record has to be written as a
// custom query, and the query branch never installs the capture, so a field
// failure under an `errorBoundary` fails the whole operation instead.

type User = { __typename: 'User'; id: string; name: string; status: string };

const profile = dataView<User>('User')({
  id: true,
  name: resolver({
    resolve: () => {
      throw new Error('secret');
    },
  }),
  status: true,
});
const source: SourceDefinition<User> = { id: 'id', view: profile };
const registry = createSourceRegistry([
  [source, { byIds: async () => [{ id: '1', status: 'saved' }] }],
]);

const server = createFateServer({
  fieldErrors: true,
  queries: {
    // The documented way to expose a single-record root such as `viewer`.
    viewer: {
      resolve: ({ ctx, select }: { ctx: unknown; select: Array<string> }) =>
        resolveSourceById({ ctx, id: '1', input: { select }, registry, source }),
    },
  },
  roots: { viewer: profile },
  sources: { getSource: singleSource(source), registry },
});

const post = async (operations: Array<Record<string, unknown>>) => {
  const response = await server.handleRequest(
    new Request('http://localhost/api', {
      body: JSON.stringify({ operations, version: 1 }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  return (await response.json()) as { results: Array<unknown> };
};

const roots = { viewer: clientRoot('User') };
const types = [{ type: 'User' }];
const Profile = view<User>()({ name: errorBoundary(true), status: true });

describe('errorBoundary on custom query roots', () => {
  test('control: a byId operation on the same server returns partial data', async () => {
    const { results } = await post([
      { id: '1', ids: ['1'], kind: 'byId', select: ['name', 'status'], type: 'User' },
    ]);
    expect(results[0]).toEqual({
      data: [{ id: '1', name: null, status: 'saved' }],
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' },
      fieldErrors: [
        { code: 'INTERNAL_ERROR', message: 'Internal server error.', path: [0, 'name'] },
      ],
      id: '1',
      ok: false,
    });
  });

  test.fails('a custom query operation returns partial data instead of failing', async () => {
    const { results } = await post([
      { id: '1', kind: 'query', name: 'viewer', select: ['name', 'status'] },
    ]);
    // Today this is the whole-operation failure
    // `{ error: { code: 'INTERNAL_ERROR', ... }, id: '1', ok: false }` with no data.
    expect(results[0]).toEqual({
      data: { id: '1', name: null, status: 'saved' },
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' },
      fieldErrors: [{ code: 'INTERNAL_ERROR', message: 'Internal server error.', path: ['name'] }],
      id: '1',
      ok: false,
    });
  });

  test.fails('the client reads the failure through the boundary of a query root', async () => {
    const client = createClient({
      roots,
      transport: createHTTPTransport({
        fetch: (_, init) => server.handleRequest(new Request('http://localhost/api', init)),
        live: false,
        url: '/api',
      }),
      types,
    });
    const { viewer } = await client.request({ viewer: { view: Profile } });
    const { data } = await client.readView(Profile, viewer!);
    expect(data).toMatchObject({
      name: { errors: [{ message: 'Internal server error.', path: ['name'] }], ok: false },
      status: 'saved',
    });
  });
});

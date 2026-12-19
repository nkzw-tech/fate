import { buildSchema, graphql, parse } from 'graphql';
import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createGraphQLArgumentSchema } from '../codegen/graphql.ts';
import { GraphQLRequestError } from '../graphql-error.ts';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { mutation } from '../mutation.ts';

const errors = [
  { extensions: { code: 'FORBIDDEN' }, message: 'Private field', path: ['f1', 'email'] },
  { extensions: { code: 'FAILED' }, message: 'Other field', path: ['f1', 'name'] },
];

const transportWith = (body: unknown, status = 200) =>
  createGraphQLTransport({
    fetch: async () => new Response(JSON.stringify(body), { status }),
    live: false,
    roots: { viewer: { type: 'User' } },
    types: [{ type: 'User' }],
    url: '/graphql',
  });

test('retains all execution errors and partial data without accepting an incomplete result', async () => {
  const transport = transportWith({ data: { f1: { id: 'User-1', name: null } }, errors });
  await expect(transport.fetchQuery!('viewer', new Set(['name']))).rejects.toMatchObject({
    data: { id: 'User-1', name: null },
    errors,
    extensions: { code: 'FORBIDDEN' },
    message: 'Private field',
    name: 'GraphQLRequestError',
    path: ['f1', 'email'],
    status: 200,
  });
});

test('retains HTTP status and GraphQL errors for a failed HTTP response', async () => {
  const transport = transportWith({ errors }, 403);
  await expect(transport.fetchQuery!('viewer', new Set(['name']))).rejects.toMatchObject({
    errors,
    status: 403,
  });
});

test('isolates aliased operation errors while accepting a legitimate null sibling', async () => {
  const transport = transportWith({ data: { f1: { id: 'User-1' }, f2: null }, errors });
  const results = await Promise.allSettled([
    transport.fetchQuery!('viewer', new Set(['name'])),
    transport.fetchQuery!('viewer', new Set(['id'])),
  ]);
  expect(results[0]).toMatchObject({ reason: { errors }, status: 'rejected' });
  expect(results[1]).toEqual({ status: 'fulfilled', value: null });
});

test.each([null, undefined, [], false, 'invalid'].map((data) => ({ data })))(
  'rejects every query when response data is $data instead of reporting missing aliases as successful',
  async ({ data }) => {
    const transport = transportWith({ data, errors });
    const results = await Promise.allSettled([
      transport.fetchQuery!('viewer', new Set(['name'])),
      transport.fetchQuery!('viewer', new Set(['id'])),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({ reason: { data, errors }, status: 'rejected' });
    }
  },
);

test('rejects a missing alias without discarding a successful nullable sibling', async () => {
  const transport = transportWith({ data: { f1: null } });
  const results = await Promise.allSettled([
    transport.fetchQuery!('viewer', new Set(['name'])),
    transport.fetchQuery!('viewer', new Set(['id'])),
  ]);
  expect(results[0]).toEqual({ status: 'fulfilled', value: null });
  expect(results[1]).toMatchObject({
    reason: { name: 'GraphQLRequestError', status: 200 },
    status: 'rejected',
  });
});

test.each([0, 1])(
  'isolates non-null mutation failure %s without skipping or losing another mutation',
  async (failingIndex) => {
    const schema = buildSchema(`
      type Query { available: Boolean }
      type User { id: ID! name: String! }
      type Mutation { rename(name: String!): User! }
    `);
    const rename = vi.fn(({ name }: { name: string }) => {
      if (name === `name-${failingIndex}`) {
        throw new Error('invalid-name');
      }
      return { id: 'User-1', name };
    });
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const { query, variables } = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify(
          await graphql({
            rootValue: { rename },
            schema,
            source: query,
            variableValues: variables,
          }),
        ),
      );
    });
    const transport = createGraphQLTransport<{
      rename: { input: { name: string }; output: { id: string; name: string } };
    }>({
      fetch,
      live: false,
      mutations: { rename: { entity: 'User', field: 'rename', inputArg: false } },
      schema: createGraphQLArgumentSchema(schema),
      types: [{ type: 'User' }],
      url: '/graphql',
    });
    const results = await Promise.allSettled(
      [0, 1].map((index) =>
        transport.mutate!('rename', { name: `name-${index}` }, new Set(['name'])),
      ),
    );
    expect(results[failingIndex]).toMatchObject({
      reason: { message: 'invalid-name', name: 'GraphQLRequestError' },
      status: 'rejected',
    });
    expect(results[1 - failingIndex]).toMatchObject({
      status: 'fulfilled',
      value: { id: '1', name: `name-${1 - failingIndex}` },
    });
    expect(rename.mock.calls.map(([input]) => input.name)).toEqual(['name-0', 'name-1']);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [, init] of fetch.mock.calls) {
      const { query } = JSON.parse(String(init?.body));
      const operation = parse(query).definitions[0];
      expect(operation.kind).toBe('OperationDefinition');
      if (operation.kind === 'OperationDefinition') {
        expect(operation.selectionSet.selections).toHaveLength(1);
      }
    }
  },
);

test.each(['mutation', 'action'] as const)(
  'GraphQL execution errors reach %s callers and roll back instead of normalizing partial data',
  async (kind) => {
    type User = { __typename: 'User'; id: string; name: string };
    const error = { message: 'ongoing-invasion', path: ['f1', 'name'] };
    const transport = createGraphQLTransport<{
      rename: { input: { id: string; name: string }; output: User };
    }>({
      fetch: async () =>
        new Response(
          JSON.stringify({
            data: { f1: { id: 'User-1', name: 'Partial' } },
            errors: [error],
          }),
        ),
      live: false,
      mutations: { rename: { entity: 'User', field: 'rename', inputArg: false } },
      types: [{ type: 'User' }],
      url: '/graphql',
    });
    const mutations = { rename: mutation<User, { id: string; name: string }, User>('User') };
    const roots = {};
    const client = createClient<[typeof roots, typeof mutations]>({
      mutations,
      roots,
      transport,
      types: [{ type: 'User' }],
    });
    client.write('User', { id: '1', name: 'Original' }, new Set(['id', 'name']));
    const options = { input: { id: '1', name: 'New' }, optimistic: { name: 'Optimistic' } };
    const result =
      kind === 'action' ? client.actions.rename(null, options) : client.mutations.rename(options);
    expect(client.store.read('User:1')?.name).toBe('Optimistic');
    await expect(result).resolves.toMatchObject({
      error: { data: { id: 'User-1', name: 'Partial' }, errors: [error], status: 200 },
      result: undefined,
    });
    expect((await result).error).toBeInstanceOf(GraphQLRequestError);
    expect(client.store.read('User:1')?.name).toBe('Original');
  },
);

test.each([{}, { data: false, errors: [{ message: 'Not an execution result' }] }])(
  'malformed mutation responses still reject instead of becoming expected execution errors (%j)',
  async (body) => {
    const mutations = { rename: mutation<{ __typename: 'User' }, object, object>('User') };
    const roots = {};
    const client = createClient<[typeof roots, typeof mutations]>({
      mutations,
      roots,
      transport: createGraphQLTransport<{ rename: { input: object; output: object } }>({
        fetch: async () => new Response(JSON.stringify(body)),
        live: false,
        mutations: { rename: { entity: 'User', field: 'rename', inputArg: false } },
        types: [{ type: 'User' }],
        url: '/graphql',
      }),
      types: [{ type: 'User' }],
    });
    await expect(client.mutations.rename({ input: {} })).rejects.toBeInstanceOf(
      GraphQLRequestError,
    );
  },
);

const failedQuery = (response: Response) =>
  createGraphQLTransport({
    fetch: async () => response,
    live: false,
    roots: { viewer: { type: 'User' } },
    types: [{ type: 'User' }],
    url: '/graphql',
  }).fetchQuery!('viewer', new Set(['name']));

// A proxy in front of the server answers with its own page. HTTP/2 has no status text.
test.fails.each([
  { message: 'Bad Gateway', statusText: 'Bad Gateway' },
  { message: 'HTTP 502', statusText: '' },
])('an HTML error page is reported as "$message"', async ({ message, statusText }) => {
  const page = '<!doctype html><html><body><h1>502 Bad Gateway</h1></body></html>';
  const response = new Response(page, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
    status: 502,
    statusText,
  });

  await expect(failedQuery(response)).rejects.toMatchObject({ message, status: 502 });
});

test('a failed response keeps its plain-text message', async () => {
  const response = new Response('Try again in a minute.', {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
    status: 503,
    statusText: 'Service Unavailable',
  });

  await expect(failedQuery(response)).rejects.toMatchObject({
    message: 'Try again in a minute.',
    status: 503,
  });
});

import { expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { dataView } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer } from '../http.ts';
import type { SourceDefinition } from '../source.ts';

/**
 * fate reads the whole `/fate` request body with `request.json()` and runs
 * every operation in it, with no cap on either. Each `test.fails` here fails
 * today because the oversized request is accepted and answered with 200
 * instead of being rejected with 413.
 *
 * The limits in the last test go through option names that don't exist yet
 * (`maxBodyBytes`, `maxOperations`); they're one possible shape.
 */
type Viewer = { __typename: 'Viewer'; id: string };

const viewerView = dataView<Viewer>('Viewer')({ id: true });
const viewerSource: SourceDefinition<Viewer> = { id: 'id', view: viewerView };

const createServer = (limits: { maxBodyBytes?: number; maxOperations?: number } = {}) => {
  const resolve = vi.fn(() => ({ __typename: 'Viewer' as const, id: 'v1' }));
  const fate = createFateServer({
    context: () => ({}),
    queries: { viewer: { resolve } },
    roots: { viewer: viewerView },
    sources: {
      getSource: singleSource(viewerSource),
      registry: createSourceRegistry([[viewerSource, { byIds: async () => [] }]]),
    },
    ...limits,
  });
  return { fate, resolve };
};

const operation = (id: number) => ({
  id: String(id),
  kind: 'query',
  name: 'viewer',
  select: ['id'],
});

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request('http://local/fate', {
    body,
    // Required by Node for streamed request bodies.
    duplex: 'half',
    headers: { 'content-type': 'application/json', ...headers },
    method: 'POST',
  } as RequestInit);

const MiB = 1024 * 1024;

// The default-limit tests below encode the recommendation that limits are on by
// default, at around 1 MiB and a few hundred operations. Sizes stay just above
// that so they fail clearly without slowing the suite.

test('a request within any reasonable limit is answered', async () => {
  const { fate, resolve } = createServer();

  const response = await fate.handleRequest(
    post(JSON.stringify({ operations: [operation(1)], version: 1 })),
  );

  expect(response.status).toBe(200);
  expect(resolve).toHaveBeenCalledTimes(1);
});

test.fails('rejects an oversized body with 413 before running it', async () => {
  const { fate, resolve } = createServer();
  // One valid operation padded to 2 MiB through an extra field that the
  // protocol ignores.
  const body = JSON.stringify({
    operations: [operation(1)],
    padding: 'x'.repeat(2 * MiB),
    version: 1,
  });

  const response = await fate.handleRequest(post(body));

  expect(response.status).toBe(413);
  expect(resolve).not.toHaveBeenCalled();
});

test.fails('stops reading a streamed body without Content-Length once it passes the limit', async () => {
  const { fate, resolve } = createServer();
  const chunk = new TextEncoder().encode(' '.repeat(MiB / 4));
  // 2 MiB in total, so a 1 MiB limit stops reading about halfway through.
  const chunks = 8;
  let pulled = 0;
  // JSON whitespace, then a valid request: a chunked upload a Content-Length
  // check alone would not catch.
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled < chunks) {
        pulled++;
        controller.enqueue(chunk);
      } else {
        controller.enqueue(
          new TextEncoder().encode(JSON.stringify({ operations: [operation(1)], version: 1 })),
        );
        controller.close();
      }
    },
  });

  const response = await fate.handleRequest(post(body));

  expect(response.status).toBe(413);
  expect(resolve).not.toHaveBeenCalled();
  expect(pulled).toBeLessThan(chunks);
});

test.fails('rejects a request with too many operations with 413 before running any', async () => {
  const { fate, resolve } = createServer();
  const operations = Array.from({ length: 10_000 }, (_, index) => operation(index));

  const response = await fate.handleRequest(post(JSON.stringify({ operations, version: 1 })));

  expect(response.status).toBe(413);
  expect(resolve).not.toHaveBeenCalled();
});

test.fails('lets the app configure both limits on createFateServer', async () => {
  const { fate, resolve } = createServer({ maxBodyBytes: 1024, maxOperations: 2 });

  const tooLarge = await fate.handleRequest(
    post(JSON.stringify({ operations: [operation(1)], padding: 'x'.repeat(2048), version: 1 })),
  );
  const tooMany = await fate.handleRequest(
    post(JSON.stringify({ operations: [operation(1), operation(2), operation(3)], version: 1 })),
  );
  const withinLimits = await fate.handleRequest(
    post(JSON.stringify({ operations: [operation(1), operation(2)], version: 1 })),
  );

  expect([tooLarge.status, tooMany.status, withinLimits.status]).toEqual([413, 413, 200]);
  expect(resolve).toHaveBeenCalledTimes(2);
});

import { expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { createClient } from '../../client.ts';
import { createHTTPTransport } from '../../httpTransport.ts';
import { mutation } from '../../mutation.ts';
import { clientRoot } from '../../root.ts';
import { view } from '../../view.ts';
import { dataView, list } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer, type FateServerFailure } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { openLiveStream } from './fixtures/live.ts';

type FileRow = { id: string; name: string; size: bigint | null };

const loadFile = (id: string): FileRow => {
  if (id === 'throws') {
    throw new Error('Load failed');
  }
  // JSON.stringify throws a TypeError for a BigInt.
  return { id, name: `File ${id}`, size: id === 'bigint' ? BigInt(5_000_000_000) : null };
};

const setup = () => {
  const file = dataView<FileRow>('File')({ id: true, name: true, size: true });
  const source = { id: 'id', view: file };
  const live = createLiveEventBus();
  const onError = vi.fn<(error: unknown, failure: FateServerFailure) => void>();
  const save = vi.fn(() => ({ id: 'saved', name: 'Saved' }));
  const server = createFateServer({
    live,
    mutations: { save: { resolve: save, type: 'File' } },
    onError,
    roots: { files: list(file) },
    sources: {
      getSource: singleSource(source),
      registry: createSourceRegistry([
        [source, { byIds: async ({ ids }) => ids.map((id) => loadFile(id)) }],
      ]),
    },
  });
  return { live, onError, save, server };
};

const read = (id: string) => ({
  id: `read-${id}`,
  ids: [id],
  kind: 'byId',
  select: ['name', 'size'],
  type: 'File',
});

const send = async ({ server }: ReturnType<typeof setup>, ...operations: Array<unknown>) => {
  const response = await server.handleRequest(
    new Request('http://local/fate', {
      body: JSON.stringify({ operations, version: 4 }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  );
  const { results } = (await response.json()) as { results: Array<{ id: string; ok: boolean }> };
  return results.map(({ id, ok }) => ({ id, ok }));
};

test('an operation that throws fails alone and is reported', async () => {
  const app = setup();
  expect(await send(app, read('one'), read('throws'))).toEqual([
    { id: 'read-one', ok: true },
    { id: 'read-throws', ok: false },
  ]);
  expect(app.onError.mock.calls).toEqual([[expect.any(Error), { kind: 'byId', name: 'File' }]]);
});

test.fails('a result that JSON cannot hold fails alone', async () => {
  const app = setup();
  expect(await send(app, read('one'), read('bigint'))).toEqual([
    { id: 'read-one', ok: true },
    { id: 'read-bigint', ok: false },
  ]);
});

test.fails('a result that JSON cannot hold is reported with its operation', async () => {
  const app = setup();
  await send(app, read('one'), read('bigint'));
  expect(app.onError.mock.calls).toEqual([[expect.any(TypeError), { kind: 'byId', name: 'File' }]]);
});

test.fails('a saved mutation succeeds next to a read that JSON cannot hold', async () => {
  const { save, server } = setup();
  const fetch = vi.fn((url: RequestInfo | URL, init?: RequestInit) =>
    server.handleRequest(new Request(url, init)),
  );
  type File = FileRow & { __typename: 'File' };
  const mutations = { save: mutation<File, { name: string }, File>('File') };
  const roots = { file: clientRoot<File, 'File'>('File') };
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: createHTTPTransport({ fetch, live: false, url: 'http://local/fate' }),
    types: [{ type: 'File' }],
  });
  const FileView = view<File>()({ id: true, name: true });
  const FileSizeView = view<File>()({ id: true, size: true });
  const [mutationResult, readResult] = await Promise.allSettled([
    client.mutations.save({ input: { name: 'Saved' }, view: FileView }),
    client.request({ file: { id: 'bigint', view: FileSizeView } }),
  ]);
  expect(fetch).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  expect(readResult.status).toBe('rejected');
  expect(mutationResult.status).toBe('fulfilled');
});

const updateThenUpdateAnother = async (id: string) => {
  const { live, onError, server } = setup();
  const { control, reader } = await openLiveStream(server);
  try {
    const response = await control(
      [id, 'one'].map((entityId) => ({
        entityId,
        id: `live-${entityId}`,
        kind: 'subscribe',
        select: ['name', 'size'],
        type: 'File',
      })),
    );
    expect(response.status).toBe(200);
    const next = async () => {
      const { done, value } = await reader.read();
      return done ? 'closed' : new TextDecoder().decode(value);
    };
    live.update('File', id);
    const failed = await next();
    live.update('File', 'one');
    const updated = await next();
    return { failed, onError, updated };
  } finally {
    await reader.cancel();
  }
};

test('a live event that throws is reported and keeps the stream open', async () => {
  const { failed, onError, updated } = await updateThenUpdateAnother('throws');
  expect(failed).toContain('event: error');
  expect(updated).toContain('File one');
  expect(onError.mock.calls).toEqual([[expect.any(Error), { kind: 'subscribe', name: 'File' }]]);
});

test.fails('a live event that JSON cannot hold keeps the stream open', async () => {
  const { failed, updated } = await updateThenUpdateAnother('bigint');
  expect(failed).toContain('event: error');
  expect(updated).toContain('File one');
});

test.fails('a live event that JSON cannot hold is reported', async () => {
  const { onError } = await updateThenUpdateAnother('bigint');
  expect(onError.mock.calls).toEqual([
    [expect.any(TypeError), { kind: 'subscribe', name: 'File' }],
  ]);
});

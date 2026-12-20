import { expect, test, vi } from 'vite-plus/test';
import { singleSource } from '../../__tests__/fixtures/single-source.ts';
import { FateRequestError } from '../../protocol.ts';
import { dataView, list } from '../dataView.ts';
import { createSourceRegistry } from '../executor.ts';
import { createFateServer, type FateServerFailure } from '../http.ts';
import { createLiveEventBus } from '../live.ts';
import { openLiveStream } from './fixtures/live.ts';

type FileRow = { id: string; name: string; size: bigint | null };

const loadFile = (id: string): FileRow => {
  if (id === 'issues') {
    throw new FateRequestError('VALIDATION_ERROR', 'Invalid file', {
      issues: [{ max: BigInt(5_000_000_000) }],
    });
  }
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

test('a result that JSON cannot hold fails alone', async () => {
  const app = setup();
  expect(await send(app, read('one'), read('bigint'))).toEqual([
    { id: 'read-one', ok: true },
    { id: 'read-bigint', ok: false },
  ]);
});

test('a result that JSON cannot hold is reported with its operation', async () => {
  const app = setup();
  await send(app, read('one'), read('bigint'));
  expect(app.onError.mock.calls).toEqual([[expect.any(TypeError), { kind: 'byId', name: 'File' }]]);
});

test('a saved mutation succeeds next to a read that JSON cannot hold', async () => {
  const app = setup();
  const save = { id: 'write', kind: 'mutation', name: 'save', select: ['name'] };
  expect(await send(app, save, read('bigint'))).toEqual([
    { id: 'write', ok: true },
    { id: 'read-bigint', ok: false },
  ]);
  expect(app.save).toHaveBeenCalledOnce();
});

test('a mutation result that JSON cannot hold is reported without re-running the mutation', async () => {
  const app = setup();
  const error = new TypeError('Invalid JSON');
  const toJSON = vi.fn(() => {
    throw error;
  });
  app.save.mockImplementation(() => ({
    id: 'saved',
    name: 'Saved',
    toJSON,
  }));
  const save = { id: 'write', kind: 'mutation', name: 'save', select: ['name'] };
  expect(await send(app, save, read('one'))).toEqual([
    { id: 'write', ok: false },
    { id: 'read-one', ok: true },
  ]);
  expect(app.save).toHaveBeenCalledOnce();
  expect(toJSON).toHaveBeenCalledOnce();
  expect(app.onError.mock.calls).toEqual([[error, { kind: 'mutation', name: 'save' }]]);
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

test('a live event that JSON cannot hold keeps the stream open', async () => {
  const { failed, updated } = await updateThenUpdateAnother('bigint');
  expect(failed).toContain('event: error');
  expect(updated).toContain('File one');
});

test('a live event that JSON cannot hold is reported', async () => {
  const { onError } = await updateThenUpdateAnother('bigint');
  expect(onError.mock.calls).toEqual([
    [expect.any(TypeError), { kind: 'subscribe', name: 'File' }],
  ]);
});

test('an unserializable live error does not block later events on the same subscription', async () => {
  const { live, onError, server } = setup();
  const { control, reader } = await openLiveStream(server);
  try {
    const response = await control([
      { entityId: 'issues', id: 'file', kind: 'subscribe', select: ['name'], type: 'File' },
    ]);
    expect(response.status).toBe(200);
    live.update('File', 'issues', { eventId: 'bad' });
    live.delete('File', 'issues', { eventId: 'good' });
    const next = async () => new TextDecoder().decode((await reader.read()).value);
    const failed = await next();
    expect(failed).toContain('id:\nevent: error');
    expect(failed).toContain('INTERNAL_ERROR');
    const recovered = await next();
    expect(recovered).toContain('id: good\nevent: next');
    expect(recovered).toContain('"delete":true');
    expect(onError.mock.calls).toEqual([
      [expect.any(TypeError), { kind: 'subscribe', name: 'File' }],
    ]);
  } finally {
    await reader.cancel();
  }
});

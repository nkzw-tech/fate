import { setImmediate } from 'node:timers/promises';
import { clientValueRoot, createClient, FateRequestError, valueMutation } from '@nkzw/fate';
import { createPersistence } from '@nkzw/fate/persistence';
import { Effect, Fiber } from 'effect';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { mutate, read } from '../index.ts';

const setup = (online = () => true) => {
  const disk = new Map<string, unknown>();
  const lock = Promise.withResolvers<void>();
  const roots = { color: clientValueRoot<string>() };
  const mutations = { save: valueMutation<{ color: string }, string>() };
  const fetchQuery = vi.fn(async () => 'blue');
  const send = vi.fn().mockResolvedValue('green');
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence: createPersistence({
      key: 'palette',
      online,
      // One client starts with an empty store and a blocked journal lock.
      storage: {
        exclusive: (_, run) => lock.promise.then(run),
        read: async (key) => disk.get(key),
        scan: async (prefix, after, limit) =>
          [...disk.keys()]
            .filter((key) => key.startsWith(prefix) && (!after || key > after))
            .sort()
            .slice(0, limit)
            .map((key) => ({ key, value: disk.get(key) })),
        async writeBatch(entries) {
          for (const [key, value] of entries) {
            if (value === undefined) {
              disk.delete(key);
            } else {
              disk.set(key, value);
            }
          }
        },
      },
    }),
    roots,
    transport: { fetchById: vi.fn(), fetchQuery, mutate: send, mutateDurably: send },
    types: [],
  });
  const session = client.persistence!;
  onTestFinished(() => session.dispose());
  return { client, fetchQuery, release: lock.resolve, send, session };
};

test('a network-only read waits for startup even when its disk retention is zero', async () => {
  const { client, fetchQuery, release, session } = setup();
  const result = Effect.runPromise(
    read((signal) =>
      client.request(
        { color: { value: true } },
        { mode: 'network-only', persist: { maxAge: 0 }, signal },
      ),
    ),
  );
  await setImmediate();
  expect(session.getSnapshot().status).toBe('restoring');
  expect(fetchQuery).not.toHaveBeenCalled();
  release();
  await expect(result).resolves.toEqual({ color: 'blue' });
  expect(fetchQuery).toHaveBeenCalledOnce();
});

test('interruption during restore cancels the read but leaves a submitted immediate write intact', async () => {
  const { client, fetchQuery, release, send } = setup();
  const load = vi.fn((signal: AbortSignal) =>
    client.request({ color: { value: true } }, { mode: 'network-only', signal }),
  );
  const reader = Effect.runFork(read(load));
  let handle!: ReturnType<typeof client.mutations.save>;
  const save = mutate(() => {
    handle = client.mutations.save({ input: { color: 'green' }, persist: false });
    return handle;
  });
  expect(handle).toBeUndefined();
  const writer = Effect.runFork(save);
  await setImmediate();
  expect(load).toHaveBeenCalledOnce();
  await expect(handle.locallyPersisted).rejects.toThrow('not persisted locally');
  await Effect.runPromise(Fiber.interrupt(reader));
  await Effect.runPromise(Fiber.interrupt(writer));
  expect(send).not.toHaveBeenCalled();
  release();
  await expect(handle).resolves.toMatchObject({ result: 'green' });
  expect(send).toHaveBeenCalledOnce();
  expect(fetchQuery).not.toHaveBeenCalled();
});

test('two observers see one refusal after an offline edit was saved locally', async () => {
  let online = false;
  const { client, release, send, session } = setup(() => online);
  release();
  send.mockRejectedValue(new FateRequestError('BAD_REQUEST', 'Invalid color'));
  const handle = client.mutations.save({ input: { color: 'green' } });
  const saved = read(() => handle.locallyPersisted);
  const refusal = Effect.flip(mutate(() => handle));
  const results = Promise.all([Effect.runPromise(refusal), Effect.runPromise(refusal)]);
  await Effect.runPromise(saved);
  expect(session.getSnapshot().mutations).toMatchObject([{ status: 'queued' }]);
  expect(send).not.toHaveBeenCalled();
  online = true;
  session.retry();
  const denied = { _tag: 'Rejected', error: { code: 'BAD_REQUEST' } };
  await expect(results).resolves.toMatchObject([denied, denied]);
  await expect(Effect.runPromise(saved)).resolves.toBeUndefined();
  expect(send).toHaveBeenCalledOnce();
});

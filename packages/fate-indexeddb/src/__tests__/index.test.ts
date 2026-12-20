import 'fake-indexeddb/auto';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createIndexedDBStorage } from '../index.ts';

afterEach(() => vi.unstubAllGlobals());

test('batch reads preserve order, duplicates and absent values and detach stored objects', async () => {
  const storage = createIndexedDBStorage({ name: crypto.randomUUID() });
  await storage.writeBatch([
    ['a', { value: 1 }],
    ['b', { value: 2 }],
  ]);
  expect(await storage.readMany!([])).toEqual([]);
  const values = await storage.readMany!(['b', 'missing', 'a', 'b']);
  expect(values).toEqual([{ value: 2 }, undefined, { value: 1 }, { value: 2 }]);
  (values[0] as { value: number }).value = 3;
  expect(await storage.read('b')).toEqual({ value: 2 });
});

test('committed data survives opening another adapter and isolates account keys', async () => {
  const name = crypto.randomUUID();
  const first = createIndexedDBStorage({ name });
  const value = { entries: [{ input: 'pending' }], version: 1 };
  await first.writeBatch([['account:1', value]]);
  value.entries.length = 0;
  const next = createIndexedDBStorage({ name });
  expect(await next.read('account:1')).toEqual({ entries: [{ input: 'pending' }], version: 1 });
  expect(await next.read('account:2')).toBeUndefined();
});

test('failed replacement leaves the previous durable value intact', async () => {
  const storage = createIndexedDBStorage({ name: crypto.randomUUID() });
  await storage.writeBatch([['key', { saved: true }]]);
  await expect(storage.writeBatch([['key', { invalid: () => {} }]])).rejects.toThrow();
  expect(await storage.read('key')).toEqual({ saved: true });
});

test('notifications propagate across adapter instances and unsubscribe', async () => {
  const name = crypto.randomUUID();
  const first = createIndexedDBStorage({ name });
  const second = createIndexedDBStorage({ name });
  const listener = vi.fn();
  const stopFirst = first.subscribe!('key', () => {});
  const stopSecond = second.subscribe!('key', listener);
  try {
    await first.writeBatch([['key', { value: 1 }]]);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
  } finally {
    stopFirst();
    stopSecond();
  }
});

test('uses a database-scoped Web Lock when available', async () => {
  const request = vi.fn(async (_key: string, run: () => Promise<unknown>) => run());
  vi.stubGlobal('navigator', { locks: { request } });
  const storage = createIndexedDBStorage({ name: 'test-db' });
  await expect(storage.exclusive('account:write', async () => 42)).resolves.toBe(42);
  expect(request.mock.calls[0][0]).toBe('fate:["test-db","account:write"]');
});

test('a late write after navigation cannot borrow the new document’s Web Locks', async () => {
  const previous = vi.fn(async (_key: string, run: () => Promise<unknown>) => run());
  const current = vi.fn();
  vi.stubGlobal('navigator', { locks: { request: previous } });
  const storage = createIndexedDBStorage();
  vi.stubGlobal('navigator', { locks: { request: current } });
  await storage.exclusive('write', async () => {});
  expect(current).not.toHaveBeenCalled();
  expect(previous).toHaveBeenCalledOnce();
});

test('without Web Locks, adapters queue updates to the same key even after a failure', async () => {
  vi.stubGlobal('navigator', {});
  const name = crypto.randomUUID();
  const first = createIndexedDBStorage({ name });
  const second = createIndexedDBStorage({ name });
  const append = (storage: typeof first, value: string) =>
    storage.exclusive('write', async () => {
      const previous = (await storage.read('edits')) ?? '';
      const next = String(previous) + value;
      await storage.writeBatch([['edits', next]]);
      return next;
    });

  const error = new Error('failed edit');
  const results = await Promise.allSettled([
    append(first, 'a'),
    second.exclusive('write', async () => {
      throw error;
    }),
    append(second, 'b'),
    append(first, 'c'),
  ]);
  expect(results).toEqual([
    { status: 'fulfilled', value: 'a' },
    { reason: error, status: 'rejected' },
    { status: 'fulfilled', value: 'ab' },
    { status: 'fulfilled', value: 'abc' },
  ]);
  expect(await createIndexedDBStorage({ name }).read('edits')).toBe('abc');
});

test('without Web Locks, unrelated keys and databases can run independently', async () => {
  vi.stubGlobal('navigator', undefined);
  const first = createIndexedDBStorage({ name: 'first' });
  const other = createIndexedDBStorage({ name: 'other' });
  await first.exclusive('a', async () => {
    await first.exclusive('b', async () => {});
    await other.exclusive('a', async () => {});
  });
});

test('long lock names fit Safari limits and preserve database and key isolation', async () => {
  const request = vi.fn(async (key: string, run: () => Promise<unknown>) => {
    if (key.length > 1024) {
      throw new DOMException('Lock name exceeds 1024 characters', 'NotSupportedError');
    }
    return run();
  });
  vi.stubGlobal('navigator', { locks: { request } });
  const key = 'schema:'.repeat(1024);
  const first = createIndexedDBStorage({ name: 'first' });
  const second = createIndexedDBStorage({ name: 'first' });
  const other = createIndexedDBStorage({ name: 'other' });
  await expect(first.exclusive(key, async () => 42)).resolves.toBe(42);
  await second.exclusive(key, async () => {});
  await second.exclusive(key + ':other', async () => {});
  await other.exclusive(key, async () => {});
  await createIndexedDBStorage({ name: key }).exclusive('short', async () => {});
  const names = request.mock.calls.map(([name]) => name);
  expect(names[0]).toBe(names[1]);
  expect(new Set(names).size).toBe(4);
  expect(names.every((name) => name.length <= 1024)).toBe(true);
  await expect(
    first.exclusive(key, async () => {
      throw new Error('failed');
    }),
  ).rejects.toThrow('failed');
});

test('bounded scans are ordered and isolated, and batches support deletion', async () => {
  const storage = createIndexedDBStorage({ name: crypto.randomUUID() });
  await storage.writeBatch([
    ['cache:c', 3],
    ['other:a', 0],
    ['cache:a', 1],
    ['cache:b', 2],
  ]);
  expect(await storage.scan('cache:', undefined, 2)).toEqual([
    { key: 'cache:a', value: 1 },
    { key: 'cache:b', value: 2 },
  ]);
  expect(await storage.scan('cache:', 'cache:b', 2)).toEqual([{ key: 'cache:c', value: 3 }]);
  await storage.writeBatch([
    ['cache:a', undefined],
    ['cache:b', 4],
  ]);
  expect(await storage.read('cache:a')).toBeUndefined();
  expect(await storage.read('cache:b')).toBe(4);
});

test('scan bounds include the full prefix and resume strictly after the cursor', async () => {
  const storage = createIndexedDBStorage({ name: crypto.randomUUID() });
  await storage.writeBatch([
    ['a\uffff', 1],
    ['a\uffff\uffff', 2],
    ['b', 3],
    ['\uffff', 4],
    ['\uffff:a', 5],
  ]);
  expect(await storage.scan('a\uffff', 'a')).toEqual([
    { key: 'a\uffff', value: 1 },
    { key: 'a\uffff\uffff', value: 2 },
  ]);
  expect(await storage.scan('a\uffff', 'b')).toEqual([]);
  expect(await storage.scan('a\uffff', undefined, 0)).toEqual([]);
  expect(await storage.scan('\uffff', '\uffff')).toEqual([{ key: '\uffff:a', value: 5 }]);
});

test('a failed batch rolls back every write', async () => {
  const storage = createIndexedDBStorage({ name: crypto.randomUUID() });
  await storage.writeBatch([['key', 'Original']]);
  await expect(
    storage.writeBatch([
      ['key', 'Changed'],
      ['invalid', () => {}],
    ]),
  ).rejects.toThrow();
  expect(await storage.read('key')).toBe('Original');
});

test('batch commits notify subscribers even when the writer has no subscription', async () => {
  const name = crypto.randomUUID();
  const writer = createIndexedDBStorage({ name });
  const reader = createIndexedDBStorage({ name });
  const listener = vi.fn();
  const stop = reader.subscribe!('key', listener);
  try {
    await writer.writeBatch([['key', 'Saved']]);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    expect(await reader.read('key')).toBe('Saved');
  } finally {
    stop();
  }
});

test('bounded operations share one database connection while holding an exclusive lock', async () => {
  vi.stubGlobal('navigator', {
    locks: { request: async (_key: string, run: () => Promise<unknown>) => run() },
  });
  const storage = createIndexedDBStorage({ name: crypto.randomUUID() });
  const open = vi.spyOn(globalThis.indexedDB, 'open');
  try {
    await storage.exclusive('cache', async () => {
      await storage.writeBatch([['key', 'Saved']]);
      for (let index = 0; index < 10; index++) {
        expect(await storage.read('key')).toBe('Saved');
      }
    });
    expect(open).toHaveBeenCalledTimes(1);
    await storage.read('key');
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    open.mockRestore();
  }
});

test('prefix scans include the entire Unicode suffix range', async () => {
  const storage = createIndexedDBStorage({ name: crypto.randomUUID() });
  await storage.writeBatch([
    ['cache:a', 1],
    ['cache:\uffffsuffix', 2],
    ['other:a', 3],
  ]);
  expect(await storage.scan('cache:')).toEqual([
    { key: 'cache:a', value: 1 },
    { key: 'cache:\uffffsuffix', value: 2 },
  ]);
});

test('observer exceptions do not reject a successfully committed write', async () => {
  const storage = createIndexedDBStorage({ name: crypto.randomUUID() });
  const stop = storage.subscribe!('key', () => {
    throw new Error('Broken observer');
  });
  try {
    await expect(storage.writeBatch([['key', 'Saved']])).resolves.toBeUndefined();
    expect(await storage.read('key')).toBe('Saved');
  } finally {
    stop();
  }
});

test('deletes exact keys and prefix ranges atomically, notifying only after commit', async () => {
  const storage = createIndexedDBStorage({ name: crypto.randomUUID() });
  const keys = ['a', 'aa', 'a:', 'a:\uffffx', 'a;', 'b:', '\uffff', '\uffffx'];
  await storage.writeBatch(keys.map((key) => [key, key]));
  const listener = vi.fn();
  const stop = storage.subscribe!('a', listener);
  try {
    const remove = () => storage.deleteRanges!({ keys: ['a'], prefixes: ['a:', '\uffff'] });
    const original = IDBObjectStore.prototype.delete;
    const failure = vi.spyOn(IDBObjectStore.prototype, 'delete');
    failure.mockImplementation(function (this: IDBObjectStore, key) {
      if (typeof key !== 'string') {
        throw new Error('Range deletion failed');
      }
      return original.call(this, key);
    });
    try {
      await expect(remove()).rejects.toThrow('Range deletion failed');
    } finally {
      failure.mockRestore();
    }
    expect(listener).not.toHaveBeenCalled();
    expect(await storage.readMany!(keys)).toEqual(keys);
    await remove();
    expect(listener).toHaveBeenCalledOnce();
    expect((await storage.scan('')).map(({ key }) => key)).toEqual(['a;', 'aa', 'b:']);
  } finally {
    stop();
  }
});

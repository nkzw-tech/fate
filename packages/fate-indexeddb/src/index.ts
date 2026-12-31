import type { PersistenceStorage, PersistenceStorageWrite } from '@nkzw/fate/persistence';
import { openDB } from 'idb';

/** Chooses the IndexedDB database used to store client data. */
export type IndexedDBStorageOptions = Readonly<{ name?: string | undefined }>;

const localLocks = new Map<string, Promise<unknown>>();

// IndexedDB sorts strings by UTF-16 code units.
const prefixEnd = (prefix: string) => {
  for (let index = prefix.length - 1; index >= 0; index--) {
    const unit = prefix.charCodeAt(index);
    if (unit < 0xff_ff) {
      return prefix.slice(0, index) + String.fromCharCode(unit + 1);
    }
  }
};

const prefixRange = (prefix: string, lower = prefix, lowerOpen = false) => {
  const upper = prefixEnd(prefix);
  return upper === undefined
    ? IDBKeyRange.lowerBound(lower, lowerOpen)
    : IDBKeyRange.bound(lower, upper, lowerOpen, true);
};

/**
 * Creates a browser storage adapter that persists client data and mutation writes in IndexedDB.
 *
 * @example
 * const storage = createIndexedDBStorage({ name: 'shop' });
 */
export function createIndexedDBStorage({
  name = 'fate',
}: IndexedDBStorageOptions = {}): PersistenceStorage {
  // After navigation, globalThis can point at the next document. A late write
  // must not leave that document holding a lock for a suspended callback.
  const locks = globalThis.navigator?.locks;
  let connectionLeases = 0;
  let connection: ReturnType<typeof openDB> | undefined;
  const releaseDatabase = () => {
    if (--connectionLeases === 0) {
      const previous = connection;
      connection = undefined;
      void previous?.then(
        (db) => db.close(),
        () => {},
      );
    }
  };
  const acquireDatabase = async () => {
    connectionLeases++;
    try {
      return await (connection ??= openDB(name, 1, {
        upgrade(db) {
          db.createObjectStore('fate');
        },
      }));
    } catch (error) {
      releaseDatabase();
      throw error;
    }
  };
  const listeners = new Map<string, Set<() => void>>();
  let channel: BroadcastChannel | undefined;
  const notify = (key: string) => {
    for (const listener of listeners.get(key) ?? []) {
      try {
        listener();
      } catch {
        /* Observers cannot turn a committed write into a failed write. */
      }
    }
  };
  const broadcast = (keys: Array<string>) => {
    try {
      const sender =
        channel ??
        (typeof BroadcastChannel !== 'undefined'
          ? new BroadcastChannel(`fate:${name}`)
          : undefined);
      try {
        sender?.postMessage(keys);
      } finally {
        if (sender !== channel) {
          sender?.close();
        }
      }
    } catch {
      /* Notifications are best effort; delivery also reconciles the journal. */
    }
    for (const key of keys) {
      notify(key);
    }
  };
  const commit = async (
    entries: ReadonlyArray<PersistenceStorageWrite>,
    prefixes?: ReadonlyArray<string>,
  ) => {
    const db = await acquireDatabase();
    try {
      const transaction = db.transaction('fate', 'readwrite');
      try {
        const writes = entries.map(async ([key, value]) =>
          value === undefined ? transaction.store.delete(key) : transaction.store.put(value, key),
        );
        if (prefixes) {
          writes.push(
            ...prefixes.map(async (prefix) => transaction.store.delete(prefixRange(prefix))),
          );
        }
        await Promise.all(writes);
        await transaction.done;
      } catch (error) {
        try {
          transaction.abort();
        } catch {
          /* Already aborted. */
        }
        await transaction.done.catch(() => {});
        throw error;
      }
    } finally {
      releaseDatabase();
    }
    broadcast([...new Set(entries.map(([key]) => key))]);
  };
  return {
    deleteRanges({ keys, prefixes }) {
      return commit(
        keys.map((key) => [key, undefined]),
        prefixes,
      );
    },
    exclusive(key, run) {
      const lockName = `fate:${JSON.stringify([name, key])}`;
      const withConnection = async () => {
        // A cache traversal can reuse one connection across many small transactions.
        connectionLeases++;
        try {
          return await run();
        } finally {
          releaseDatabase();
        }
      };
      if (!locks?.request) {
        const previous = localLocks.get(lockName) ?? Promise.resolve();
        const next = previous.then(withConnection, withConnection);
        localLocks.set(lockName, next);
        return next.finally(() => {
          if (localLocks.get(lockName) === next) {
            localLocks.delete(lockName);
          }
        });
      }
      const request = (lockName: string) => locks.request(lockName, withConnection);
      return lockName.length <= 1024
        ? request(lockName)
        : crypto.subtle
            .digest('SHA-256', new TextEncoder().encode(lockName))
            .then((digest) =>
              request(
                `fate:sha256:${Array.from(new Uint8Array(digest), (byte) =>
                  byte.toString(16).padStart(2, '0'),
                ).join('')}`,
              ),
            );
    },
    async read(key) {
      const db = await acquireDatabase();
      try {
        return await db.get('fate', key);
      } finally {
        releaseDatabase();
      }
    },
    async readMany(keys) {
      if (!keys.length) {
        return [];
      }
      const db = await acquireDatabase();
      try {
        const transaction = db.transaction('fate');
        const [values] = await Promise.all([
          Promise.all(keys.map((key) => transaction.store.get(key))),
          transaction.done,
        ]);
        return values;
      } finally {
        releaseDatabase();
      }
    },
    async scan(prefix, after, limit = 64) {
      const lowerOpen = after !== undefined && after >= prefix;
      const lower = lowerOpen ? after : prefix;
      if (!(limit > 0) || !lower.startsWith(prefix)) {
        return [];
      }
      const range = prefixRange(prefix, lower, lowerOpen);
      const count = Math.min(Math.ceil(limit), 0xff_ff_ff_ff);
      const db = await acquireDatabase();
      try {
        const transaction = db.transaction('fate');
        const [keys, values] = await Promise.all([
          transaction.store.getAllKeys(range, count),
          transaction.store.getAll(range, count),
          transaction.done,
        ]);
        return keys.map((key, index) => ({ key: String(key), value: values[index] }));
      } finally {
        releaseDatabase();
      }
    },
    subscribe(key, listener) {
      if (!channel && typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(`fate:${name}`);
        channel.onmessage = ({ data }) => {
          for (const key of Array.isArray(data) ? data : [data]) {
            if (typeof key === 'string') {
              notify(key);
            }
          }
        };
      }
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (!set.size) {
          listeners.delete(key);
        }
        if (!listeners.size) {
          channel?.close();
          channel = undefined;
        }
      };
    },
    writeBatch(entries) {
      return commit(entries);
    },
  };
}

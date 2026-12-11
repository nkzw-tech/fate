import type { PersistenceStorage } from '@nkzw/fate/persistence';

export function memoryStorage(): PersistenceStorage {
  const values = new Map<string, unknown>();
  const locks = new Map<string, Promise<unknown>>();
  return {
    exclusive(key, run) {
      const promise = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(run);
      locks.set(key, promise);
      return promise;
    },
    async read(key) {
      return structuredClone(values.get(key));
    },
    async scan(prefix, after, limit = 64) {
      return [...values.keys()]
        .filter((key) => key.startsWith(prefix) && (!after || key > after))
        .sort()
        .slice(0, limit)
        .map((key) => ({ key, value: structuredClone(values.get(key)) }));
    },
    async writeBatch(entries) {
      for (const [key, value] of structuredClone(entries)) {
        if (value === undefined) {
          values.delete(key);
        } else {
          values.set(key, value);
        }
      }
    },
  };
}

import type { PersistenceStorage } from '@nkzw/fate/persistence';

// In-memory storage whose reads can be held, like a slow IndexedDB, until the
// test releases them.
export const slowStorage = () => {
  const values = new Map<string, unknown>();
  let held: PromiseWithResolvers<void> | undefined;
  const wait = () => held?.promise;
  const storage: PersistenceStorage = {
    exclusive: (_key, run) => run(),
    async read(key) {
      await wait();
      return structuredClone(values.get(key));
    },
    async scan(prefix, after, limit = 64) {
      await wait();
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
  return {
    hold: () => {
      held = Promise.withResolvers<void>();
    },
    release: () => {
      held?.resolve();
      held = undefined;
    },
    storage,
  };
};

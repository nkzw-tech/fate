import type { PersistenceSession } from './persistence-types.ts';

// Reads and immediate writes wait for startup but can continue in memory.
// Durable writes await session.ready directly and still reject on failure.
export function waitForRestore(session: PersistenceSession) {
  return session.ready.catch((error: unknown) => {
    if (session.getSnapshot().status !== 'error') {
      throw error;
    }
  });
}

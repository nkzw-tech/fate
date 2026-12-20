import {
  persistenceEntrySize,
  persistencePageSize,
  readPersistenceBatch,
} from './persistence-utils.ts';
import type { PersistenceStorage, PersistenceStorageWrite } from './persistence.ts';
import { randomUUID } from './randomUUID.ts';

// A session binds once, under the same lock used to erase and commit data.
// Notifications alone cannot fence a suspended tab or a backend without subscribe.
export class PersistenceAccount {
  private readonly generationKey: string;
  private generation?: string;
  generationBytes = 0;

  constructor(
    private readonly storage: PersistenceStorage,
    readonly key: string,
    private readonly assertActive: () => void,
    private readonly onErased: () => void,
  ) {
    this.generationKey = JSON.stringify([key, 'generation']);
  }

  private check(current: unknown) {
    if (current !== this.generation) {
      this.onErased();
      throw new Error('fate: Saved data for this account was erased.');
    }
  }

  async assertCurrent() {
    this.check(await this.storage.read(this.generationKey));
    this.assertActive();
  }

  async readHeader(key: string) {
    const [current, header] = await readPersistenceBatch(this.storage, [this.generationKey, key]);
    this.check(current);
    return header;
  }

  exclusive<T>(run: (header: unknown) => Promise<T>, headerKey?: string) {
    return this.storage.exclusive(`${this.key}:write`, async () => {
      const batch =
        headerKey === undefined
          ? undefined
          : await readPersistenceBatch(this.storage, [this.generationKey, headerKey]);
      const current = batch ? batch[0] : await this.storage.read(this.generationKey);
      this.assertActive();
      if (this.generation !== undefined) {
        this.check(current);
      } else {
        if (current !== undefined && typeof current !== 'string') {
          throw new Error('fate: Invalid persistence generation.');
        }
        const generation = current ?? randomUUID();
        if (current === undefined) {
          await this.storage.writeBatch([[this.generationKey, generation]]);
        }
        this.generation = generation;
        this.generationBytes = persistenceEntrySize(this.generationKey, generation);
      }
      return run(batch?.[1]);
    });
  }

  async erase(clientHeader: string, prefixes: ReadonlyArray<string>) {
    const keys = [this.key, clientHeader, this.generationKey];
    if (this.storage.deleteRanges) {
      this.assertActive();
      return this.storage.deleteRanges({ keys, prefixes });
    }
    const writes: Array<PersistenceStorageWrite> = keys.map((key) => [key, undefined]);
    for (const prefix of prefixes) {
      let after: string | undefined;
      while (true) {
        const entries = await this.storage.scan(prefix, after, persistencePageSize);
        if (!entries.length) {
          break;
        }
        for (const { key } of entries) {
          writes.push([key, undefined]);
          after = key;
        }
      }
    }
    this.assertActive();
    await this.storage.writeBatch(writes);
  }
}

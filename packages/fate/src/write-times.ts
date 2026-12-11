import type { EntityId } from './types.ts';

const latest = (left: number | undefined, right: number | undefined) =>
  left === undefined ? right : right === undefined ? left : Math.max(left, right);

/**
 * Wall-clock times of writes to the browser cache. Hydrating with
 * `prefer-snapshot` keeps data the browser wrote after a snapshot was created.
 */
export default class WriteTimes {
  private readonly fields = new Map<EntityId, Map<string, number>>();
  private readonly lists = new Map<string, number>();
  private readonly records = new Map<EntityId, number>();
  private readonly roots = new Map<string, number>();

  field(id: EntityId, field: string) {
    return latest(this.records.get(id), this.fields.get(id)?.get(field));
  }

  list(key: string) {
    return this.lists.get(key);
  }

  root(key: string) {
    return this.roots.get(key);
  }

  setField(id: EntityId, field: string, time: number) {
    let fields = this.fields.get(id);
    if (!fields) {
      fields = new Map();
      this.fields.set(id, fields);
    }
    fields.set(field, latest(fields.get(field), time)!);
  }

  setRecord(id: EntityId, time: number) {
    this.records.set(id, latest(this.records.get(id), time)!);
  }

  setList(key: string, time: number) {
    this.lists.set(key, latest(this.lists.get(key), time)!);
  }

  setRoot(key: string, time: number) {
    this.roots.set(key, latest(this.roots.get(key), time)!);
  }

  deleteRecord(id: EntityId) {
    this.fields.delete(id);
    this.records.delete(id);
  }

  deleteList(key: string) {
    this.lists.delete(key);
  }

  clear() {
    this.fields.clear();
    this.lists.clear();
    this.records.clear();
    this.roots.clear();
  }
}

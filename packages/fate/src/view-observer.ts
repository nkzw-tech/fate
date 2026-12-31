import type { Store } from './store.ts';
import type { ViewSnapshot } from './types.ts';
import { InvalidViewError } from './view.ts';

/** The latest result of reading a view, discriminated by its status. */
export type ViewState<T> =
  | Readonly<{ data: T; status: 'ready' }>
  | Readonly<{ error: unknown; status: 'error' }>
  | Readonly<{ status: 'missing' }>;

/** Subscribes to changes in a view and exposes its current snapshot. */
export type ViewObserver<T> = Readonly<{
  getSnapshot: () => ViewState<T>;
  subscribe: (listener: () => void) => () => void;
}>;

export function createViewObserver<T>(
  store: Store,
  read: () => { coverage: ViewSnapshot<any, any>['coverage']; data: T } | undefined,
  getRevision: () => number | undefined,
  recover: (notify: () => void) => () => void,
  live?: () => () => void,
): ViewObserver<T> {
  let state: ViewState<T> = { status: 'missing' };
  let fields: ReturnType<Store['observeFields']> | undefined;
  let release: (() => void) | undefined;
  let disconnect: (() => void) | undefined;
  const listeners = new Set<() => void>();
  let revision: number | undefined;
  const sample = (watch?: typeof fields) => {
    // Listeners can read the snapshot we just published. A synchronous write
    // must still be visible before its batched notification runs.
    const current = getRevision();
    if (!watch && current !== undefined && current === revision) {
      return state;
    }
    let snapshot;
    try {
      snapshot = read();
      if (snapshot) {
        if (state.status !== 'ready' || state.data !== snapshot.data) {
          state = { data: snapshot.data, status: 'ready' };
        }
      } else if (state.status !== 'missing') {
        state = { status: 'missing' };
      }
    } catch (error) {
      if (error instanceof InvalidViewError) {
        throw error;
      }
      if (state.status !== 'error' || state.error !== error) {
        state = { error, status: 'error' };
      }
    }
    revision = current;
    if (watch) {
      watch.update(snapshot?.coverage ?? []);
      if (!snapshot?.coverage.length) {
        release = recover(watch.changed);
      }
    }
    return state;
  };
  let published: ViewState<T>;
  function update() {
    release?.();
    release = undefined;
    const next = sample(fields);
    if (next !== published) {
      published = next;
      for (const notify of listeners) {
        notify();
      }
    }
  }
  function dispose() {
    fields?.dispose();
    fields = undefined;
    release?.();
    release = undefined;
    disconnect?.();
    disconnect = undefined;
  }
  return {
    getSnapshot: () => sample(),
    subscribe(listener) {
      if (!fields) {
        fields = store.observeFields(update, true);
        try {
          update();
          disconnect = live?.();
        } catch (error) {
          dispose();
          throw error;
        }
      }
      const notify = () => listener();
      listeners.add(notify);
      return () => {
        if (listeners.delete(notify) && !listeners.size) {
          dispose();
        }
      };
    },
  };
}

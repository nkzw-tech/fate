import { keyPart } from '../key.ts';
import type { createLiveSelection } from '../liveSelection.ts';
import type {
  FateLiveMessage,
  FateLiveSubscribeOperation,
  FateLiveConnectionSubscribeOperation,
} from '../protocol.ts';
import type { AnyRecord } from '../types.ts';
import type { LiveSourceEvent, LiveConnectionSourceEvent } from './live.ts';
import type { SourceDefinition } from './source.ts';

export type LiveServerSubscription = {
  completed?: true;
  controller: AbortController;
  items?: Set<LiveQueueItem>;
  nested: boolean;
  topic?: string;
  unsubscribe?: () => void;
};

export type LiveQueue = ReturnType<ReturnType<typeof createLiveScheduler>>;

type MembershipQueue = {
  active: number;
  kind: LiveQueueItem['kind'];
  pending: Set<LiveQueueItem>;
  type: string;
};

export type LiveQueueItem = {
  membership?: MembershipQueue;
  record?: string;
  subscription: LiveServerSubscription;
} & (
  | {
      error: unknown;
      kind: 'error';
      operation: FateLiveSubscribeOperation | FateLiveConnectionSubscribeOperation;
    }
  | {
      event: LiveSourceEvent;
      filter: ReturnType<typeof createLiveSelection>;
      kind: 'entity';
      operation: FateLiveSubscribeOperation;
      source: SourceDefinition<AnyRecord>;
    }
  | {
      event: LiveConnectionSourceEvent;
      kind: 'connection';
      operation: FateLiveConnectionSubscribeOperation;
    }
);

type Delivery = {
  finish: (item: LiveQueueItem) => void;
  resolve: (item: LiveQueueItem) => Promise<FateLiveMessage | undefined>;
  send: (message: FateLiveMessage, eventId?: string) => void;
  writable: () => boolean;
};

const first = <T>(items: Set<T>) => items.values().next().value;

// Dispatch one event per turn. Streams and subscriptions rejoin at the tail.
export function createLiveScheduler(maxConcurrentReads: number) {
  const waiting = new Set<() => void>();
  let active = 0;
  let scheduled = false;
  const pump = () => {
    while (waiting.size && active < maxConcurrentReads) {
      const dispatch = first(waiting)!;
      waiting.delete(dispatch);
      dispatch();
    }
    scheduled = false;
  };
  const schedule = () => {
    if (!scheduled && waiting.size && active < maxConcurrentReads) {
      scheduled = true;
      queueMicrotask(pump);
    }
  };

  return ({ finish, resolve, send, writable }: Delivery) => {
    const ready = new Set<LiveQueueItem>();
    const blocked = new Set<LiveQueueItem>();
    let admitted = 0;
    const memberships = new Map<string, MembershipQueue>();
    const groups = new Map<string, Set<LiveQueueItem>>();
    const running = new Set<LiveQueueItem>();
    const buffered = new Map<LiveQueueItem, FateLiveMessage>();
    let queued = 0;

    // Different projections can write to the same record or reorder the
    // same list. Run only the head of each of the affected queues.
    const consider = (item?: LiveQueueItem) => {
      if (
        item &&
        !running.has(item) &&
        !blocked.has(item) &&
        !item.membership?.pending.has(item) &&
        first(item.subscription.items!) === item &&
        (!item.record || first(groups.get(item.record)!) === item) &&
        (!item.subscription.topic || first(groups.get(item.subscription.topic)!) === item)
      ) {
        ready.add(item);
      }
    };
    const join = (item: LiveQueueItem, key: string) => {
      let group = groups.get(key);
      if (!group) {
        groups.set(key, (group = new Set()));
      }
      group.add(item);
    };
    const leave = (item: LiveQueueItem, key: string) => {
      const group = groups.get(key)!;
      group.delete(item);
      if (group.size) {
        consider(first(group));
      } else {
        groups.delete(key);
      }
    };

    // Nested selections can normalize records whose IDs aren't known until
    // after the read. Preserve stream order across them without walking data.
    const advance = () => {
      for (const item of blocked) {
        if (item.subscription.nested) {
          if (!admitted && !running.has(item)) {
            ready.add(item);
          }
          break;
        }
        blocked.delete(item);
        admitted++;
        consider(item);
      }
    };
    const release = (item: LiveQueueItem) => {
      const { subscription } = item;
      const items = subscription.items!;
      items.delete(item);
      if (item.record) {
        leave(item, item.record);
      }
      if (subscription.topic) {
        leave(item, subscription.topic);
      }
      const group = item.membership;
      if (group) {
        if (!group.pending.delete(item)) {
          group.active--;
        }
        for (const next of group.pending) {
          if (group.active && group.kind !== next.kind) {
            break;
          }
          group.pending.delete(next);
          group.kind = next.kind;
          group.active++;
          consider(next);
        }
        if (!group.active) {
          memberships.delete(group.type);
        }
      }
      if (!blocked.delete(item)) {
        admitted--;
      }
      if (items.size) {
        consider(first(items));
      } else {
        finish(item);
      }
      if (blocked.size) {
        advance();
      }
    };
    const request = () => {
      if (ready.size && running.size < 2 && writable()) {
        waiting.add(dispatch);
        schedule();
      }
    };
    const complete = (item: LiveQueueItem, message?: FateLiveMessage) => {
      running.delete(item);
      if (!item.subscription.controller.signal.aborted) {
        release(item);
        if (message) {
          send(
            message,
            item.kind === 'error' || message.kind === 'error' ? undefined : item.event.eventId,
          );
        }
      }
    };
    const run = async (item: LiveQueueItem) => {
      try {
        const message = await resolve(item);
        if (message && !item.subscription.controller.signal.aborted && !writable()) {
          // Keep this stream slot until pull(), but free the server slot.
          buffered.set(item, message);
        } else {
          complete(item, message);
        }
      } finally {
        active--;
        request();
        schedule();
      }
    };
    const dispatch = () => {
      const item = first(ready);
      if (!item || !writable()) {
        return;
      }
      ready.delete(item);
      queued--;
      running.add(item);
      active++;
      void run(item);
      request();
    };

    return {
      add(item: LiveQueueItem) {
        queued++;
        (item.subscription.items ??= new Set()).add(item);
        if (item.kind !== 'error') {
          const type =
            item.kind === 'entity'
              ? item.operation.type
              : (item.event.nodeType ?? item.operation.type);
          if (item.event.id != null) {
            item.record = keyPart(type) + item.event.id;
            join(item, item.record);
          }
          // A missing entity can free a slot in any list of its type. Allow
          // parallel reads until switching between entity and list events.
          let group = memberships.get(type);
          if (!group) {
            group = { active: 0, kind: item.kind, pending: new Set(), type };
            memberships.set(type, group);
          }
          item.membership = group;
          if (group.pending.size || group.kind !== item.kind) {
            group.pending.add(item);
          } else {
            group.active++;
          }
        }
        if (item.subscription.topic) {
          join(item, item.subscription.topic);
        }
        if (blocked.size || item.subscription.nested) {
          blocked.add(item);
          advance();
        } else {
          admitted++;
          consider(item);
        }
        request();
      },
      cancel(subscription: LiveServerSubscription) {
        if (!subscription.items) {
          return;
        }
        for (const item of subscription.items) {
          ready.delete(item);
          if (!running.has(item)) {
            queued--;
          }
          // A cancelled resolver still occupies its slots until it settles.
          if (buffered.delete(item)) {
            running.delete(item);
          }
          release(item);
        }
        if (!ready.size) {
          waiting.delete(dispatch);
        }
        request();
      },
      pull() {
        for (const [item, message] of buffered) {
          if (!writable()) {
            break;
          }
          buffered.delete(item);
          complete(item, message);
        }
        request();
      },
      get size() {
        return queued;
      },
    };
  };
}

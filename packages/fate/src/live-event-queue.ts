import { GraphQLRequestError } from './graphql-error.ts';
import { isTransientStatus, type liveRetryGroup } from './live-retry.ts';
import { FateHTTPError } from './protocol.ts';
import { ReconcilesLiveUpdates, type LiveHandlers } from './transport.ts';

const liveMaxPendingEvents = 1000;
// Keep event order while a follow-up read is pending. A single recovery read
// (or list invalidation) replaces a backlog the subscriber can't keep up with.
export const createLiveEventQueue = <Event>(
  deliver: (event: Event, signal: AbortSignal) => Promise<void> | void,
  recover: (signal: AbortSignal) => Promise<void> | void,
  onError: (error: unknown) => void,
  retries: ReturnType<typeof liveRetryGroup>,
) => {
  let pending: Array<Event> = [];
  let recoveryPending = false;
  let recoveryFailed = false;
  let current: AbortController | undefined;
  const drain = async (controller: AbortController, retry = false) => {
    const { signal } = controller;
    try {
      while (!signal.aborted && (recoveryPending || pending.length)) {
        const recovering = recoveryPending;
        recoveryPending = false;
        try {
          const result = recovering ? recover(signal) : deliver(pending.shift()!, signal);
          if (result) {
            await result;
          }
        } catch (error) {
          if (!signal.aborted) {
            // The connector has already advanced its cursor, even if the refresh failed.
            recoveryFailed ||= recovering;
            if (
              recovering &&
              // Fetch failures and application bugs can both throw TypeError.
              ((!retry && error instanceof TypeError) ||
                ((error instanceof FateHTTPError || error instanceof GraphQLRequestError) &&
                  error.status !== undefined &&
                  isTransientStatus(error.status)))
            ) {
              retries.schedule(retryRecovery);
            }
            onError(error);
          }
        }
      }
    } finally {
      if (current === controller) {
        current = undefined;
      }
    }
  };
  const reset = () => {
    pending = [];
    recoveryPending = false;
    if (recoveryFailed) {
      retries.cancel(retryRecovery);
      recoveryFailed = false;
    }
    const previous = current;
    current = undefined;
    previous?.abort();
  };
  const retryRecovery = () => scheduleRecovery(true);
  const scheduleRecovery = (retry = false) => {
    if (recoveryPending) {
      return;
    }
    // A stalled read must not block recovery. Both list topics can report
    // the same gap in one turn, before the replacement read starts.
    reset();
    recoveryPending = true;
    const controller = new AbortController();
    current = controller;
    queueMicrotask(() => void drain(controller, retry));
  };
  const push = (event: Event) => {
    if (pending.length === liveMaxPendingEvents) {
      pending.length = 0;
      scheduleRecovery();
      return;
    }
    pending.push(event);
    if (!current) {
      current = new AbortController();
      void drain(current);
    }
  };
  return {
    // A client with generation checks must see events across subscriptions in wire order.
    // Direct readers need the snapshot before subsequent events.
    defer(event: Event, deleted: boolean, handlers: LiveHandlers) {
      if (deleted) {
        reset();
      } else if (current && !handlers[ReconcilesLiveUpdates]) {
        push(event);
        return true;
      }
      return false;
    },
    push,
    recover(missed = true) {
      if (missed || recoveryFailed) {
        scheduleRecovery();
      }
    },
    reset,
  };
};

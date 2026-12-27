import { Data, Effect, Queue, Stream } from 'effect';
import { Atom } from 'effect/reactivity';

/** The client threw or rejected the call, for example when the network failed. */
export class CallFailed extends Data.TaggedError('CallFailed')<{ cause: unknown }> {}
/** A mutation returned an error for the caller to handle, such as invalid input. */
export class Rejected extends Data.TaggedError('Rejected')<{ error: Error }> {}

/** Start a read when the Effect runs. Pass the signal through to client.request. */
export const read = <A>(run: (signal: AbortSignal) => PromiseLike<A>) =>
  Effect.tryPromise({ catch: (cause) => new CallFailed({ cause }), try: (signal) => run(signal) });

type Outcome<A> = { error: undefined; result: A } | { error: Error; result: undefined };

/** Unwrap a fate mutation. Interrupting the wait cannot retract a submitted write. */
export function mutate<A>(run: () => Promise<Outcome<A>>) {
  return Effect.gen(function* () {
    const outcome = yield* read(() => run());
    if (outcome.error !== undefined) {
      return yield* Effect.fail(new Rejected({ error: outcome.error }));
    }
    return outcome.result;
  });
}

type Observer<T> = Readonly<{
  getSnapshot: () => T;
  subscribe: (changed: () => void) => () => void;
}>;

/** Read a fate observer or create one from the Atom's current dependencies. */
export function toAtom<T>(
  create: ((get: Atom.AtomContext) => Observer<T>) & { getSnapshot?: never },
): Atom.Atom<T>;
export function toAtom<T>(observer: Observer<T>): Atom.Atom<T>;
export function toAtom<T>(
  source: Observer<T> | ((get: Atom.AtomContext) => Observer<T>),
): Atom.Atom<T> {
  return Atom.readable((get) => {
    const observer = 'getSnapshot' in source ? source : source(get);
    get.addFinalizer(observer.subscribe(() => get.setSelf(observer.getSnapshot())));
    return observer.getSnapshot();
  });
}

/** Follow the current snapshot. A slow consumer skips superseded snapshots. */
export function toStream<T>(observer: Observer<T>): Stream.Stream<T> {
  return Stream.callback<T>(
    (queue) => {
      const emit = () => Queue.offerUnsafe(queue, observer.getSnapshot());
      return Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() => observer.subscribe(emit)),
          (stop) => Effect.sync(stop),
        );
        emit();
      });
    },
    { bufferSize: 1, strategy: 'sliding' },
  ).pipe(Stream.changesWith(Object.is));
}

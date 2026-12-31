import {
  type Context,
  Data,
  Effect,
  Layer,
  Option,
  Queue,
  type Scope,
  Stream,
  type Types,
} from 'effect';
import { Atom, AtomRegistry } from 'effect/reactivity';
import { String as StringSchema, TaggedUnion, type Top, Void } from 'effect/Schema';
import { type ArgsInput, type ArgsOf, Service as CommandService } from 'effect/ui/Command';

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

const commandError = /* @__PURE__ */ TaggedUnion({
  CallFailed: {},
  Rejected: { message: StringSchema },
});

// The key identifies the service. Only a single literal requires exactly one named property.
type CommandKey<Key extends string> =
  Types.IsUnion<Key> extends true
    ? never
    : Record<never, never> extends Record<Key, never>
      ? never
      : Key;

type CommandId<Key> = { readonly 'effect-fate/Command': Key };
type MutationCommand<
  Key extends string,
  Args extends ArgsInput,
  Success extends Top,
  R,
> = CommandService<CommandId<Key>, Key, ArgsOf<Args>, Success, false, typeof commandError> & {
  readonly layer: Layer.Layer<CommandId<Key>, never, Exclude<R, Scope.Scope>>;
};

type CommandOptions<Client, Args extends ArgsInput, Result> = {
  args: Args;
  run: (client: Client, input: ArgsOf<Args>) => Promise<Outcome<Result>>;
};

/**
 * Create an Effect UI command with a unique literal key. The Layer acquires its client once.
 * Omit success to acknowledge the write without returning its data.
 */
export function command<const Key extends string, Client, R, const Args extends ArgsInput>(
  key: CommandKey<Key>,
  client: Effect.Effect<Client, never, R>,
  options: CommandOptions<Client, Args, unknown> & { success?: undefined },
): MutationCommand<Key, Args, Void, R>;
export function command<
  const Key extends string,
  Client,
  R,
  const Args extends ArgsInput,
  Success extends Top,
>(
  key: CommandKey<Key>,
  client: Effect.Effect<Client, never, R>,
  options: CommandOptions<Client, Args, NoInfer<Success['Type']>> & { success: Success },
): MutationCommand<Key, Args, Success, R>;
export function command<const Key extends string, Client, R, const Args extends ArgsInput>(
  key: Key,
  client: Effect.Effect<Client, never, R>,
  { args, run, success }: CommandOptions<Client, Args, unknown> & { success?: Top },
) {
  const service = CommandService<CommandId<Key>>()(key, {
    args,
    error: commandError,
    success: success ?? Void,
  });
  const layer = service.toLayer(
    Effect.map(client, (value) => (input) => {
      const result = mutate(() => run(value, input)).pipe(
        Effect.mapError((error): typeof commandError.Type =>
          error._tag === 'Rejected'
            ? { _tag: 'Rejected', message: error.error.message }
            : { _tag: 'CallFailed' },
        ),
      );
      return success ? result : Effect.asVoid(result);
    }),
  );
  return Object.assign(service, { layer });
}

type Observer<T> = Readonly<{
  getSnapshot: () => T;
  subscribe: (changed: () => void) => () => void;
}>;

/**
 * Read a fate observer or create one from the Atom's current dependencies.
 *
 * @example
 * const albums = toAtom(client.observeRequest(catalog));
 */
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

/**
 * Observe a client supplied by an Effect service. Provide the returned Layer
 * or include the initial value when building your own Atom registry.
 */
export function fromService<Id, Client>(service: Context.Key<Id, Client>) {
  // Atom reads run outside the mount's Effect context. Keep the service value
  // in the registry even when its last observer unmounts.
  const client = Atom.readable((get) =>
    Option.getOrThrowWith(
      get.self<Client>(),
      () =>
        new Error(
          `effect-fate: Missing '${service.key}' in the Atom registry. Provide the binding's layer or initialValue.`,
        ),
    ),
  ).pipe(Atom.keepAlive);
  const initialValue = Effect.map(service, (value) => Atom.initialValue(client, value));
  return {
    initialValue,
    layer: Layer.unwrap(
      Effect.map(initialValue, (value) => AtomRegistry.layerOptions({ initialValues: [value] })),
    ),
    observe: <T>(create: (client: Client) => Observer<T>) => toAtom((get) => create(get(client))),
  };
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

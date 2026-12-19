import { useCallback, useRef, useState } from 'react';

/**
 * Run actions in order without making navigation wait for the result.
 * Each hook has its own queue, result and pending state.
 *
 * @example
 * const [result, like, isPending] = useFateAction(fate.actions.post.like, null);
 * // In an event handler:
 * like({ input: { id: post.id } });
 */
export function useFateAction<State>(
  action: (previous: State) => Promise<State>,
  initial: State,
): readonly [state: State, dispatch: () => void, isPending: boolean];
export function useFateAction<State, Input>(
  action: (previous: State, input: Input) => Promise<State>,
  initial: State,
): readonly [state: State, dispatch: (input: Input) => void, isPending: boolean];
export function useFateAction<State, Input>(
  action: (previous: State, input: Input) => Promise<State>,
  initial: State,
) {
  const [state, setState] = useState<{ value: State } | { error: unknown }>({ value: initial });
  const [pending, setPending] = useState(false);
  const tail = useRef<{ value: State } | { promise: Promise<State> }>({ value: initial });

  const dispatch = useCallback(
    (input: Input) => {
      setPending(true);
      const previous = tail.current;
      const next = Promise.withResolvers<State>();
      tail.current = next;
      const run = async (value: State) => action(value, input);
      next.resolve('value' in previous ? run(previous.value) : previous.promise.then(run));

      // Only the last queued dispatch publishes a result.
      const finish = (result: typeof state) => {
        if (tail.current === next) {
          if ('value' in result) {
            tail.current = result;
          }
          setState(result);
          setPending(false);
        }
      };
      void next.promise.then(
        (value) => finish({ value }),
        (error) => finish({ error }),
      );
    },
    [action],
  );

  if ('error' in state) {
    throw state.error;
  }
  return [state.value, dispatch, pending] as const;
}

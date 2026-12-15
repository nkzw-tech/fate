import type { FateOperationKind } from './protocol.ts';
import { abortable } from './read-control.ts';
import type { Transport } from './transport.ts';
import type { MutationShape } from './types.ts';

type Outcome = Readonly<{ error?: unknown }>;
export type OperationListener = (
  operation: Readonly<{ kind: FateOperationKind; name: string }>,
) => void | ((outcome: Outcome) => void);

export function observeTransport<M extends Record<string, MutationShape>>(
  getTransport: () => Transport<M>,
  disposal?: AbortSignal,
) {
  const listeners = new Set<OperationListener>();
  function observe<T>(
    kind: FateOperationKind,
    name: string,
    execute: () => Promise<T>,
    signal?: AbortSignal,
  ) {
    const { promise, resolve } = Promise.withResolvers<Outcome>();
    // Dispatch can happen during render. Keep telemetry off the client's call stack.
    for (const listener of listeners) {
      void Promise.resolve()
        .then(() => {
          const finish = listener({ kind, name });
          return typeof finish === 'function'
            ? promise.then((outcome) => finish({ ...outcome }))
            : finish;
        })
        .catch((error) => {
          // eslint-disable-next-line no-console -- Report listener failures independently of the operation.
          console.error('fate: Operation listener failed.', error);
        });
    }
    try {
      // A lazy transport must execute only once when both the observer and client await it.
      const request = Promise.resolve(execute());
      const operation = abortable(request, signal);
      void abortable(operation, disposal).then(
        () => resolve({}),
        (error) => resolve({ error }),
      );
      return request;
    } catch (error) {
      resolve({ error });
      throw error;
    }
  }
  const transport: Transport<M> = {
    fetchById: (...args) =>
      observe('byId', args[0], () => getTransport().fetchById(...args), args[4]?.signal),
    fetchList: (...args) =>
      observe('list', args[0], () => getTransport().fetchList!(...args), args[3]?.signal),
    fetchQuery: (...args) =>
      observe('query', args[0], () => getTransport().fetchQuery!(...args), args[3]?.signal),
    mutate: (...args) => observe('mutation', args[0], () => getTransport().mutate!(...args)),
    mutateDurably: (...args) =>
      observe('mutation', args[0], () => getTransport().mutateDurably!(...args)),
    subscribeById: (...args) => getTransport().subscribeById!(...args),
    subscribeConnection: (...args) => getTransport().subscribeConnection!(...args),
  };
  return { listeners, transport };
}

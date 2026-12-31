import type { FateOperationKind } from './protocol.ts';
import { abortable } from './read-control.ts';
import type { Transport } from './transport.ts';
import type { MutationShape } from './types.ts';

type Outcome = Readonly<{ error?: unknown }>;
/** Observes the start of an operation and can return a callback to receive its outcome. */
export type OperationListener = (
  operation: Readonly<{ kind: FateOperationKind; name: string; select: ReadonlyArray<string> }>,
) => void | ((outcome: Outcome) => void);

export function observeTransport<M extends Record<string, MutationShape>>(
  getTransport: () => Transport<M>,
  disposal?: AbortSignal,
) {
  const listeners = new Set<OperationListener>();
  function observe<T>(
    kind: FateOperationKind,
    name: string,
    paths: Iterable<string>,
    execute: (select: ReadonlyArray<string>) => Promise<T>,
    signal?: AbortSignal,
  ) {
    // Snapshot once for all listeners. A read's selection may be a single-use iterable.
    const select = Object.freeze([...paths]);
    const { promise, resolve } = Promise.withResolvers<Outcome>();
    // Dispatch can happen during render. Keep telemetry off the client's call stack.
    for (const listener of listeners) {
      void Promise.resolve()
        .then(() => {
          const finish = listener({ kind, name, select });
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
      const request = Promise.resolve(execute(select));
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
    fetchById: (type, ids, paths, ...rest) =>
      observe(
        'byId',
        type,
        paths,
        (select) => getTransport().fetchById(type, ids, select, ...rest),
        rest[1]?.signal,
      ),
    fetchList: (name, paths, ...rest) =>
      observe(
        'list',
        name,
        paths,
        (select) => getTransport().fetchList!(name, select, ...rest),
        rest[1]?.signal,
      ),
    fetchQuery: (name, paths, ...rest) =>
      observe(
        'query',
        name,
        paths,
        (select) => getTransport().fetchQuery!(name, select, ...rest),
        rest[1]?.signal,
      ),
    mutate: (...args) =>
      observe('mutation', args[0], args[2], () => getTransport().mutate!(...args)),
    mutateDurably: (...args) =>
      observe('mutation', args[0], args[2], () => getTransport().mutateDurably!(...args)),
    subscribeById: (...args) => getTransport().subscribeById!(...args),
    subscribeConnection: (...args) => getTransport().subscribeConnection!(...args),
  };
  return { listeners, transport };
}

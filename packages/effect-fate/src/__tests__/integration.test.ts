import { createClient, clientRoot, view, FateRequestError } from '@nkzw/fate';
import { Effect, Fiber, Stream } from 'effect';
import { Atom, AtomRegistry } from 'effect/reactivity';
import { expect, test, vi, expectTypeOf } from 'vite-plus/test';
import { mutate, read, toAtom, toStream } from '../index.ts';

type Post = { __typename: 'Post'; id: string; title: string };
const Title = view<Post>()({ title: true });
const request = { post: { id: '1', view: Title } };
const roots = { post: clientRoot<Post, 'Post'>('Post') };
const types = [{ type: 'Post' }];

test('interrupting one read leaves shared transport work alive', async () => {
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<Array<Post>>();
  const fetchById = vi.fn(() => {
    started.resolve();
    return pending.promise;
  });
  const client = createClient({ roots, transport: { fetchById }, types });
  const load = read((signal) => client.request(request, { signal }));
  expect(fetchById).not.toHaveBeenCalled();
  const first = Effect.runFork(load);
  const second = Effect.runFork(load);
  await started.promise;
  await Effect.runPromise(Fiber.interrupt(first));
  pending.resolve([{ __typename: 'Post', id: '1', title: 'Hello' }]);
  const { post } = await Effect.runPromise(Fiber.join(second));
  expect(client.peekView(Title, post!)?.data.title).toBe('Hello');
  expect(fetchById).toHaveBeenCalledTimes(1);
});
test('mutations keep returned errors separate from thrown failures', async () => {
  const invalid = new FateRequestError('VALIDATION_ERROR', 'Missing title');
  const rejected = await Effect.runPromise(
    Effect.flip(mutate(async () => ({ error: invalid, result: undefined }))),
  );
  expect(rejected).toMatchObject({ _tag: 'Rejected', error: invalid });
  const thrown = await Effect.runPromise(
    Effect.flip(
      mutate(async () => {
        throw invalid;
      }),
    ),
  );
  expect(thrown).toMatchObject({ _tag: 'CallFailed', cause: invalid });
  const success = await Effect.runPromise(mutate(async () => ({ error: undefined, result: 0 })));
  expectTypeOf(success).toEqualTypeOf<number>();
  expect(success).toBe(0);
});
test('a request Atom loads once, then a selected field updates the Atom and Stream independently', async () => {
  const fetchById = vi.fn(async () => [{ id: '1', title: 'Before' }]);
  const client = createClient({ roots, transport: { fetchById }, types });
  const registry = AtomRegistry.make();
  const screen = toAtom(client.observeRequest(request));
  const stop = registry.mount(screen);
  await vi.waitFor(() => expect(registry.get(screen).isFetching).toBe(false));
  const initial = registry.get(screen);
  const observer = client.observeView(Title, initial.data!.post!);
  const unsubscribe = vi.fn();
  const tracked = {
    ...observer,
    subscribe(notify: () => void) {
      const off = observer.subscribe(notify);
      return () => {
        unsubscribe();
        off();
      };
    },
  };
  const title = toAtom(tracked);
  registry.mount(title);
  expect(registry.get(title)).toMatchObject({ data: { title: 'Before' } });
  const snapshots = await Effect.runPromise(
    toStream(tracked).pipe(
      Stream.tap(() =>
        Effect.sync(() => client.write('Post', { id: '1', title: 'After' }, new Set(['title']))),
      ),
      Stream.take(2),
      Stream.runCollect,
      Effect.timeout('2 seconds'),
    ),
  );
  expect(snapshots).toMatchObject([{ data: { title: 'Before' } }, { data: { title: 'After' } }]);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(registry.get(title)).toBe(snapshots[1]);
  expect(registry.get(screen)).toBe(initial);
  stop();
  registry.dispose();
  expect(unsubscribe).toHaveBeenCalledTimes(2);
  expect(fetchById).toHaveBeenCalledTimes(1);
});

function observe<T>(value: T) {
  const stop = vi.fn();
  return { getSnapshot: () => value, stop, subscribe: vi.fn(() => stop) };
}

test('an Atom factory follows its dependencies independently in each registry', () => {
  const first = observe('first');
  const second = observe('second');
  const source = Atom.make(first);
  const selected = toAtom((get) => get(source));
  expectTypeOf(selected).toEqualTypeOf<Atom.Atom<string>>();
  expect(first.subscribe).not.toHaveBeenCalled();
  const a = AtomRegistry.make();
  const b = AtomRegistry.make({ initialValues: [Atom.initialValue(source, second)] });
  a.mount(selected);
  b.mount(selected);
  expect(a.get(selected)).toBe('first');
  expect(b.get(selected)).toBe('second');
  a.set(source, second);
  expect(first.stop).toHaveBeenCalledTimes(1);
  expect(a.get(selected)).toBe('second');
  expect(second.subscribe).toHaveBeenCalledTimes(2);
  a.dispose();
  expect(second.stop).toHaveBeenCalledTimes(1);
  b.dispose();
  expect(second.stop).toHaveBeenCalledTimes(2);
});

test('a callable observer is still read directly', () => {
  const observer = Object.assign(
    vi.fn(() => observe('other')),
    observe(1),
  );
  const registry = AtomRegistry.make();
  const selected = toAtom(observer);
  expectTypeOf<Parameters<typeof toAtom<number>>[0]['getSnapshot']>().returns.toBeNumber();
  expectTypeOf(selected).toEqualTypeOf<Atom.Atom<number>>();
  expect(registry.get(selected)).toBe(1);
  expect(observer).not.toHaveBeenCalled();
  registry.dispose();
});

test('interrupting a read aborts its signal even with a default parameter', async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const fiber = Effect.runFork(
    read((signal = new AbortController().signal) => {
      started.resolve(signal);
      return new Promise<never>(() => {});
    }),
  );
  const signal = await started.promise;
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(signal.aborted).toBe(true);
});

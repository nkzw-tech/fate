/**
 * @vitest-environment happy-dom
 */
import { act, startTransition, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import {
  createClient,
  GraphQLRequestError,
  mutation,
  useFateAction,
  useView,
  view,
} from '../index.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

test('navigation commits while an action is pending and a late rejection stays handled', async () => {
  const request = Promise.withResolvers<string>();
  const container = document.createElement('div');
  const root = createRoot(container);
  let send!: () => void;
  let navigate!: (page: string) => void;
  function Form() {
    const [result, dispatch, pending] = useFateAction(() => request.promise, 'Idle');
    expectTypeOf(dispatch).toEqualTypeOf<() => void>();
    send = dispatch;
    return pending ? 'Saving' : result;
  }
  function App() {
    const [page, setPage] = useState('Post');
    navigate = setPage;
    return page === 'Home' ? (
      'Home'
    ) : (
      <>
        {page} <Form />
      </>
    );
  }
  try {
    await act(async () => root.render(<App />));
    await act(async () =>
      startTransition(() => {
        send();
        navigate('Comments');
      }),
    );
    expect(container.textContent).toBe('Comments Saving');
    await act(async () => startTransition(() => navigate('Home')));
    expect(container.textContent).toBe('Home');
    await act(async () => request.reject(new Error('Offline')));
    expect(container.textContent).toBe('Home');
  } finally {
    await act(async () => root.unmount());
  }
});

test('dispatches run in order with the previous result and the action at dispatch time', async () => {
  const first = Promise.withResolvers<number>();
  const container = document.createElement('div');
  const root = createRoot(container);
  let send!: (n: number) => void;
  const run = vi.fn(async (value: number) => (value === 1 ? first.promise : value));
  function Counter({ step }: { step: number }) {
    const [value, dispatch, pending] = useFateAction(
      (previous: number, n: number) => run(previous + n * step),
      0,
    );
    send = dispatch;
    return pending ? 'Pending' : value;
  }
  try {
    await act(async () => root.render(<Counter step={1} />));
    await act(async () => {
      send(1);
      send(2);
    });
    await act(async () => root.render(<Counter step={10} />));
    await act(async () => send(3));
    expect(run.mock.calls).toEqual([[1]]);
    expect(container.textContent).toBe('Pending');
    await act(async () => first.resolve(5));
    expect(run.mock.calls).toEqual([[1], [7], [37]]);
    expect(container.textContent).toBe('37');
    await act(async () => send(1));
    expect(container.textContent).toBe('47');
  } finally {
    await act(async () => root.unmount());
  }
});

test('two hooks share optimistic data while keeping pending, errors and reset local', async () => {
  type Post = { __typename: 'Post'; id: string; likes: number; title: string };
  const PostView = view<Post>()({ id: true, likes: true });
  const first = Promise.withResolvers<Post>();
  const second = Promise.withResolvers<Post>();
  const mutate = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const mutations = { like: mutation<Post, { id: string }, Post>('Post') };
  const roots = {};
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    roots,
    transport: { fetchById: async () => [], mutate },
    types: [{ type: 'Post' }],
  });
  const post: Post = { __typename: 'Post', id: '1', likes: 1, title: 'Post' };
  client.write('Post', post, new Set(['id', 'likes', 'title']));
  const ref = client.ref('Post', '1', PostView);
  const like = client.actions.like.with(PostView);
  const container = document.createElement('div');
  const root = createRoot(container);
  const buttons: Array<() => void> = [];
  function Button({ index }: { index: number }) {
    const { likes } = useView(PostView, ref, { client });
    const [state, dispatch, pending] = useFateAction(like, null);
    if (state && !state.error) {
      expectTypeOf(state.result).toEqualTypeOf<Pick<Post, '__typename' | 'id' | 'likes'>>();
    }
    buttons[index] = () =>
      dispatch(
        state?.error
          ? 'reset'
          : {
              input: { id: '1' },
              optimistic: (current) =>
                current.likes === undefined ? undefined : { likes: current.likes + 1 },
            },
      );
    return (
      <span>
        {likes}:{pending ? 'pending' : state?.error ? 'error' : state ? 'saved' : 'idle'}
      </span>
    );
  }
  try {
    await act(async () =>
      root.render(
        <>
          <Button index={0} />
          <Button index={1} />
        </>,
      ),
    );
    await act(async () => {
      buttons[0]();
      buttons[1]();
    });
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe('3:pending3:pending');
    await act(async () => second.resolve({ ...post, likes: 2 }));
    expect(container.textContent).toBe('3:pending3:saved');
    await act(async () => first.reject(new GraphQLRequestError([{ message: 'invalid' }])));
    expect(container.textContent).toBe('2:error2:saved');
    await act(async () => buttons[0]());
    expect(container.textContent).toBe('2:idle2:saved');
    expect(mutate).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

test('a thrown error stops the queue and reaches React', async () => {
  const root = createRoot(document.createElement('div'));
  let send!: () => void;
  const action = vi.fn(async () => {
    throw new Error('Failed');
  });
  function Form() {
    const [, dispatch] = useFateAction(action, null);
    send = dispatch;
    return null;
  }
  try {
    await act(async () => root.render(<Form />));
    await expect(async () =>
      act(async () => {
        send();
        send();
      }),
    ).rejects.toThrow('Failed');
    expect(action).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

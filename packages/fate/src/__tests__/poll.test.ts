import { expect, test, vi } from 'vite-plus/test';
import { clientValueRoot, createClient } from '../index.ts';

test('one deadline per selection survives reader handoff, resets on completion and stops on release', async () => {
  vi.useFakeTimers();
  try {
    const fetchQuery = vi.fn(async () => 1);
    const client = createClient({
      roots: { value: clientValueRoot<number>() },
      transport: { fetchById: vi.fn(), fetchQuery },
      types: [],
    });
    const request = { value: { value: true } } as const;
    let delay = 100;
    const a = client.observeRequest(request, { pollInterval: 100 });
    const b = client.observeRequest(request, { pollInterval: () => delay });
    const stopA = a.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(50);
    const stopB = b.subscribe(() => {});
    stopA();
    await vi.advanceTimersByTimeAsync(50);
    expect(fetchQuery).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(50);
    delay = 200;
    await b.getSnapshot().refetch();
    await vi.advanceTimersByTimeAsync(199);
    expect(fetchQuery).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchQuery).toHaveBeenCalledTimes(4);
    stopB();
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchQuery).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test('uses the fastest visible policy and does not overlap a slow read or poll a hidden page', async () => {
  vi.useFakeTimers();
  const page = { hidden: false };
  vi.stubGlobal('document', page);
  try {
    const fetchQuery = vi.fn(async () => 1);
    const client = createClient({
      roots: { value: clientValueRoot<number>() },
      transport: { fetchById: vi.fn(), fetchQuery },
      types: [],
    });
    const request = { value: { value: true } } as const;
    const a = client.observeRequest(request, { pollInterval: 100 });
    const b = client.observeRequest(request, { pollInterval: () => 50 });
    const stopA = a.subscribe(() => {});
    const stopB = b.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    page.hidden = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(fetchQuery).toHaveBeenCalledTimes(1);
    page.hidden = false;
    const slow = Promise.withResolvers<number>();
    fetchQuery.mockReturnValueOnce(slow.promise);
    await vi.advanceTimersByTimeAsync(200);
    expect(fetchQuery).toHaveBeenCalledTimes(2);
    stopB();
    slow.resolve(2);
    await vi.advanceTimersByTimeAsync(99);
    expect(fetchQuery).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchQuery).toHaveBeenCalledTimes(3);
    stopA();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

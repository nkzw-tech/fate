import { createClient, view, type ViewRef } from '@nkzw/fate';
import { memo, useEffect, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FateClient } from '../context.tsx';
import { useView } from '../useView.tsx';

const params = new URLSearchParams(location.search);
const recordCount = Number(params.get('records') ?? 1000);
const sampleCount = Number(params.get('samples') ?? 15);
const output = document.querySelector('pre')!;
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const nextTask = () =>
  globalThis.scheduler?.postTask(() => undefined, { priority: 'background' }) ??
  new Promise<void>((resolve) => setTimeout(resolve, 0));
type Item = { __typename: 'Item'; done: boolean; id: string; title: string };
type State = { __typename: 'State'; count: number; id: string; items: Array<Item> };
const graphView = view<State>()({ count: true, items: { done: true, id: true, title: true } });
const paths = new Set(['id', 'count', 'items', 'items.id', 'items.title', 'items.done']);
const make = () =>
  createClient({
    types: [
      { type: 'Item' },
      { fields: { items: { array: true, listOf: 'Item' } }, type: 'State' },
    ],
  });
const rows = Array.from({ length: recordCount }, (_, i) => ({
  done: false,
  id: String(i),
  title: `Task ${i}`,
}));
const summarize = (values: Array<number>) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    values,
  };
};

async function benchmark() {
  const client = make();
  client.write('State', { count: 0, id: 'main', items: rows }, paths);
  const ref = client.ref<State>('State', 'main', graphView);
  const ready = Promise.withResolvers<void>();
  let reads = 0;
  client.readViewForRender = new Proxy(client.readViewForRender, {
    apply(target, receiver, args) {
      reads++;
      // oxlint-disable-next-line quality/no-reflect-apply -- Forward the original receiver and argument list in the benchmark proxy.
      return Reflect.apply(target, receiver, args);
    },
  });
  function Content() {
    const data = useView(graphView, ref);
    useEffect(() => ready.resolve(), []);
    return <span>{data.items.filter(({ done }) => done).length}</span>;
  }
  const container = document.getElementById('mount')!;
  const root = createRoot(container);
  root.render(
    <FateClient client={client}>
      <Content />
    </FateClient>,
  );
  await ready.promise;
  const elapsed: Array<number> = [];
  const snapshotReads: Array<number> = [];
  let warmupIterations = 0;
  let warmupMs = 0;
  try {
    for (let i = 0; elapsed.length < sampleCount; i++) {
      await frame();
      const done = i % 2 === 0;
      const data = { id: 'main', items: rows.map((row) => ({ ...row, done })) };
      reads = 0;
      const start = performance.now();
      client.write('State', data, paths);
      const duration = performance.now() - start;
      const count = reads;
      await frame();
      await frame();
      if (Number(container.textContent) !== (done ? recordCount : 0)) {
        throw new Error('Incorrect rendered result');
      }
      if (warmupIterations < 10 || warmupMs < 100) {
        warmupIterations++;
        warmupMs += duration;
      } else {
        elapsed.push(duration);
        snapshotReads.push(count);
      }
    }
    return {
      bulkWrite: { elapsedMs: summarize(elapsed), snapshotReads, warmupIterations },
      recordCount,
      sampleCount,
    };
  } finally {
    root.unmount();
  }
}
async function benchmarkParent() {
  const client = make();
  client.write('State', { count: 0, id: 'main', items: rows }, paths);
  const ItemView = view<Item>()({ title: true });
  const ParentView = view<State>()({ count: true, items: ItemView });
  const ref = client.ref<State>('State', 'main', ParentView);
  let rowRenders = 0;
  let committed: (() => void) | undefined;
  const ready = Promise.withResolvers<void>();
  const Row = memo(function Row({ item }: { item: ViewRef<'Item'> }) {
    rowRenders++;
    return <span>{useView(ItemView, item).title}</span>;
  });
  function Content() {
    const data = useView(ParentView, ref);
    useEffect(() => ready.resolve(), []);
    useLayoutEffect(() => committed?.(), [data.count]);
    return (
      <>
        <b>{data.count}</b>
        {data.items.map((item) => (
          <Row item={item} key={item.id} />
        ))}
      </>
    );
  }
  const container = document.getElementById('mount')!;
  const root = createRoot(container);
  root.render(
    <FateClient client={client}>
      <Content />
    </FateClient>,
  );
  await ready.promise;
  const elapsed: Array<number> = [];
  const renders: Array<number> = [];
  let warmupIterations = 0;
  let warmupMs = 0;
  try {
    for (let i = 1; elapsed.length < sampleCount; i++) {
      await frame();
      const commit = Promise.withResolvers<void>();
      committed = () => commit.resolve();
      rowRenders = 0;
      const start = performance.now();
      client.write('State', { count: i, id: 'main' }, new Set(['count']));
      await commit.promise;
      const duration = performance.now() - start;
      if (
        container.querySelector('b')?.textContent !== String(i) ||
        container.querySelectorAll('span').length !== recordCount
      ) {
        throw new Error('Incorrect parent or row output');
      }
      if (warmupIterations < 10 || warmupMs < 100) {
        warmupIterations++;
        warmupMs += duration;
      } else {
        elapsed.push(duration);
        renders.push(rowRenders);
      }
    }
    return { elapsedToCommitMs: summarize(elapsed), rowRenders: renders, warmupIterations };
  } finally {
    root.unmount();
  }
}

async function benchmarkWideTitles(mode: 'mixed' | 'unselected') {
  const client = make();
  client.write('State', { count: 0, id: 'main', items: rows }, paths);
  const titles = view<State>()({ items: { title: true } });
  const ref = client.ref<State>('State', 'main', titles);
  const container = document.getElementById('mount')!;
  const root = createRoot(container);
  const ready = Promise.withResolvers<(value: number) => void>();
  let onCommit: ((toolbar: number, title: string) => void) | undefined;
  const visible = rows.slice(0, 50);
  const Page = memo(function Page({ items }: { items: ReadonlyArray<Pick<Item, 'title'>> }) {
    return (
      <ol>
        {visible.map((row, index) => (
          <li key={row.id}>{items[index].title}</li>
        ))}
      </ol>
    );
  });
  function Titles({ toolbar }: { toolbar: number }) {
    const data = useView(titles, ref);
    useLayoutEffect(() => onCommit?.(toolbar, data.items[0].title));
    return (
      <>
        <b>{toolbar}</b>
        <small>{data.items.length}</small>
        <Page items={data.items} />
      </>
    );
  }
  function Parent() {
    const [toolbar, setToolbar] = useState(0);
    useEffect(() => ready.resolve(setToolbar), []);
    return <Titles toolbar={toolbar} />;
  }
  root.render(
    <FateClient client={client}>
      <Parent />
    </FateClient>,
  );
  const updateToolbar = await ready.promise;
  const elapsed: Array<number> = [];
  const warmup = 30;
  const titlePaths = new Set(['id', 'title']);
  const donePaths = new Set(['id', 'done']);
  let title = rows[0].title;
  let done = false;
  let selectedWrites = 0;
  try {
    for (let i = 1; elapsed.length < sampleCount; i++) {
      await nextTask();
      const commit = Promise.withResolvers<number>();
      onCommit = (toolbar, renderedTitle) => {
        if (toolbar === i && renderedTitle === title) {
          commit.resolve(performance.now());
        }
      };
      const selected = mode === 'mixed' && (i - 1) % 10 === 0;
      if (selected) {
        title = `Edit ${i}`;
      } else {
        done = !done;
      }
      const start = performance.now();
      if (selected) {
        client.write('Item', { id: '0', title }, titlePaths);
      } else {
        client.write('Item', { done, id: '0' }, donePaths);
      }
      updateToolbar(i);
      const duration = (await commit.promise) - start;
      const items = container.querySelectorAll('li');
      if (
        container.querySelector('b')?.textContent !== String(i) ||
        container.querySelector('small')?.textContent !== String(recordCount) ||
        items.length !== visible.length ||
        visible.some((row, index) => items[index].textContent !== (index === 0 ? title : row.title))
      ) {
        throw new Error('Incorrect toolbar or titles');
      }
      if (i > warmup) {
        elapsed.push(duration);
        if (selected) {
          selectedWrites++;
        }
      }
    }
    return {
      elapsedToCommitMs: {
        ...summarize(elapsed),
        mean: elapsed.reduce((a, b) => a + b, 0) / elapsed.length,
      },
      selectedWrites,
    };
  } finally {
    root.unmount();
  }
}

try {
  output.textContent =
    params.get('scenario') === 'wide-titles'
      ? JSON.stringify({
          recordCount,
          sampleCount,
          wideTitles: {
            mixed: await benchmarkWideTitles('mixed'),
            unselected: await benchmarkWideTitles('unselected'),
          },
        })
      : JSON.stringify({
          ...(await benchmark()),
          parentUpdate: await benchmarkParent(),
        });
  output.dataset.status = 'done';
} catch (error) {
  output.textContent = error instanceof Error ? (error.stack ?? error.message) : String(error);
  output.dataset.status = 'error';
}

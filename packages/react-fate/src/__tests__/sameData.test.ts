import { ConnectionTag } from '@nkzw/fate';
import { expect, test } from 'vite-plus/test';
import { sameData } from '../useViewSnapshots.ts';

const tagged = <T extends object>(value: T, tag: symbol, metadata: unknown): T =>
  Object.defineProperty(value, tag, { value: metadata });

const list = (filter: string) => tagged([], ConnectionTag, { args: { filter }, key: filter });

test('arrays with different connection metadata are not the same', () => {
  expect(sameData(list('a'), list('a'))).toBe(true);
  expect(sameData(list('a'), list('b'))).toBe(false);
  expect(sameData(list('a'), [])).toBe(false);
});

test('plain objects with different symbol tags are not the same', () => {
  const tag = Symbol('tag');
  const record = (names: Array<string>) => tagged({ id: '1' }, tag, new Set(names));
  expect(sameData(record(['A', 'B']), record(['B', 'A']))).toBe(true);
  expect(sameData(record(['A']), record(['B']))).toBe(false);
  expect(sameData(record(['A']), { id: '1' })).toBe(false);
});

test('opaque values are compared by identity', () => {
  expect(sameData({ at: new Date(0) }, { at: new Date(0) })).toBe(false);
  const at = new Date(0);
  expect(sameData({ at }, { at })).toBe(true);
});

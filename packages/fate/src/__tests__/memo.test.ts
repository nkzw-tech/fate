import { expect, expectTypeOf, test } from 'vite-plus/test';
import { memo } from '../index.ts';
import { memo as serverMemo } from '../server.ts';

test('memo infers dependencies across client and server exports', () => {
  expect(serverMemo).toBe(memo);
  const field = serverMemo({
    resolve: (_item: { value: number }, { value }): number => {
      expectTypeOf(value).toEqualTypeOf<number>();
      return value * 2;
    },
    select: { value: true },
  });
  expect(field.resolve({ value: 3 }, { value: 3 })).toBe(6);
  expectTypeOf(field.resolve).returns.toEqualTypeOf<number | Promise<number>>();
});

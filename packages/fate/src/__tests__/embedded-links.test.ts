import { expect, test } from 'vite-plus/test';
import { embeddedLinkScanner, type EmbeddedSchema } from '../embedded.ts';
import type { TypeConfig } from '../types.ts';

const getId = () => '1';

test('finds the link below an embedded field for paths in any order', () => {
  const schema: EmbeddedSchema = {
    entities: new Map([['User', { getId, type: 'User' }]]),
    mutationType: () => undefined,
    types: new Map<string, TypeConfig>([
      [
        'Outer',
        {
          fields: { inner: { embedded: 'Inner' }, other: { type: 'Missing' } },
          getId,
          type: 'Outer',
        },
      ],
      [
        'Inner',
        {
          fields: { user: { type: 'User' }, users: { array: true, listOf: 'User' } },
          getId,
          type: 'Inner',
        },
      ],
    ]),
  };
  const scan = embeddedLinkScanner(schema, 'Outer');
  const head = (path: string) => {
    const end = scan(path, 2);
    return end === -1 ? null : path.slice(0, end);
  };
  expect(
    [
      'a.inner.user.id',
      'a.inner.user.name',
      'a.inner.user',
      'a.inner.user.id',
      'a.inner.label.text',
      'a.inner.label.size',
      'a.inner.users.name',
      'a.other.id',
      'a.inner.users.id',
      'a.label.user.id',
    ].map(head),
  ).toEqual([
    'a.inner.user',
    'a.inner.user',
    null,
    'a.inner.user',
    null,
    null,
    'a.inner.users',
    null,
    'a.inner.users',
    null,
  ]);
});

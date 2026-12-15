import { expect, test } from 'vite-plus/test';
import type { AnyRecord } from '../../../types.ts';
import {
  dataView,
  memo,
  reference,
  resolver,
  type DataView,
  type MemoField,
  type ReferenceField,
  type ResolverField,
} from '../../dataView.ts';
import { createSourceRegistry, type SourceRegistry } from '../../executor.ts';
import type { SourceDefinition } from '../../source.ts';

// This folder's tsconfig enables `exactOptionalPropertyTypes`, which apps
// commonly use. Under it, fate 2.8.0 stopped treating a typed source or view
// as its `AnyRecord` form: `SourceRegistry` and every API that stores sources
// by `SourceDefinition<AnyRecord>` reject them. fate 2.7.0 accepted them.

type User = { id: string; name: string };
type Post = { authorId: string | null; id: string; title: string };

const userView = dataView<User>('User')({ id: true, name: true });
const postView = dataView<Post>('Post')({
  author: reference(userView, { from: 'authorId' }),
  id: true,
  title: true,
});

const users: SourceDefinition<User> = { id: 'id', view: userView };
const posts: SourceDefinition<Post> = { id: 'id', view: postView };

test('a typed source assigns to its AnyRecord form', () => {
  // @ts-expect-error fate 2.8.0 regression: `SourceDefinition<Post>` no longer assigns to `SourceDefinition<AnyRecord>`. Remove this directive once fixed.
  const source: SourceDefinition<AnyRecord> = posts;
  // @ts-expect-error fate 2.8.0 regression: `DataView<Post>` no longer assigns to `DataView<AnyRecord>`. Remove this directive once fixed.
  const view: DataView<AnyRecord> = posts.view;

  expect(source.view).toBe(view);
});

test('a typed source registers in a source registry', () => {
  const registry: SourceRegistry<unknown> = new Map();
  // @ts-expect-error fate 2.8.0 regression: `registry.set` rejects every typed source. Remove this directive once fixed.
  registry.set(posts, { byIds: async () => [] });
  // @ts-expect-error fate 2.8.0 regression: `registry.set` rejects every typed source. Remove this directive once fixed.
  registry.set(users, { byIds: async () => [] });

  const created = createSourceRegistry([
    // @ts-expect-error fate 2.8.0 regression: `createSourceRegistry` rejects every typed source. Remove this directive once fixed.
    [posts, { byIds: async () => [] }],
  ]);

  expect(registry.size).toBe(2);
  expect(created.size).toBe(1);
});

test('each field kind assigns to its AnyRecord form on its own', () => {
  const resolverField: ResolverField<Post, string, unknown> = resolver<Post, string>({
    resolve: ({ title }) => title,
  });
  const memoField: MemoField<Post, string, unknown> = memo<Post, string>({
    resolve: ({ title }) => title,
  });
  const referenceField: ReferenceField<DataView<AnyRecord>, keyof Post & string> = reference(
    userView,
    { from: 'authorId' },
  );

  const anyResolver: ResolverField<AnyRecord, string, unknown> = resolverField;
  const anyMemo: MemoField<AnyRecord, string, unknown> = memoField;
  const anyReference: ReferenceField<DataView<AnyRecord>, string> = referenceField;

  expect([anyResolver.kind, anyMemo.kind, anyReference.kind]).toEqual([
    'resolver',
    'computed',
    'reference',
  ]);
});

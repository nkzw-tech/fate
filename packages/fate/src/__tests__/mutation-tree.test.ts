import { expect, expectTypeOf, test } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { mutation, type MutationActionsFor, type MutationFunctionsFor } from '../mutation.ts';
import type { MutationDefinition } from '../types.ts';

type Note = { __typename: 'Note'; id: string; title: string };

test('mutation paths share namespaces without losing their individual contracts', () => {
  const mutations = {
    notes: mutation<Note, { id: string }, Note>('Note'),
    'notes.edit': mutation<Note, { title: string }, Note>('Note'),
    'notes.edit.title': mutation<Note, { title: string }, Note>('Note'),
    'notes.remove': mutation<Note, { id: number }, void>('Note'),
    'posts.edit': mutation<Note, { published: boolean }, Note>('Note'),
  };
  const client = createClient<[Record<never, never>, typeof mutations]>({
    mutations,
    roots: {},
    types: [{ type: 'Note' }],
  });
  const { actions, mutations: calls } = client;
  expect(calls.notes).toBeTypeOf('function');
  expect(actions.notes.edit.title).toBeTypeOf('function');
  expectTypeOf<Parameters<typeof calls.notes>[0]['input']>().toEqualTypeOf<{ id: string }>();
  expectTypeOf<Parameters<typeof calls.notes.remove>[0]['input']>().toEqualTypeOf<{ id: number }>();
  expectTypeOf<Parameters<typeof calls.notes.edit>[0]['input']>().toEqualTypeOf<{
    title: string;
  }>();
  expectTypeOf<Parameters<typeof calls.posts.edit>[0]['input']>().toEqualTypeOf<{
    published: boolean;
  }>();
  expectTypeOf(actions.notes.edit.title).toBeCallableWith(null, { input: { title: 'new' } });
  expectTypeOf(actions.posts.edit).toBeCallableWith(null, { input: { published: true } });
  expectTypeOf(actions.posts).not.toHaveProperty('remove');
  expectTypeOf<MutationFunctionsFor<Record<never, never>>>().toEqualTypeOf<object>();
});

test('template namespaces keep all sibling mutations and actions', () => {
  type Mutations = Record<`${string}.edit`, MutationDefinition<Note, { title: string }, Note>> &
    Record<`${string}.remove`, MutationDefinition<Note, { id: number }, void>>;
  type Calls = MutationFunctionsFor<Mutations>['notes'];
  type Actions = MutationActionsFor<Mutations>['notes'];
  expectTypeOf<Parameters<Calls['edit']>[0]['input']>().toEqualTypeOf<{ title: string }>();
  expectTypeOf<Parameters<Calls['remove']>[0]['input']>().toEqualTypeOf<{ id: number }>();
  expectTypeOf<Actions['edit']>().toBeCallableWith(null, { input: { title: 'new' } });
  expectTypeOf<Actions['remove']>().toBeCallableWith(null, { input: { id: 1 } });
});

test('a wildcard at one depth does not erase a nested mutation path', () => {
  type Mutations = Record<
    `notes.${string}` | `notes.edit.${string}`,
    MutationDefinition<Note, { id: string }, Note>
  >;
  type Calls = MutationFunctionsFor<Mutations>['notes']['edit'];
  type Actions = MutationActionsFor<Mutations>['notes']['edit'];
  expectTypeOf<Parameters<Calls['title']>[0]['input']>().toEqualTypeOf<{ id: string }>();
  expectTypeOf<Actions['title']>().toBeCallableWith(null, { input: { id: '1' } });
});

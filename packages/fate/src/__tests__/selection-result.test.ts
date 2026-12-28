import { expectTypeOf, test } from 'vite-plus/test';
import type { MergeSelectedResults } from '../selection-result.ts';

type User = { __typename: 'User'; name: string };
type Team = { __typename: 'Team'; title: string };

test('merges matching branches, including repeated and multi-name variants', () => {
  type Extra =
    | { __typename: 'User'; email: string }
    | { __typename: 'User'; phone: number }
    | { __typename: 'Team' | 'Post'; members: number };
  type Expected =
    | { __typename: 'User'; email: string; name: string }
    | { __typename: 'User'; name: string; phone: number }
    | { __typename: 'Team'; members: number; name: string };
  type Common = { __typename: 'User' | 'Team'; name: string };
  type Merged = MergeSelectedResults<Common, Extra>;
  expectTypeOf<Merged>().toEqualTypeOf<Expected>();
  expectTypeOf<MergeSelectedResults<Extra, Common>>().toEqualTypeOf<Expected>();
  expectTypeOf<MergeSelectedResults<User, Team>>().toBeNever();
});

test('open and untagged branches can contribute fields to each matching variant', () => {
  type Extra = { __typename: string; id: string } | { __typename: 'User'; email: string };
  type Result =
    | { __typename: 'User'; id: string; name: string }
    | { __typename: 'User'; email: string; name: string }
    | { __typename: 'Team'; id: string; title: string };
  expectTypeOf<MergeSelectedResults<User | Team, Extra>>().toEqualTypeOf<Result>();
  expectTypeOf<MergeSelectedResults<Extra, User | Team>>().toEqualTypeOf<Result>();
  expectTypeOf<MergeSelectedResults<User, { id: string } | Team>>().toEqualTypeOf<{
    __typename: 'User';
    id: string;
    name: string;
  }>();
});

test('a patterned typename also matches a concrete member of the same union', () => {
  type Extra = { __typename: `User${string}`; id: string } | { __typename: 'User'; email: string };
  type Expected =
    | { __typename: 'User'; id: string; name: string }
    | { __typename: 'User'; email: string; name: string };
  expectTypeOf<MergeSelectedResults<User | Team, Extra>>().toEqualTypeOf<Expected>();
  expectTypeOf<MergeSelectedResults<Extra, User | Team>>().toEqualTypeOf<Expected>();
});

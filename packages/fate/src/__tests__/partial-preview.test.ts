import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { clientSchema } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { dataView, memo } from '../data-view.ts';
import { errorBoundary, type FieldResult } from '../error-boundary.ts';
import { view } from '../view.ts';

type User = {
  __typename: 'User';
  avatar: string;
  bio: string;
  email: string;
  id: string;
  name: string;
};

const ada: User = {
  __typename: 'User',
  avatar: 'ada.png',
  bio: 'Analyst',
  email: 'ada@example.com',
  id: '1',
  name: 'Ada',
};

// A list row and a card are the two views a person is usually cached under.
const Row = view<User>()({ avatar: true, name: true });
const Card = view<User>()({ bio: true, name: true });
// The hover preview wants everything either of them knows, and more.
const Preview = view<User>()({ avatar: true, bio: true, name: true });
const Contact = view<User>()({ email: true, name: true });

const setup = () => {
  const fetchById = vi.fn(
    async (_type: string, ids: Array<string | number>, select: Iterable<string>) => {
      const fields = new Set(select);
      return ids.map((id) =>
        Object.fromEntries(
          Object.entries({ ...ada, id: String(id) }).filter(
            ([key]) => key === 'id' || fields.has(key),
          ),
        ),
      );
    },
  );
  const client = createClient({
    transport: { fetchById, supportsFieldErrors: true },
    types: [{ type: 'User' }],
  });
  return { client, fetchById };
};

test('a preview read returns the fields cached by a smaller view', async () => {
  const { client, fetchById } = setup();
  await client.readView(Row, client.ref('User', '1', Row));
  fetchById.mockClear();

  const preview = client.peekView(Preview, client.ref('User', '1', Preview), { partial: true });

  expectTypeOf(preview!.data.name).toEqualTypeOf<string | undefined>();
  expect(client.peekView(Preview, client.ref('User', '1', Preview))).toBeUndefined();
  expect(preview?.data.name).toBe('Ada');
  expect(preview?.data.avatar).toBe('ada.png');
  expect(preview?.data.bio).toBeUndefined();
  // A peek never fetches.
  expect(fetchById).not.toHaveBeenCalled();
});

test('a preview read does not depend on which view cached the record', async () => {
  const fromRow = setup();
  await fromRow.client.readView(Row, fromRow.client.ref('User', '1', Row));
  const fromCard = setup();
  await fromCard.client.readView(Card, fromCard.client.ref('User', '1', Card));

  const rowPreview = fromRow.client.peekView(Preview, fromRow.client.ref('User', '1', Preview), {
    partial: true,
  });
  const cardPreview = fromCard.client.peekView(Preview, fromCard.client.ref('User', '1', Preview), {
    partial: true,
  });

  expect(rowPreview?.data.name).toBe('Ada');
  expect(rowPreview?.data.avatar).toBe('ada.png');
  expect(rowPreview?.data.bio).toBeUndefined();
  expect(cardPreview?.data.name).toBe('Ada');
  expect(cardPreview?.data.bio).toBe('Analyst');
  expect(cardPreview?.data.avatar).toBeUndefined();
});

test('a preview read stays masked to its own view', async () => {
  const { client } = setup();
  // `email` is cached, but the preview view does not select it.
  await client.readView(Contact, client.ref('User', '1', Contact));

  const preview = client.peekView(Preview, client.ref('User', '1', Preview), { partial: true });

  expect(preview?.data.name).toBe('Ada');
  expect(preview?.data).not.toHaveProperty('email');
});

test('a preview shows cached fields first, then a full read loads only the rest', async () => {
  const { client, fetchById } = setup();
  await client.readView(Row, client.ref('User', '1', Row));
  fetchById.mockClear();
  const ref = client.ref('User', '1', Preview);

  const preview = client.peekView(Preview, ref, { partial: true });
  expect(preview?.data.name).toBe('Ada');

  const full = await client.readView(Preview, ref);
  expect(fetchById).toHaveBeenCalledTimes(1);
  expect([...fetchById.mock.calls[0][2]]).toEqual(['bio']);
  expect(full.data.bio).toBe('Analyst');
  // Once complete, the partial read and the full read agree.
  expect(client.peekView(Preview, ref, { partial: true })?.data).toEqual(full.data);
});

test('partial peeks distinguish missing data from null, including nested fields', () => {
  type Post = { __typename: 'Post'; author: User | null; id: string };
  const client = createClient({
    types: [{ fields: { author: { type: 'User' } }, type: 'Post' }, { type: 'User' }],
  });
  const Details = view<Post>()({ author: { bio: true, name: true } });
  const ref = client.ref('Post', '1', Details);
  const peek = () => client.peekView(Details, ref, { partial: true });
  expect(peek()).toBeUndefined();
  client.write('Post', { id: '1' }, new Set(['id']));
  expect(peek()?.data.author).toBeUndefined();
  client.write('Post', { author: null, id: '1' }, new Set(['id', 'author']));
  expect(peek()?.data.author).toBeNull();
  client.write(
    'Post',
    { author: { id: '2', name: 'Ada' }, id: '1' },
    new Set(['id', 'author.id', 'author.name']),
  );
  const author = peek()?.data.author;
  expectTypeOf(author!.bio).toEqualTypeOf<string | undefined>();
  expect(author?.name).toBe('Ada');
  expect(author?.bio).toBeUndefined();
  expect(client.peekView(Details, ref)).toBeUndefined();
});

test('partial peeks wait for missing memo inputs and preserve boundary semantics', () => {
  const resolve = vi.fn((_user: User, { bio }: { bio: string }) => bio.toUpperCase());
  const { client } = setup();
  client.registerClientSchema(
    clientSchema({
      typeExtensions: {
        User: {
          defaults: () => ({}),
          view: dataView<User>('User')({
            label: memo({ resolve, select: { bio: true } }),
          }),
        },
      },
    }),
  );
  const Details = view<User & { label: string }>()({
    bio: errorBoundary(true),
    label: true,
    name: true,
  });
  const ref = client.ref('User', '1', Details);
  client.write('User', { id: '1', name: 'Ada' }, new Set(['id', 'name']));
  const result = client.peekView(Details, ref, { partial: true });
  expectTypeOf(result!.data.bio).toEqualTypeOf<FieldResult<string> | undefined>();
  expect(result?.data).toMatchObject({
    bio: undefined,
    label: undefined,
    name: 'Ada',
  });
  expect(resolve).not.toHaveBeenCalled();
  client.write('User', { bio: 'Analyst', id: '1' }, new Set(['id', 'bio']));
  expect(client.peekView(Details, ref)?.data).toMatchObject({
    bio: { ok: true, value: 'Analyst' },
    label: 'ANALYST',
  });
});

test('a missing memo input only affects its own row and never poisons later reads', async () => {
  type Friend = User & { label: string };
  const client = createClient({
    types: [{ fields: { friends: { array: true, listOf: 'User' } }, type: 'User' }],
  });
  client.registerClientSchema(
    clientSchema({
      typeExtensions: {
        User: {
          defaults: () => ({}),
          view: dataView<User>('User')({
            label: memo({
              resolve: (_user: User, { bio }) => (bio ? bio.toUpperCase() : undefined),
              select: { bio: true },
            }),
          }),
        },
      },
    }),
  );
  const List = view<User & { friends: Array<Friend> }>()({ friends: { label: true, name: true } });
  client.write(
    'User',
    {
      friends: [
        { bio: 'author', id: '2', name: 'Ada' },
        { id: '3', name: 'Sam' },
      ],
      id: '1',
    },
    new Set(['friends.id', 'friends.name']),
  );
  client.write('User', { bio: 'author', id: '2' }, new Set(['bio']));
  const ref = client.ref('User', '1', List);
  const rollback = client.store.optimisticUpdate(() =>
    client.write('User', { bio: '', id: '3' }, new Set(['bio'])),
  );
  const before = await client.readView(List, ref);
  rollback();
  const preview = client.peekView(List, ref, { partial: true });
  expect(preview?.data.friends).toMatchObject([
    { label: 'AUTHOR', name: 'Ada' },
    { label: undefined, name: 'Sam' },
  ]);
  expect(before.data.friends[1].label).toBeUndefined();
  client.write('User', { bio: 'editor', id: '3' }, new Set(['bio']));
  expect((await client.readView(List, ref)).data.friends[1].label).toBe('EDITOR');
});

test('embedded array previews stay masked even when the selection is complete', () => {
  type City = string & { readonly brand: 'City' };
  type Address = { __typename: 'Address'; city: City; id: string; street: string };
  const client = createClient({
    types: [{ fields: { addresses: { embedded: 'Address' } }, type: 'User' }],
  });
  client.registerClientSchema(
    clientSchema({
      typeExtensions: {
        User: {
          defaults: () => ({}),
          view: dataView<User>('User')({
            city: memo({
              resolve: (_user: User, { bio }) => bio.toUpperCase(),
              select: { bio: true },
            }),
          }),
        },
      },
    }),
  );
  client.write(
    'User',
    { addresses: [{ city: 'Tokyo', street: 'secret' }], bio: 'owner', id: '1' },
    new Set(['addresses.city', 'addresses.street', 'bio']),
  );
  const Cities = view<User & { addresses: Array<Address> }>()({ addresses: { city: true } });
  const preview = client.peekView(Cities, client.ref('User', '1', Cities), { partial: true });
  expectTypeOf(preview!.data.addresses![0].city).toEqualTypeOf<City | undefined>();
  expect(preview?.data.addresses).toEqual([{ city: 'Tokyo' }]);
});

test('embedded arrays do not inherit list identity from a same-named owner field', () => {
  type Address = { __typename: 'Address'; friends: Array<string>; id: string };
  const client = createClient({
    types: [
      { fields: { addresses: { embedded: 'Address' }, friends: { listOf: 'User' } }, type: 'User' },
    ],
  });
  const Cities = view<User & { addresses: Array<Address> }>()({ addresses: { friends: true } });
  client.write(
    'User',
    { addresses: [{ friends: ['Ada'] }], id: '1' },
    new Set(['addresses.friends']),
  );
  const snapshot = client.peekView(Cities, client.ref('User', '1', Cities), { partial: true })!;
  const friends = snapshot.data.addresses![0].friends!;
  expect(friends).toEqual(['Ada']);
  // @ts-expect-error Embedded scalar arrays are not mutation targets.
  expect(() => client.resolveMutationInvalidation([friends])).toThrow(/Invalidation requires/);
  expect(snapshot.coverage[0][1]).not.toContain('friends');
});

import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import type { View, ViewRef } from '../types.ts';
import { view } from '../view.ts';

// Proposal: preview reads that return whatever selected fields are already
// cached, instead of nothing. These tests describe the wanted behaviour and are
// marked `test.fails` until it exists.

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
  const client = createClient({ transport: { fetchById }, types: [{ type: 'User' }] });
  return { client, fetchById };
};

type PreviewSnapshot = { data: Partial<Record<keyof User, unknown>> } | undefined;

// The proposed call shape is `client.peekView(view, ref, { partial: true })`.
// `peekView` takes two arguments today and ignores the third, so the cast keeps
// this file type-checking. The tests pin the behaviour, not the option name.
const peekPartial = (
  client: ReturnType<typeof setup>['client'],
  previewView: View<any, any>,
  ref: ViewRef<'User'>,
) =>
  (client.peekView as (...args: Array<unknown>) => PreviewSnapshot)(previewView, ref, {
    partial: true,
  });

test.fails('a preview read returns the fields cached by a smaller view', async () => {
  const { client, fetchById } = setup();
  await client.readView(Row, client.ref('User', '1', Row));
  fetchById.mockClear();

  const preview = peekPartial(client, Preview, client.ref('User', '1', Preview));

  // Today: `undefined`, because `bio` is not cached.
  expect(preview?.data.name).toBe('Ada');
  expect(preview?.data.avatar).toBe('ada.png');
  expect(preview?.data.bio).toBeUndefined();
  // A peek never fetches.
  expect(fetchById).not.toHaveBeenCalled();
});

test.fails('a preview read does not depend on which view cached the record', async () => {
  // Today apps run one cache-only read per candidate view and pick the one that
  // is complete. One partial read of the union should cover both cases.
  const fromRow = setup();
  await fromRow.client.readView(Row, fromRow.client.ref('User', '1', Row));
  const fromCard = setup();
  await fromCard.client.readView(Card, fromCard.client.ref('User', '1', Card));

  const rowPreview = peekPartial(fromRow.client, Preview, fromRow.client.ref('User', '1', Preview));
  const cardPreview = peekPartial(
    fromCard.client,
    Preview,
    fromCard.client.ref('User', '1', Preview),
  );

  expect(rowPreview?.data.name).toBe('Ada');
  expect(rowPreview?.data.avatar).toBe('ada.png');
  expect(rowPreview?.data.bio).toBeUndefined();
  expect(cardPreview?.data.name).toBe('Ada');
  expect(cardPreview?.data.bio).toBe('Analyst');
  expect(cardPreview?.data.avatar).toBeUndefined();
});

test.fails('a preview read stays masked to its own view', async () => {
  const { client } = setup();
  // `email` is cached, but the preview view does not select it.
  await client.readView(Contact, client.ref('User', '1', Contact));

  const preview = peekPartial(client, Preview, client.ref('User', '1', Preview));

  expect(preview?.data.name).toBe('Ada');
  expect(preview?.data).not.toHaveProperty('email');
});

test.fails('a preview shows cached fields first, then a full read loads only the rest', async () => {
  const { client, fetchById } = setup();
  await client.readView(Row, client.ref('User', '1', Row));
  fetchById.mockClear();
  const ref = client.ref('User', '1', Preview);

  const preview = peekPartial(client, Preview, ref);
  expect(preview?.data.name).toBe('Ada');

  // This half already works: the full read fetches only the missing field.
  const full = await client.readView(Preview, ref);
  expect(fetchById).toHaveBeenCalledTimes(1);
  expect([...fetchById.mock.calls[0][2]]).toEqual(['bio']);
  expect(full.data.bio).toBe('Analyst');
  // Once complete, the partial read and the full read agree.
  expect(peekPartial(client, Preview, ref)?.data).toEqual(full.data);
});

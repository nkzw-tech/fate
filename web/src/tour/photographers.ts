import { clientRoot, createClient, view } from '@nkzw/fate';
import { post } from './client.ts';

type Photographer = {
  __typename: 'Photographer';
  avatar: string;
  bio: string;
  city: string;
  followers: number;
  id: string;
  name: string;
  photo: string;
};

export type Person = Pick<Photographer, 'id' | 'name'> & Partial<Photographer>;
export type DirectoryResult = { requests: Array<Array<string>>; rows: Array<Person> };
export const people: Array<Photographer> = [
  {
    __typename: 'Photographer',
    avatar: '/tour/mina.svg',
    bio: 'I photograph the mountains around Fuji.',
    city: 'Tokyo',
    followers: 842,
    id: 'mina',
    name: post.author,
    photo: post.photo,
  },
  {
    __typename: 'Photographer',
    avatar: '/tour/leo.svg',
    bio: 'I photograph Vienna after sunset.',
    city: 'Vienna',
    followers: 376,
    id: 'leo',
    name: 'Leo Bauer',
    photo: '/tour/vienna.svg',
  },
];

const photo = { city: true, photo: true } as const;
const biography = { bio: true } as const;
const avatar = { avatar: true, name: true } as const;
const initials = { name: true } as const;
const byline = { city: true, name: true } as const;
const audience = { followers: true, name: true } as const;

const slots = [
  [
    { label: 'Cover', select: photo, view: view<Photographer>()(photo) },
    { label: 'Bio', select: biography, view: view<Photographer>()(biography) },
  ],
  [
    { label: 'Avatar', select: avatar, view: view<Photographer>()(avatar) },
    { label: 'Initials', select: initials, view: view<Photographer>()(initials) },
  ],
  [
    { label: 'Byline', select: byline, view: view<Photographer>()(byline) },
    { label: 'Audience', select: audience, view: view<Photographer>()(audience) },
  ],
] as const;

export type Layout = { audience: boolean; bio: boolean; initials: boolean };
export const defaults: Layout = { audience: false, bio: false, initials: false };
export function components(layout: Layout) {
  function choose<T extends (typeof slots)[number][number]>(
    slot: keyof Layout,
    pair: ReadonlyArray<T>,
  ) {
    const current = pair[layout[slot] ? 1 : 0];
    return {
      fields: Object.keys(current.select),
      ...current,
      replacement: pair[layout[slot] ? 0 : 1].label,
      slot,
    };
  }
  return [
    choose('bio', slots[0]),
    choose('initials', slots[1]),
    choose('audience', slots[2]),
  ] as const;
}

const roots = { photographer: clientRoot('Photographer') };

export function createDirectory() {
  // Record actual transport calls, including the field selection for each load.
  let requests: Array<Array<string>> = [];
  const client = createClient<[typeof roots, Record<never, never>]>({
    roots,
    transport: {
      async fetchById(_type, ids, select) {
        const fields = [...select];
        requests.push(fields);
        return ids.map((id) => {
          const person = people.find((user) => user.id === id)!;
          return Object.fromEntries(
            Object.entries(person).filter(([key]) => key === 'id' || fields.includes(key)),
          );
        });
      },
    },
    types: [{ type: 'Photographer' }],
  });
  return async (id: string | null, layout: Layout): Promise<DirectoryResult> => {
    const [cover, picture, label] = components(layout);
    const screen = { ...cover.view, ...picture.view, ...label.view };
    requests = [];
    const refs = id
      ? [(await client.request({ photographer: { id, view: screen } })).photographer]
      : (
          await client.request({
            photographer: { ids: people.map((person) => person.id), view: screen },
          })
        ).photographer;
    const rows: Array<Person> = refs.map((ref) => ({
      id: String(ref.id),
      ...client.peekView(cover.view, ref)!.data,
      ...client.peekView(picture.view, ref)!.data,
      ...client.peekView(label.view, ref)!.data,
    }));
    return { requests, rows };
  };
}

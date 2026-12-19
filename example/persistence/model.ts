import { mutation, view } from '@nkzw/fate';

export type Note = { __typename: 'Note'; id: string; likes: number; title: string };

export const NoteView = view<Note>()({ id: true, likes: true, title: true });

export const mutations = {
  like: mutation<Note, { id: string }, Note>('Note', {
    optimistic: ({ likes }) => (likes === undefined ? undefined : { likes: likes + 1 }),
  }),
  remove: mutation<Note, { id: string }, null>('Note'),
  save: mutation<Note, { id: string; title: string }, Note>('Note'),
};

export type NotesAPI = {
  mutations: {
    like: { input: { id: string }; output: Note };
    remove: { input: { id: string }; output: null };
    save: { input: { id: string; title: string }; output: Note };
  };
};

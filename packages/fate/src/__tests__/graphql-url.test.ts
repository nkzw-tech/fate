import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { createGraphQLTransport } from '../graphqlTransport.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';

type Note = { __typename: 'Note'; id: string; title: string };

const NoteView = view<Note>()({ id: true, title: true });

/** A client for a server that only answers at the given URL. */
const createNoteClient = (url: string) => {
  const requested: Array<string> = [];
  const types = [{ type: 'Note' }];
  const client = createClient({
    onLiveError: () => {},
    roots: { note: clientRoot<Note, 'Note'>('Note') },
    transport: createGraphQLTransport({
      fetch: async (input) => {
        requested.push(String(input));
        return String(input) === url
          ? Response.json({ data: { f1: { __typename: 'Note', id: '1', title: 'Hello' } } })
          : new Response(null, { status: 404 });
      },
      roots: { note: { type: 'Note' } },
      types,
      url,
    }),
    types,
  });
  return { client, requested };
};

test('requests go to a GraphQL URL without a trailing slash', async () => {
  const { client, requested } = createNoteClient('https://api.example.com/graphql');

  const { note } = await client.request({ note: { view: NoteView } });
  expect((await client.readView(NoteView, note)).data.title).toBe('Hello');
  expect(requested).toEqual(['https://api.example.com/graphql']);
});

test.fails('requests keep the trailing slash of the GraphQL URL', async () => {
  const { client, requested } = createNoteClient('https://api.example.com/graphql/');

  const { note } = await client.request({ note: { view: NoteView } });
  expect((await client.readView(NoteView, note)).data.title).toBe('Hello');
  expect(requested).toEqual(['https://api.example.com/graphql/']);
});

test('the default live URL is built without the trailing slash', async () => {
  const { client, requested } = createNoteClient('https://api.example.com/graphql/');

  onTestFinished(client.subscribeLiveView(NoteView, client.ref('Note', '1', NoteView)));
  await vi.waitFor(() => expect(requested).toEqual(['https://api.example.com/graphql/stream']));
});

import { expect, test } from 'vite-plus/test';
import { z } from 'zod';
import { clientSchema } from '../client-schema.ts';
import { createClient } from '../client.ts';
import { dataView, list } from '../data-view.ts';
import { createPersistence } from '../persistence.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Tag = { id: string; name: string };
type Note = { id: string; tags: Array<Tag>; text: string };

const tagView = dataView<Tag>('Tag')({ id: true, name: true });

/** One browser where the app is opened before and after a release that adds `Note.tags`. */
const createBrowser = () => {
  const storage = memoryStorage();
  const sessions: Array<{ dispose(): void }> = [];
  const createTab = () => {
    const tab = createClient({ persistence: createPersistence({ key: 'account:1', storage }) });
    sessions.push(tab.persistence!);
    return tab;
  };
  return {
    openCurrent: () =>
      createTab().registerClientSchema(
        clientSchema({
          roots: { note: { id: 'main', type: 'Note' } },
          types: {
            Note: {
              defaults: (id) => ({ id, text: '' }),
              view: dataView<Omit<Note, 'tags'>>('Note')({ id: true, text: true }),
            },
          },
        }),
        ({ mutation }) => ({
          edit: mutation('Note', {
            input: z.object({ text: z.string() }),
            resolve: ({ input, store }) => store.update('Note', 'main', input),
          }),
        }),
      ),
    openNext: () =>
      createTab().registerClientSchema(
        clientSchema({
          roots: { note: { id: 'main', type: 'Note' } },
          types: {
            Note: {
              defaults: (id) => ({ id, tags: [], text: '' }),
              view: dataView<Note>('Note')({ id: true, tags: list(tagView), text: true }),
            },
            Tag: { defaults: (id) => ({ id, name: '' }), view: tagView },
          },
        }),
        ({ mutation }) => ({
          addTag: mutation('Note', {
            input: z.object({ link: z.boolean() }),
            resolve: ({ input, store }) => {
              store.create('Tag', { id: 'urgent', name: 'Urgent' });
              if (input.link) {
                store.append('Note', 'main', 'tags', 'urgent');
              }
            },
          }),
          read: mutation('Note', { resolve: ({ store }) => store.get('Note', 'main') }),
        }),
      ),
    [Symbol.dispose]: () => {
      for (const session of sessions) {
        session.dispose();
      }
    },
  };
};

test('an older tab can edit a note after a newer one adds an unlinked tag', async () => {
  using browser = createBrowser();
  const older = browser.openCurrent();
  await older.mutations.edit({ input: { text: 'Hello' } });
  await browser.openNext().mutations.addTag({ input: { link: false } });

  await older.mutations.edit({ input: { text: 'Hello again' } });
  const { result } = await browser.openNext().mutations.read();
  expect(result).toMatchObject({ tags: [], text: 'Hello again' });
});

test.fails('an older tab can edit a note after a newer one tags it', async () => {
  using browser = createBrowser();
  const older = browser.openCurrent();
  await older.mutations.edit({ input: { text: 'Hello' } });
  await browser.openNext().mutations.addTag({ input: { link: true } });

  await older.mutations.edit({ input: { text: 'Hello again' } });
  const { result } = await browser.openNext().mutations.read();
  expect(result).toMatchObject({ tags: [{ name: 'Urgent' }], text: 'Hello again' });
});

test.fails('a tagged note can be edited after the release is rolled back', async () => {
  using browser = createBrowser();
  const newer = browser.openNext();
  await newer.mutations.addTag({ input: { link: true } });
  newer.persistence!.dispose();

  const rolledBack = browser.openCurrent();
  await rolledBack.mutations.edit({ input: { text: 'Hello again' } });
  const { result } = await browser.openNext().mutations.read();
  expect(result).toMatchObject({ tags: [{ name: 'Urgent' }], text: 'Hello again' });
});

/**
 * @vitest-environment happy-dom
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type ClientMutationBuilder,
  clientSchema,
  dataView as clientDataView,
  type FateClient as FateClientType,
  view,
} from '@nkzw/fate';
import { createClientSource } from '@nkzw/fate/codegen';
import { createFateServer, dataView } from '@nkzw/fate/server';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useFateClient } from 'react-fate';
import { afterAll, expect, test, vi } from 'vite-plus/test';
import { memoryStorage } from './memoryStorage.ts';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

// An app that persists client state (drafts) while every server mutation stays
// immediate: some mutations are commands that must never replay later. The
// server below has no `idempotency`, so it rejects every durable mutation.

type SettingsRow = { id: string; theme: string };
type InviteRow = { email: string; id: string };
type Settings = SettingsRow & { __typename: 'Settings' };
type Invite = InviteRow & { __typename: 'Invite' };

const generated = vi.hoisted(() => ({ client: '' }));

// The client the fate Vite plugin generates for a Void app.
vi.mock('react-fate/client', () => import(/* @vite-ignore */ generated.client));

const settingsDataView = dataView<SettingsRow>('Settings')({ id: true, theme: true });
const inviteDataView = dataView<InviteRow>('Invite')({ email: true, id: true });
const Root = {};
const fateServer = createFateServer({
  mutations: {
    saveSettings: {
      resolve: ({ input }: { input: { theme: string } }) => ({ id: 'me', theme: input.theme }),
      type: 'Settings',
    },
    sendInvite: {
      resolve: ({ input }: { input: { email: string } }) => ({ email: input.email, id: 'invite' }),
      type: 'Invite',
    },
  },
  roots: Root,
  sources: {
    getSource: (view) =>
      view === settingsDataView
        ? { id: 'id', view: settingsDataView }
        : { id: 'id', view: inviteDataView },
    registry: new Map(),
  },
});

await mkdir(path.join(import.meta.dirname, '.fate'), { recursive: true });
const generatedDir = await mkdtemp(path.join(import.meta.dirname, '.fate/durable-mutations-'));
generated.client = path.join(generatedDir, 'client.ts');
// The client imports the server module only during SSR without `fetch`.
await writeFile(path.join(generatedDir, 'server.ts'), 'export {};');
await writeFile(
  generated.client,
  createClientSource({
    clientModule: 'react-fate',
    moduleExports: { fateServer, inviteDataView, Root, settingsDataView },
    moduleName: '@org/server/fate.ts',
    runtimeModuleName: './server.ts',
    transport: 'void',
  }),
);

const { getVoidFatePersistenceKey, VoidFateClient } = await import('../react.tsx');

afterAll(() => rm(generatedDir, { force: true, recursive: true }));

const SettingsView = view<Settings>()({ id: true, theme: true });
const InviteView = view<Invite>()({ email: true, id: true });

type DraftData = { body: string; id: string };
const draftDataView = clientDataView<DraftData>('Draft')({ body: true, id: true });
const schema = clientSchema({
  roots: { draft: { id: 'main', type: 'Draft' } },
  types: { Draft: { defaults: (id) => ({ body: '', id }), view: draftDataView } },
});
type Empty = Record<never, never>;
const clientMutations = ({ mutation }: ClientMutationBuilder<Empty, Empty, typeof schema>) => ({
  saveDraft: mutation('Draft', {
    input: { parse: (value: unknown) => value as { body: string } },
    resolve: ({ input, store }) => store.update('Draft', 'main', { body: input.body }),
  }),
});

// A mutation on the generated client, as this test calls it.
type MutationTestOptions = Readonly<{
  input: Readonly<Record<string, string>>;
  persist?: false;
  view?: typeof SettingsView | typeof InviteView;
}>;
type Mutate = (
  options: MutationTestOptions,
) => Promise<Readonly<{ error?: unknown; result?: unknown }>>;

const userId = 'user-1';
const journalPrefix = JSON.stringify([getVoidFatePersistenceKey(userId), 'journal']);

// Renders `VoidFateClient` with persistence, routes its requests to the fate
// server, and records every mutation it sends and every journal entry it saves.
const setup = async (durableMutations?: ReadonlyArray<string>) => {
  const storage = memoryStorage();
  const journal: Array<string> = [];
  const writeBatch = storage.writeBatch.bind(storage);
  storage.writeBatch = async (entries) => {
    for (const [key, value] of entries) {
      if (key.startsWith(journalPrefix) && value !== undefined) {
        journal.push(key);
      }
    }
    return writeBatch(entries);
  };
  const sent: Array<string> = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { operations } = JSON.parse(String(init?.body));
    for (const operation of operations) {
      if (operation.kind === 'mutation') {
        // Durable deliveries carry the receipt identity in `mutation`.
        sent.push(`${operation.name}: ${operation.mutation ? 'durable' : 'immediate'}`);
      }
    }
    return fateServer.handleRequest(new Request(input, init));
  };
  let client: FateClientType<any, any>;
  const Capture = () => {
    client = useFateClient();
    return null;
  };
  const root = createRoot(document.createElement('div'));
  await act(async () =>
    root.render(
      <VoidFateClient
        clientMutations={clientMutations}
        clientSchema={schema}
        // @ts-expect-error `durableMutations` is not an option yet. Remove this directive once fixed.
        durableMutations={durableMutations}
        fetch={fetch}
        persistence={{ retryDelay: 60_000, storage }}
        url="http://localhost/fate"
        userId={userId}
      >
        <Capture />
      </VoidFateClient>,
    ),
  );
  await act(() => client!.persistence!.ready);
  return {
    client: client!,
    journal,
    mutate: (name: 'saveDraft' | 'saveSettings' | 'sendInvite', options: MutationTestOptions) =>
      (client.mutations[name] as Mutate)(options),
    sent,
    storage,
    unmount: () => act(async () => root.unmount()),
  };
};

// Waits for the mutation to finish, or briefly when it stays queued for retry.
const settle = async (result: Promise<unknown>) => {
  await Promise.race([result.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 50))]);
};

test.fails('durableMutations: [] sends server mutations immediately with persistence on', async () => {
  const { journal, mutate, sent, unmount } = await setup([]);
  try {
    const result = mutate('saveSettings', {
      input: { theme: 'dark' },
      view: SettingsView,
    });
    await settle(result);
    expect(sent).toEqual(['saveSettings: immediate']);
    expect(journal).toEqual([]);
    await expect(result).resolves.toMatchObject({ result: { theme: 'dark' } });
  } finally {
    await unmount();
  }
});

test.fails('durableMutations lists the only mutations that go durable', async () => {
  const { journal, mutate, sent, unmount } = await setup(['saveSettings']);
  try {
    const invite = mutate('sendInvite', {
      input: { email: 'a@example.com' },
      view: InviteView,
    });
    await settle(invite);
    expect(sent).toEqual(['sendInvite: immediate']);
    expect(journal).toEqual([]);

    const settings = mutate('saveSettings', {
      input: { theme: 'dark' },
      view: SettingsView,
    });
    await settle(settings);
    expect(sent).toEqual(['sendInvite: immediate', 'saveSettings: durable']);
    expect(journal).not.toEqual([]);
  } finally {
    await unmount();
  }
});

test('client state still persists with durableMutations: []', async () => {
  const { client, mutate, storage, unmount } = await setup([]);
  try {
    await mutate('saveDraft', { input: { body: 'Unsent draft' } });
    await client.persistence!.flush();
    const saved = await storage.scan('', undefined, 1000);
    expect(JSON.stringify(saved)).toContain('Unsent draft');
  } finally {
    await unmount();
  }
});

test('today, persist: false on each call is the only way to send immediately', async () => {
  const { journal, mutate, sent, unmount } = await setup();
  try {
    const immediate = mutate('saveSettings', {
      input: { theme: 'dark' },
      persist: false,
      view: SettingsView,
    });
    await settle(immediate);
    expect(sent).toEqual(['saveSettings: immediate']);
    expect(journal).toEqual([]);
    await expect(immediate).resolves.toMatchObject({ result: { theme: 'dark' } });

    // Without it, the mutation goes durable and this server rejects it.
    const durable = mutate('saveSettings', {
      input: { theme: 'light' },
      view: SettingsView,
    });
    await settle(durable);
    expect(sent).toEqual(['saveSettings: immediate', 'saveSettings: durable']);
    expect(journal).not.toEqual([]);
    expect((await durable).error).toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('Configure createFateServer({ idempotency'),
    });
  } finally {
    await unmount();
  }
});

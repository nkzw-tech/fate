/**
 * @vitest-environment happy-dom
 */
import {
  type ClientDefinitionOf,
  type ClientMutationBuilder,
  type ClientOf,
  clientSchema,
  createClient,
  dataView,
  type EntityOf,
  type FateClient as FateClientType,
  type Persistence,
  view,
} from '@nkzw/fate';
import { type ReactNode, Suspense, act } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { useFateClient, useRequest, useView } from 'react-fate';
import { expect, test, vi } from 'vite-plus/test';
import { prefetch, prefetchPage } from '../prefetch.ts';
import { FateHydrate, VoidFateClient } from '../react.tsx';
import { memoryStorage } from './memoryStorage.ts';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

// A real fate client, as the generated factory would create it.
vi.mock('@nkzw/fate/client', () => ({ createFateClient: () => createClient() }));
vi.mock('react-fate/client', () => ({
  createFateClient: ({ persistence }: { persistence?: Persistence }) =>
    createClient({ persistence }),
}));

type DraftData = { body: string; id: string };
const draftView = dataView<DraftData>('Draft')({ body: true, id: true });

// Client-only types an app adds, such as private drafts.
const schema = clientSchema({
  roots: { draft: { id: 'main', type: 'Draft' } },
  types: { Draft: { defaults: (id) => ({ body: '', id }), view: draftView } },
});

type Empty = Record<never, never>;
const clientMutations = ({ mutation }: ClientMutationBuilder<Empty, Empty, typeof schema>) => ({
  saveDraft: mutation('Draft', {
    input: { parse: (value: unknown) => value as { body: string } },
    resolve: ({ input, store }) => store.update('Draft', 'main', { body: input.body }),
  }),
});

type DraftClient = ClientOf<typeof schema, ReturnType<typeof clientMutations>>;
type Draft = EntityOf<DraftClient, 'Draft'>;
type DraftDefinition = ClientDefinitionOf<DraftClient>;

const DraftBody = view<Draft>()({ body: true });
const request = { draft: { view: DraftBody } };

const DraftEditor = () => {
  const fate = useFateClient<any>() as DraftClient;
  const { draft } = useRequest<typeof request, DraftDefinition['roots']>(request);
  const { body } = useView(DraftBody, draft);
  return (
    <button onClick={() => fate.mutations.saveDraft({ input: { body: 'Hello' } })} type="button">
      {body || 'Empty'}
    </button>
  );
};

const Capture = ({ onClient }: { onClient: (client: FateClientType<any, any>) => void }) => {
  onClient(useFateClient());
  return null;
};

const App = ({
  children,
  clientSchema = schema,
  onClient,
}: {
  children?: ReactNode;
  clientSchema?: typeof schema;
  onClient: (client: FateClientType<any, any>) => void;
}) => (
  <VoidFateClient clientMutations={clientMutations} clientSchema={clientSchema}>
    <Capture onClient={onClient} />
    {children}
  </VoidFateClient>
);

// The scope a client has once the schema is registered on it.
const expectedScope = () =>
  createClient().registerClientSchema(schema, clientMutations).dehydrate().scope;

test('a client root declared in `clientSchema` can be read and mutated', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <App onClient={() => {}}>
        <Suspense fallback="Loading">
          <DraftEditor />
        </Suspense>
      </App>,
    ),
  );
  expect(container.textContent).toBe('Empty');

  await act(async () => container.querySelector('button')!.click());
  expect(container.textContent).toBe('Hello');
  await act(async () => root.unmount());
});

// The client schema is part of the hydration scope, so it must be registered
// on both the server and the browser client for `FateHydrate` to accept the
// server's snapshot.
test('the server and browser clients share the client schema’s hydration scope', async () => {
  const result = await prefetchPage(
    {},
    async (client: DraftClient) => {
      await client.mutations.saveDraft({ input: { body: 'From loader' } });
      await client.request(request);
    },
    { clientMutations, clientSchema: schema },
  );
  const { snapshot } = result!;
  expect(snapshot.scope).toBe(expectedScope());

  let browser: FateClientType<any, any> | undefined;
  const app = (
    <App onClient={(client) => (browser = client)}>
      <FateHydrate snapshot={snapshot}>
        <DraftEditor />
      </FateHydrate>
    </App>
  );
  const container = document.createElement('div');
  container.innerHTML = renderToString(app);
  expect(container.textContent).toBe('From loader');
  const errors: Array<unknown> = [];
  const root = await act(async () =>
    hydrateRoot(container, app, { onRecoverableError: (error) => errors.push(error) }),
  );
  expect(errors).toEqual([]);
  expect(container.textContent).toBe('From loader');
  expect(browser!.dehydrate().scope).toBe(snapshot.scope);

  // A new client must not replay the initial snapshot for the old schema.
  const updated = clientSchema({
    ...schema,
    roots: { ...schema.roots, another: { id: 'other', type: 'Draft' } },
  });
  const next = await prefetch(() => null, { clientSchema: updated });
  await act(async () =>
    root.render(
      <App clientSchema={updated} onClient={(client) => (browser = client)}>
        <FateHydrate snapshot={next.snapshot}>
          <DraftEditor />
        </FateHydrate>
      </App>,
    ),
  );
  expect(browser!.dehydrate().scope).toBe(next.snapshot.scope);
  expect(container.textContent).toBe('Empty');
  await act(async () => root.unmount());
});

test('client drafts survive a session change and stay isolated by user', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const storage = memoryStorage();
  let client: FateClientType<any, any>;
  const render = async (userId: string) => {
    await act(async () =>
      root.render(
        <VoidFateClient
          clientMutations={clientMutations}
          clientSchema={schema}
          durableMutations={[]}
          persistence={{ storage }}
          userId={userId}
        >
          <Capture onClient={(value) => (client = value)} />
          <Suspense fallback="Loading">
            <DraftEditor />
          </Suspense>
        </VoidFateClient>,
      ),
    );
    await act(() => client.persistence!.ready);
    return client!;
  };
  try {
    const initial = await render('alice');
    await act(async () => container.querySelector('button')!.click());
    await initial.persistence!.flush();
    expect(await render('alice')).toBe(initial);
    expect(container.textContent).toBe('Hello');
    await render('bob');
    expect(container.textContent).toBe('Empty');
    await render('alice');
    expect(container.textContent).toBe('Hello');
  } finally {
    await act(async () => root.unmount());
  }
});

test('a mutation builder requires a client schema', async () => {
  await expect(prefetch(() => null, { clientMutations: () => ({}) })).rejects.toThrow(
    /clientMutations.*clientSchema/,
  );
});

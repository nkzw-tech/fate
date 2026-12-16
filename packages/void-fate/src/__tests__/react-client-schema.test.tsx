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
  view,
} from '@nkzw/fate';
import { type ReactNode, Suspense, act } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { useFateClient, useRequest, useView } from 'react-fate';
import { expect, test, vi } from 'vite-plus/test';
import { FateHydrate, VoidFateClient } from '../react.tsx';

// @ts-expect-error React test environment.
global.IS_REACT_ACT_ENVIRONMENT = true;

// A real fate client, as the generated factory would create it.
vi.mock('react-fate/client', () => ({ createFateClient: () => createClient() }));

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
  onClient,
}: {
  children?: ReactNode;
  onClient: (client: FateClientType<any, any>) => void;
}) => (
  <VoidFateClient
    // @ts-expect-error Remove this directive once fixed: `VoidFateClient` has no client-schema props.
    clientMutations={clientMutations}
    clientSchema={schema}
  >
    <Capture onClient={onClient} />
    {children}
  </VoidFateClient>
);

// The scope a client has once the schema is registered on it.
const expectedScope = () =>
  createClient().registerClientSchema(schema, clientMutations).dehydrate().scope;

// `VoidFateClient` creates its client internally, so an app can't call
// `registerClientSchema` on it before the first read. The proposed
// `clientSchema` and `clientMutations` props register them right after the
// client is created.
test.fails('a client root declared in `clientSchema` can be read and mutated', async () => {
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
test.fails('the server and browser clients share the client schema’s hydration scope', async () => {
  let server: FateClientType<any, any> | undefined;
  const html = renderToString(<App onClient={(client) => (server = client)} />);
  const snapshot = server!.dehydrate();
  expect(snapshot.scope).toBe(expectedScope());

  let browser: FateClientType<any, any> | undefined;
  const container = document.createElement('div');
  container.innerHTML = html;
  const errors: Array<unknown> = [];
  const root = await act(async () =>
    hydrateRoot(
      container,
      <App onClient={(client) => (browser = client)}>
        <FateHydrate snapshot={snapshot}>{null}</FateHydrate>
      </App>,
      { onRecoverableError: (error) => errors.push(error) },
    ),
  );
  expect(errors).toEqual([]);
  expect(browser!.dehydrate().scope).toBe(snapshot.scope);
  await act(async () => root.unmount());
});

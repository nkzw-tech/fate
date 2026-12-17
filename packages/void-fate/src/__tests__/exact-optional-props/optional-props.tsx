import {
  clientSchema,
  createClient,
  createHTTPTransport,
  dataView,
  type HydrationLimits,
} from '@nkzw/fate';
import type { VoidClientOptions } from '@nkzw/fate/codegen';
import type { ClientStatePersistenceOptions } from '@nkzw/fate/persistence';
// oxlint-disable-next-line workspaces/no-absolute-imports -- Check the declarations that consumers import.
import {
  type FatePageProps,
  VoidFateClient,
  type VoidFateClientProps,
  type VoidFatePersistenceOptions,
  type VoidFateSnapshot,
} from 'void-fate/react';

// The generated client registers server types, including nested records.
declare module 'react-fate/client' {
  interface ClientMutations {
    saveDraft: true;
  }
  interface ClientTypes {
    InboxItem: true;
    PrivateMessage: true;
  }
}

declare const existingOptions: VoidClientOptions;
export const existing: VoidClientOptions<'saveDraft'> = existingOptions;
declare const serverFetch: typeof fetch | undefined;
declare const snapshot: VoidFateSnapshot;
declare function allUndefined<T>(): Record<keyof T, undefined>;

export const client = <VoidFateClient fetch={serverFetch}>{null}</VoidFateClient>;
const schema = clientSchema({
  types: {
    Draft: {
      defaults: (id) => ({ body: '', id }),
      view: dataView<{ body: string; id: string }>('Draft')({ body: true, id: true }),
    },
  },
});
export const drafts = (
  <VoidFateClient
    clientMutations={({ mutation }) => ({
      reset: mutation('Draft', {
        resolve: ({ store }) => store.update('Draft', 'main', { body: '' }),
      }),
    })}
    clientSchema={schema}
    fetch={serverFetch}
  >
    {null}
  </VoidFateClient>
);

export const props: VoidFateClientProps = {
  ...allUndefined<VoidFateClientProps>(),
  children: null,
  durableMutations: ['saveDraft'],
};
// @ts-expect-error Only generated mutation names are allowed.
export const invalid = <VoidFateClient durableMutations={['saveDrat']}>{null}</VoidFateClient>;
export const persistence: ReadonlyArray<VoidFatePersistenceOptions> = [
  allUndefined<VoidFatePersistenceOptions>(),
  { filter: (type) => type === 'InboxItem' },
  // @ts-expect-error The filter only receives registered type names.
  { filter: (type) => type !== 'PrivateMesage' },
  { clientState: allUndefined<ClientStatePersistenceOptions>() },
  { clientState: { limits: allUndefined<HydrationLimits>() } },
];

const page = {
  available: undefined,
  children: () => null,
  missing: null,
  preview: null,
  unavailable: null,
};
export const pages: ReadonlyArray<FatePageProps> = [
  { ...page, record: undefined, snapshot, status: 'found' },
  { ...page, record: 'id', snapshot: undefined, status: 'navigated' },
  { ...page, record: undefined, snapshot: undefined, status: 'missing' },
  // @ts-expect-error A found page requires a snapshot.
  { ...page, snapshot: undefined, status: 'found' },
  // @ts-expect-error A navigated page requires a record.
  { ...page, record: undefined, status: 'navigated' },
];

createClient({ onFieldError: undefined, onLiveError: undefined, persistence: undefined });
createHTTPTransport({
  fetch: undefined,
  headers: undefined,
  liveRetryMs: undefined,
  liveUrl: undefined,
  url: '/rpc',
});

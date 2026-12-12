/**
 * @vitest-environment happy-dom
 */

import { clientRoot, createClient, view, type ViewRef } from '@nkzw/fate';
import { act, memo, Suspense, use } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, test, vi } from 'vite-plus/test';
import { FateClient, useRequest, useView } from '../index.tsx';

// @ts-expect-error React act environment flag.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type Manager = { name: string; title: string };
type Team = { __typename: 'Team'; id: string; name: string };
type Profile = {
  __typename: 'Profile';
  id: string;
  manager: Manager;
  name: string;
  team: Team;
};

const TeamView = view<Team>()({ id: true, name: true });
const NameView = view<Profile>()({ name: true });
// Spreading a view on the same entity gives every read its own set of view names.
const ProfileView = view<Profile>()({
  ...NameView,
  id: true,
  manager: true,
  name: true,
  team: TeamView,
});
const request = { profile: { id: 'profile', view: ProfileView } };
const roots = { profile: clientRoot('Profile') };
const types = [
  {
    fields: { manager: 'scalar', name: 'scalar', team: { type: 'Team' } },
    type: 'Profile',
  },
  { fields: { name: 'scalar' }, type: 'Team' },
] as const;

type ProfileData = { manager: Manager; name: string; team: ViewRef<'Team'> };

// Stands in for boundaries whose code or streamed HTML is not ready yet.
let gate: Promise<void> | null = null;
const useGate = () => {
  if (gate) {
    use(gate);
  }
};

function Summary({ profile }: { profile: ProfileData }) {
  useGate();
  return <h1>{profile.name}</h1>;
}

function TeamName({ team }: { team: ViewRef<'Team'> }) {
  useGate();
  return <h2>{useView(TeamView, team).name}</h2>;
}

function ManagerName({ manager }: { manager: Manager }) {
  useGate();
  return (
    <h3>
      {manager.name} ({manager.title})
    </h3>
  );
}

const profiles = new Set<object>();

function ProfilePage({ profile }: { profile: ViewRef<'Profile'> }) {
  const data = useView(ProfileView, profile);
  profiles.add(data);
  return (
    <main>
      <Suspense fallback={null}>
        <Summary profile={data} />
      </Suspense>
      <Suspense fallback={null}>
        <TeamName team={data.team} />
      </Suspense>
      <Suspense fallback={null}>
        <ManagerName manager={data.manager} />
      </Suspense>
    </main>
  );
}

const Memoized = memo(ProfilePage);

function Parent({ memoized }: { memoized: boolean }) {
  const Panel = memoized ? Memoized : ProfilePage;
  const { profile } = useRequest(request);
  return <Panel profile={profile} />;
}

test.each(
  [true, false].flatMap((memoized) => ['empty', 'records'].map((disk) => ({ disk, memoized }))),
)(
  'keeps server HTML of boundaries that receive view data when hydration ends (memoized $memoized, disk $disk)',
  async ({ disk, memoized }) => {
    const server = createClient({ roots, types });
    server.write(
      'Profile',
      {
        __typename: 'Profile',
        id: 'profile',
        manager: { name: 'Grace', title: 'Director' },
        name: 'Ada',
        team: { __typename: 'Team', id: 'team', name: 'Engines' },
      },
      new Set(['id', 'manager', 'name', 'team.id', 'team.name']),
    );
    await server.request(request);
    const snapshot = server.dehydrate();

    const container = document.createElement('div');
    container.innerHTML = renderToString(
      <FateClient client={server}>
        <Parent memoized={memoized} />
      </FateClient>,
    );
    const nodes = ['h1', 'h2', 'h3'].map((selector) => container.querySelector(selector));
    expect(nodes.map((node) => node?.textContent)).toEqual(['Ada', 'Engines', 'Grace (Director)']);

    const fetchById = vi.fn();
    const browser = createClient({ roots, transport: { fetchById }, types });
    if (disk === 'records') {
      browser.restorePersistenceData({
        rootLists: [],
        rootRequests: [],
        store: server.store.dehydrate(),
      });
    }
    browser.hydrate(snapshot);
    profiles.clear();
    const ready = Promise.withResolvers<void>();
    gate = ready.promise;
    const onRecoverableError = vi.fn();
    let root: ReturnType<typeof hydrateRoot> | undefined;
    const expectServerNodes = () =>
      ['h1', 'h2', 'h3'].forEach((selector, index) =>
        expect(container.querySelector(selector)).toBe(nodes[index]),
      );
    try {
      await act(async () => {
        root = hydrateRoot(
          container,
          <FateClient client={browser} hydrationState={snapshot}>
            <Parent memoized={memoized} />
          </FateClient>,
          { onRecoverableError },
        );
      });
      expectServerNodes();

      await act(async () => ready.resolve());
      expect(onRecoverableError).not.toHaveBeenCalled();
      expectServerNodes();
      expect(profiles.size).toBe(1);
      expect(fetchById).not.toHaveBeenCalled();
    } finally {
      gate = null;
      await act(async () => root?.unmount());
    }
  },
);

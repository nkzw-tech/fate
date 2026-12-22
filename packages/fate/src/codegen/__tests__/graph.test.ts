import { expect, test } from 'vite-plus/test';
import { createGraphSource } from '../../codegen.ts';
import {
  createFateServer,
  dataView,
  defineGraph,
  list,
  memo,
  reference,
  resolver,
} from '../../server.ts';
import { collectDataViewConfigs } from '../../server/source.ts';

const team = dataView<{ id: string; name: string }>('Team')({ id: true, name: true });
const person = dataView<{ id: string; teams: Array<{ id: string; name: string }> }>('Person')({
  id: true,
  label: resolver({ resolve: () => 'server only' }),
  summary: memo({ resolve: (_, { label }: { label: string }) => label, select: { label: true } }),
  teams: list(team),
});
const sources = [team, person].map((view) => ({ id: 'id', view }));
const fate = createFateServer({
  roots: { people: list(person) },
  sources: {
    getSource: (view) => sources.find((source) => source.view.fields === view.fields)!,
    registry: new Map(sources.map((source) => [source, { byIds: async () => [] }])),
  },
});
const generate = (Graph: unknown) =>
  createGraphSource({
    moduleExports: { fate, Graph },
    name: 'directory',
    types: './public.ts',
  });

test('publishes the exact lookup graph without importing the owning server', () => {
  const output = generate({ Person: person, Team: team });
  expect(output).toContain('import type * as Types from "./public.ts"');
  expect(output).toContain('"listOf": "Team"');
  expect(output).toContain('"label": true');
  expect(output).not.toContain('server only');
  expect(output).toContain('"summary": [');
  const withoutReads = createFateServer({
    roots: { teams: list(team) },
    sources: { getSource: () => sources[0], registry: new Map([[sources[0], {}]]) },
  });
  expect(() =>
    createGraphSource({
      moduleExports: { fate: withoutReads, Graph: { Team: team } },
      name: 'directory',
      types: './public.ts',
    }),
  ).toThrow(/registered/);
  expect(() => generate({ Person: person })).toThrow(/Publish the exact/);
  expect(() => generate({ Team: dataView<{ id: string }>('Team')({ id: true }) })).toThrow(
    /registered/,
  );
});

test('a graph reference never registers a local ORM model', () => {
  const directory = defineGraph<{ Team: { __typename: 'Team'; id: string; name: string } }>(
    'directory',
    1,
    { Team: { fields: { id: true, name: true } } },
  );
  const thread = dataView<{ id: string; teamId: string }>('Thread')({
    id: true,
    team: reference(directory.Team, { from: 'teamId' }),
  });
  expect(collectDataViewConfigs({ directory, thread }).map(({ view }) => view.typeName)).toEqual([
    'Thread',
  ]);
});

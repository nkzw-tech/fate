import data from '../../docs/api/reference.json?raw';
import { modules, referenceKind, type Reference } from '../../scripts/api.ts';
import type { Entry, Page } from './content.ts';

const references: Array<Reference> = JSON.parse(data);

const groups = [
  ['Client', ['client', 'persistence', 'indexeddb']],
  ['React', ['react', 'react/vite']],
  ['Vue', ['vue', 'vue/vite']],
  ['Effect', ['effect', 'effect/server']],
  ['Server', ['server', 'drizzle', 'prisma', 'receipts']],
  [
    'Integrations',
    [
      'void',
      'void/react',
      'void/prefetch',
      'void/server',
      'void/persistence',
      'void/d1',
      'void/mysql',
      'void/pg',
    ],
  ],
  ['Tooling', ['vite', 'codegen', 'devtools', 'devtools/react', 'devtools/vite']],
] as const;
export type ApiGroup = (typeof groups)[number][0];

// Put the main tasks first. New exports still appear under their declaration kind.
const topics = {
  client: [
    [
      'Client and views',
      [
        'createClient',
        'FateClient',
        'view',
        'viewFor',
        'alias',
        'when',
        'defer',
        'errorBoundary',
        'resolveView',
      ],
    ],
    ['Mutations', ['mutation', 'valueMutation', 'temporaryId', 'withOptimisticSnapshot']],
    ['Client state', ['clientSchema', 'clientRoot', 'clientValueRoot', 'clientQuery']],
    [
      'Transports',
      [
        'createHTTPTransport',
        'createGraphQLTransport',
        'createTRPCTransport',
        'graphqlMutation',
        'graphqlValueMutation',
        'graphqlValueRoot',
      ],
    ],
    ['Live updates', ['liveEntityTopic', 'liveConnectionTopic', 'liveGlobalConnectionTopic']],
  ],
  server: [
    [
      'Server setup',
      [
        'createFateServer',
        'createFateServerTypes',
        'createFateFetchHandler',
        'createHonoFateHandler',
        'defineGraph',
      ],
    ],
    ['Data views', ['dataView', 'list', 'memo', 'resolver', 'reference', 'count', 'alias']],
    [
      'Live updates',
      [
        'createLiveEventBus',
        'liveOwnerTopic',
        'liveEntityTopic',
        'liveConnectionTopic',
        'liveGlobalConnectionTopic',
      ],
    ],
  ],
} as const;
const root = '/api/';
const href = (path: string) => `/api/${path}/` as const;
const summary = (text: string) => text.split('\n\n')[0].replaceAll('\n', ' ').replaceAll('`', '');
const section = (label: string) => ({
  body: '',
  id: label.toLowerCase().replaceAll(' ', '-'),
  label,
  level: 2,
});
type Item = Pick<Reference, 'name' | 'path' | 'description'>;
export type ApiData = {
  lists?: Array<{ items: Array<Item>; title: string }>;
  module?: string;
  ref?: Reference;
};

function page(
  title: string,
  url: Page['href'],
  intro: string,
  api: ApiData,
  headings: Array<string>,
): Page {
  return {
    api,
    chapter: 'API',
    date: null,
    description: summary(intro),
    href: url,
    id: 'reference',
    intro,
    sections: headings.map(section),
    slug: url.slice(1, -1),
    title,
  };
}

const labels = {
  class: 'Classes',
  component: 'Components',
  composable: 'Composables',
  constant: 'Constants',
  function: 'Functions',
  hook: 'Hooks',
  interface: 'Types',
  type: 'Types',
};
export const apiPages = [
  page('API reference', root, 'Explore the packages that connect your app to fate.', {}, []),
];
export const apiLinks: Array<Entry> = [{ group: 'API', href: root, title: 'Overview' }];
for (const [group, paths] of groups) {
  for (const path of paths) {
    const [id, , title, , intro] = modules.find((m) => m[1] === path)!;
    apiLinks.push({ group, href: href(path), title: title === group ? id : title });
    const all = references
      .filter((r) => r.imports.includes(id))
      .sort((a, b) => a.name.localeCompare(b.name));
    const lists = new Map<string, Array<Reference>>();
    const categories = new Map<string, string>();
    for (const [title, names] of path in topics ? topics[path as keyof typeof topics] : []) {
      lists.set(title, []);
      for (const name of names) {
        categories.set(name, title);
      }
    }
    for (const label of [
      'Hooks',
      'Composables',
      'Components',
      'Functions',
      'Classes',
      'Constants',
      'Types',
      'Shared exports',
    ]) {
      lists.set(label, []);
    }
    for (const r of all) {
      const category =
        categories.get(r.name) ??
        (r.imports[0] !== id ? 'Shared exports' : labels[referenceKind(r)]);

      lists.get(category)!.push(r);
    }
    const visible = lists
      .entries()
      .filter(([, items]) => items.length)
      .map(([title, items]) => ({
        items: items.map(({ description, name, path }) => ({
          description: summary(description),
          name,
          path,
        })),
        title,
      }))
      .toArray();
    apiPages.push(
      page(
        title,
        href(path),
        intro,
        { lists: visible, module: id },
        visible.map((l) => l.title),
      ),
    );
  }
}
for (const ref of references) {
  const headings = [];
  if (ref.example) {
    headings.push('Example');
  }
  if (ref.calls.length) {
    headings.push(ref.calls.length > 1 ? 'Overloads' : 'Parameters');
  }
  if (ref.members.length) {
    headings.push('Members');
  }
  if (ref.related.length) {
    headings.push('Related types');
  }
  apiPages.push(
    page(ref.name, href(ref.path), ref.description, { module: ref.imports[0], ref }, headings),
  );
}

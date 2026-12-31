// The public import is the key. Each entry maps to a short URL, sidebar label and guide.
export const modules = [
  [
    '@nkzw/fate',
    'client',
    'Client',
    'guide/views',
    'Define views, request data and update the cache.',
  ],
  [
    'react-fate',
    'react',
    'React',
    'guide/requests',
    'Read views and run actions from React components.',
  ],
  ['vue-fate', 'vue', 'Vue', 'guide/vue', 'Connect Vue components to reactive data.'],
  [
    'effect-fate',
    'effect',
    'Effect',
    'integrations/effect',
    'Use atoms, streams and commands with Effect.',
  ],
  [
    '@nkzw/fate/server',
    'server',
    'Server',
    'integrations/server',
    'Expose data views, sources and mutations.',
  ],
  ['void-fate', 'void', 'Void', 'integrations/void', 'Load page data and publish live changes.'],
  [
    '@nkzw/fate/persistence',
    'persistence',
    'Persistence',
    'guide/persistence',
    'Save requests and queue mutations across sessions.',
  ],
  [
    '@nkzw/fate-indexeddb',
    'indexeddb',
    'IndexedDB',
    'guide/persistence',
    'Store client data in the browser.',
  ],
  [
    '@nkzw/fate-devtools',
    'devtools',
    'Devtools',
    'guide/devtools',
    'Inspect requests and cache changes.',
  ],
  [
    '@nkzw/fate/codegen',
    'codegen',
    'Code generation',
    'guide/getting-started',
    'Generate typed clients and graphs from a schema.',
  ],
  [
    '@nkzw/fate/vite',
    'vite',
    'Vite',
    'guide/getting-started',
    'Generate a client during development and builds.',
  ],
  [
    '@nkzw/fate/server/drizzle',
    'drizzle',
    'Drizzle',
    'integrations/server',
    'Resolve selections with Drizzle queries.',
  ],
  [
    '@nkzw/fate/server/prisma',
    'prisma',
    'Prisma',
    'integrations/server',
    'Resolve selections with Prisma queries.',
  ],
  [
    '@nkzw/fate/persistence/server',
    'receipts',
    'Mutation receipts',
    'guide/persistence',
    'Recognize retries on the server.',
  ],
  [
    'effect-fate/server',
    'effect/server',
    'Effect routes',
    'integrations/effect',
    'Serve fate requests through Effect.',
  ],
  [
    'react-fate/vite',
    'react/vite',
    'React with Vite',
    'guide/getting-started',
    'Generate a React client.',
  ],
  ['vue-fate/vite', 'vue/vite', 'Vue with Vite', 'guide/vue', 'Generate a Vue client.'],
  [
    '@nkzw/fate-devtools/react',
    'devtools/react',
    'React devtools',
    'guide/devtools',
    'Inspect the client in a React app.',
  ],
  [
    '@nkzw/fate-devtools/vite',
    'devtools/vite',
    'Vite devtools',
    'guide/devtools',
    'Add a fate panel to Vite DevTools.',
  ],
  [
    'void-fate/react',
    'void/react',
    'Void with React',
    'integrations/void',
    'Hydrate server data and read it in a page.',
  ],
  [
    'void-fate/server',
    'void/server',
    'Void routes',
    'integrations/void',
    'Connect native handlers to Void routes.',
  ],
  [
    'void-fate/persistence',
    'void/persistence',
    'Void persistence',
    'guide/persistence',
    'Store mutation receipts in Void.',
  ],
  [
    'void-fate/prefetch-context',
    'void/prefetch',
    'Page prefetch',
    'integrations/void',
    'Prepare data before navigation.',
  ],
  [
    'void-fate/schema-d1',
    'void/d1',
    'D1 schema',
    'integrations/void',
    'Define the receipt table for D1.',
  ],
  [
    'void-fate/schema-mysql',
    'void/mysql',
    'MySQL schema',
    'integrations/void',
    'Define the receipt table for MySQL.',
  ],
  [
    'void-fate/schema-pg',
    'void/pg',
    'PostgreSQL schema',
    'integrations/void',
    'Define the receipt table for PostgreSQL.',
  ],
] as const;

export type Reference = {
  calls: Array<{
    parameters: Array<{ name: string; optional: boolean; type: string }>;
    result: string;
  }>;
  deprecated?: string;
  description: string;
  example?: string;
  imports: Array<string>;
  importStatement: string;
  kind: 'function' | 'class' | 'type' | 'constant' | 'interface';
  members: Array<{ description: string; name: string; signature: string }>;
  name: string;
  path: string;
  related: Array<{ name: string; path: string }>;
  see: Array<string>;
  signatures: Array<string>;
  source: string;
};

export function referenceKind(ref: Reference) {
  const [id] = ref.imports;
  if (id === 'react-fate' || id === 'vue-fate') {
    if (ref.name.startsWith('use')) {
      return id === 'react-fate' ? 'hook' : 'composable';
    }
    if (ref.name === 'FateClient') {
      return 'component';
    }
  }
  return ref.kind;
}

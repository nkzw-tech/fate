#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { cancel, intro, isCancel, outro, select, text } from '@clack/prompts';
import createServerEnv from './create-server-env.mjs';

const variants = {
  'client-only': {
    description: 'Local state saved in IndexedDB',
    label: 'Client Only',
    template: 'client-only',
  },
  drizzle: {
    description: 'tRPC with Drizzle',
    label: 'Drizzle',
    template: 'drizzle',
  },
  effect: {
    description: 'Effect HTTP with Drizzle and native fate live updates',
    label: 'Effect HTTP',
    template: 'http',
  },
  graphql: {
    description: 'GraphQL with Prisma',
    label: 'GraphQL',
    template: 'graphql',
  },
  'graphql-client': {
    description: 'Existing GraphQL server',
    label: 'GraphQL Client',
    template: 'graphql-client',
  },
  http: {
    description: 'Native HTTP with Drizzle',
    label: 'Native HTTP',
    template: 'http',
  },
  prisma: {
    description: 'tRPC with Prisma',
    label: 'Prisma',
    template: 'prisma',
  },
  void: {
    description: 'Void with Drizzle, live updates, and native Cloudflare deployment',
    label: 'Void',
    template: 'void',
  },
};

const frontendFrameworks = {
  effect: {
    description: 'Effect UI with effect-fate Atoms and commands',
    label: 'Effect UI',
  },
  react: {
    description: 'React with react-fate',
    label: 'React',
  },
  vue: {
    description: 'Vue with vue-fate',
    label: 'Vue',
  },
};

const fateDependencyNames = [
  '@nkzw/fate',
  '@nkzw/fate-indexeddb',
  'effect-fate',
  'react-fate',
  'void-fate',
  'vue-fate',
];

const usage = () => {
  process.stdout
    .write(`Usage: create-fate [directory] [--template ${Object.keys(variants).join('|')}] [--framework react|vue|effect]

Create a new fate app.

Options:
  --framework, -f UI framework to create (react, vue or effect)
  --template, -t  Template variant to create (default: void)
  --no-setup      Skip dependency installation and fate client generation
  --help, -h      Show this help message
`);
};

const normalizePackageName = (name) =>
  name
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '') || 'my-app';

const parseArgs = (args) => {
  let framework;
  let setup = true;
  let targetDir;
  let variant;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') {
      return { help: true };
    }

    if (arg === '--no-setup') {
      setup = false;
      continue;
    }

    if (arg === '--framework' || arg === '-f' || arg === '--ui') {
      framework = args[++index];
      continue;
    }

    if (arg?.startsWith('--framework=')) {
      framework = arg.slice('--framework='.length);
      continue;
    }

    if (arg?.startsWith('--ui=')) {
      framework = arg.slice('--ui='.length);
      continue;
    }

    if (arg === '--template' || arg === '-t' || arg === '--variant') {
      variant = args[++index];
      continue;
    }

    if (arg?.startsWith('--template=')) {
      variant = arg.slice('--template='.length);
      continue;
    }

    if (arg?.startsWith('--variant=')) {
      variant = arg.slice('--variant='.length);
      continue;
    }

    if (!targetDir) {
      targetDir = arg;
      continue;
    }

    throw new Error(`Unexpected argument: ${arg}`);
  }

  return { framework, setup, targetDir, variant };
};

const validateTargetDir = (value) => {
  const targetDir = value?.trim();
  if (!targetDir) {
    throw new Error('Target directory is required.');
  }

  const normalized = path.normalize(targetDir);
  if (
    !path.isAbsolute(normalized) &&
    (normalized === '.' || normalized.startsWith('..') || normalized.includes(`${path.sep}..`))
  ) {
    throw new Error('Target directory cannot escape the current directory.');
  }

  return normalized;
};

const validateTargetDirInput = (value) => {
  try {
    validateTargetDir(value || 'my-app');
    return;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

const abortPrompt = () => {
  cancel('Create fate app cancelled.');
  process.exit(0);
};

const promptForTargetDir = async () => {
  const result = await text({
    defaultValue: 'my-app',
    message: 'Project directory',
    placeholder: 'my-app',
    validate: validateTargetDirInput,
  });

  if (isCancel(result)) {
    abortPrompt();
  }

  return result;
};

const promptForVariant = async () => {
  const result = await select({
    initialValue: 'void',
    message: 'Select a fate template',
    options: Object.entries(variants).map(([value, variant]) => ({
      hint: variant.description,
      label: variant.label,
      value,
    })),
  });

  if (isCancel(result)) {
    abortPrompt();
  }

  return result;
};

const promptForFramework = async () => {
  const result = await select({
    initialValue: 'react',
    message: 'Select a UI framework',
    options: Object.entries(frontendFrameworks).map(([value, framework]) => ({
      hint: framework.description,
      label: framework.label,
      value,
    })),
  });

  if (isCancel(result)) {
    abortPrompt();
  }

  return result;
};

const getRegistryURL = () => {
  const registry = process.env.npm_config_registry || 'https://registry.npmjs.org/';
  return registry.endsWith('/') ? registry : `${registry}/`;
};

const fetchLatestPackageVersion = async (packageName) => {
  const response = await globalThis.fetch(
    new URL(encodeURIComponent(packageName), getRegistryURL()),
  );
  if (!response.ok) {
    throw new Error(`Could not fetch ${packageName} from npm registry.`);
  }

  const metadata = await response.json();
  const version = metadata?.['dist-tags']?.latest;
  if (typeof version !== 'string' || !version) {
    throw new Error(`Could not resolve latest version for ${packageName}.`);
  }

  return version;
};

const collectFateDependencies = (dir, dependencies = new Set()) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') {
      continue;
    }

    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFateDependencies(entryPath, dependencies);
      continue;
    }

    if (entry.name !== 'package.json') {
      continue;
    }

    const json = JSON.parse(fs.readFileSync(entryPath, 'utf8'));
    for (const dependencyType of ['dependencies', 'devDependencies', 'peerDependencies']) {
      const packageDependencies = json[dependencyType];
      if (!packageDependencies) {
        continue;
      }

      for (const dependencyName of fateDependencyNames) {
        if (packageDependencies[dependencyName]) {
          dependencies.add(dependencyName);
        }
      }
    }
  }

  return dependencies;
};

const resolveFateDependencyVersions = async (rootDir) => {
  const dependencies = [...collectFateDependencies(rootDir)];
  return Object.fromEntries(
    await Promise.all(
      dependencies.map(async (dependencyName) => {
        try {
          return [dependencyName, `^${await fetchLatestPackageVersion(dependencyName)}`];
        } catch (error) {
          if (dependencyName === 'vue-fate') {
            return [dependencyName, 'latest'];
          }

          throw error;
        }
      }),
    ),
  );
};

const updatePackageJsonFiles = (rootDir, dir, packageName, fateDependencyVersions) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') {
      continue;
    }

    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      updatePackageJsonFiles(rootDir, entryPath, packageName, fateDependencyVersions);
      continue;
    }

    if (entry.name !== 'package.json') {
      continue;
    }

    const json = JSON.parse(fs.readFileSync(entryPath, 'utf8'));
    if (entryPath === path.join(rootDir, 'package.json')) {
      json.name = packageName;
    }

    for (const dependencyType of ['dependencies', 'devDependencies', 'peerDependencies']) {
      const dependencies = json[dependencyType];
      if (!dependencies) {
        continue;
      }

      for (const [dependencyName, version] of Object.entries(fateDependencyVersions)) {
        if (dependencies[dependencyName]) {
          dependencies[dependencyName] = version;
        }
      }
    }

    fs.writeFileSync(entryPath, `${JSON.stringify(json, null, 2)}\n`);
  }
};

const readPackageJson = (filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8'));

const writePackageJson = (filePath, json) => {
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
    if (json[section]) {
      json[section] = Object.fromEntries(
        Object.entries(json[section]).sort(([left], [right]) => left.localeCompare(right)),
      );
    }
  }
  fs.writeFileSync(filePath, `${JSON.stringify(json, null, 2)}\n`);
};

const removePackageEntries = (record, names) => {
  if (!record) {
    return;
  }

  for (const name of names) {
    delete record[name];
  }
};

const reactPackageEntries = [
  '@nkzw/babel-preset-fbtee',
  '@nkzw/design-editor',
  '@nkzw/fbtee-compiler',
  '@nkzw/stack',
  '@nkzw/vite-plugin-fbtee',
  '@rolldown/plugin-babel',
  '@types/react',
  '@types/react-dom',
  '@vitejs/plugin-react',
  '@void/react',
  'babel-plugin-react-compiler',
  'eslint-plugin-react-hooks',
  'fbtee',
  'lucide-react',
  'oxc-transform-react',
  'react',
  'react-dom',
  'react-error-boundary',
  'react-fate',
];

const vueAgentsGuide = (docsDir) => `# Using _fate_ for Vue applications

This guidance is for agents working in projects bootstrapped from the fate Vue template. It focuses on Vue-native composables for fate's view composition and request execution.

## Core Workflow

- **Define views with explicit selections:** Define reusable view objects with \`view<T>()({...})\`, compose them via spreads, and resolve them with \`useView\`.
- **Resolve data via references:** Avoid passing raw fetched objects; instead pass \`ViewRef\` values to downstream components to keep selections scoped and cache-aware. Then call \`const result = useView(viewDefinition, ref)\` in the component that reads the data.
- **Request data at route roots:** Use \`useRequest\` to compose all views required for a route into a single typed request; use Vue \`<Suspense>\` and an error boundary around route content.
- **Compose reusable views:** Extract nested selections into their own views, such as \`UserView\`, and compose them inside parent views, such as \`author: UserView\`, to avoid duplication and overfetching.

## Mutations

- **Use generated mutations deliberately:** Trigger mutations through the generated fate client APIs and pass optimistic payloads when the UI should update immediately.
- **Select extra fields when side effects matter:** When a mutation affects related entities, pass a \`view\` to fetch the needed fields in the same round-trip and keep the cache coherent for all dependent views.
- **Handle loading and errors explicitly:** Vue components should expose pending and error states through refs/resources rather than React Action patterns.
- **Handle deletions and resets explicitly:** Use the \`delete: true\` flag to evict records from the cache, and send the \`'reset'\` token to clear stale mutation errors without re-running the mutation.

## Common Pitfalls

- **Use ViewRefs:** Pass references instead of raw data. Keep components focused on views and \`ViewRef\` values to let fate manage data masking and updates.
- **Co-locate data needs:** Keep view definitions near their components and compose them upward to the request root for predictable fetching.
- **Use Vue Suspense:** Wrap pages in \`<Suspense>\` and an error boundary instead of ad-hoc loading/error branches where route-level data is required.
- **Do not duplicate types:** Keep generated fate types and views imported from the server package. Avoid redefining entity shapes on the client.
- **\`useRequest\` only at route roots:** Create a dedicated \`useRequest\` call per screen root that pulls together all child views; do not scatter \`useRequest\` across leaf components unless it is necessary to issue a separate request.
- **fate client support:** fate's local client support files are maintained by the Vite/fate tooling. Do not manually edit \`.fate\` files; make the proper schema changes on the server and run \`pnpm fate:generate\` when working outside Vite dev.

Before working on fate, read only the relevant Markdown docs in \`${docsDir}/\`. Start with \`index.md\` to find guides, integrations, and API references; read \`guide/vue.md\` for Vue-specific APIs. The docs match the installed package version. Online documentation is at [fate.technology](https://fate.technology/).

## Review Checklist for Agents

- [ ] Every component that reads server data does so through \`useView\` and receives a \`ViewRef\` prop.
- [ ] Route components gather data with a single \`useRequest\` call.
- [ ] Mutations use generated fate client APIs with optimistic updates and necessary \`view\` selections.
- [ ] Shared selections live in reusable views using regular JavaScript object spreads rather than duplicated field lists.`;

const restoreTemplateFileNames = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      restoreTemplateFileNames(entryPath);
      continue;
    }

    if (entry.name === '_gitignore') {
      fs.renameSync(entryPath, path.join(dir, '.gitignore'));
    }
  }
};

const replaceInFiles = (dir, replacements) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') {
      continue;
    }

    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      replaceInFiles(entryPath, replacements);
      continue;
    }

    replaceInFile(entryPath, replacements);
  }
};

const replaceInFile = (entryPath, replacements) => {
  let source = fs.readFileSync(entryPath, 'utf8');
  for (const [token, value] of Object.entries(replacements)) {
    source = source.replaceAll(token, value);
  }
  fs.writeFileSync(entryPath, source);
};

const trpcLinks = `  links: [
    httpBatchLink({
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          credentials: 'include',
        }),
      maxItems: 32,
      url: \`\${env('SERVER_URL')}/trpc\`,
    }),
  ],`;

const transportConfigs = {
  drizzle: {
    clientImport: `import env from '../src/lib/env.ts';`,
    createOptions: `{
  fetch: (input, init) =>
    fetch(input, {
      ...init,
      credentials: 'include',
    }),
${trpcLinks}
  liveUrl: \`\${env('SERVER_URL')}/fate\`,
}`,
    envKeys: `['SERVER_URL']`,
    envValues: `{
  SERVER_URL: import.meta.env.VITE_SERVER_URL,
}`,
    fateModule: '@app/server/src/router.ts',
    transport: 'trpc',
    transportImport: `import { httpBatchLink } from '@trpc/client';`,
    typeModule: '@app/server/src/router.ts',
  },
  graphql: {
    clientImport: `import env from '../src/lib/env.ts';`,
    createOptions: `{
  live: { url: \`\${env('SERVER_URL')}/graphql/stream\` },
  url: \`\${env('SERVER_URL')}/graphql\`,
}`,
    envKeys: `['SERVER_URL']`,
    envValues: `{
  SERVER_URL: import.meta.env.VITE_SERVER_URL,
}`,
    fateModule: './src/fate/graphql.ts',
    transport: 'graphql',
    typeModule: './fate/graphql.ts',
  },
  'graphql-client': {
    clientImport: ``,
    createOptions: `{
  live: import.meta.env.VITE_GRAPHQL_LIVE_URL
    ? { url: import.meta.env.VITE_GRAPHQL_LIVE_URL }
    : false,
  url: import.meta.env.VITE_GRAPHQL_URL,
}`,
    envKeys: `[]`,
    envValues: `{}`,
    fateModule: './src/fate/graphql.ts',
    transport: 'graphql',
    typeModule: './fate/graphql.ts',
  },
  http: {
    clientImport: `import env from '../src/lib/env.ts';`,
    createOptions: `{
  fetch: (input, init) =>
    fetch(input, {
      ...init,
      credentials: 'include',
    }),
  url: \`\${env('SERVER_URL')}/fate\`,
}`,
    envKeys: `['SERVER_URL']`,
    envValues: `{
  SERVER_URL: import.meta.env.VITE_SERVER_URL,
}`,
    fateModule: '@app/server/src/router.ts',
    transport: 'native',
    typeModule: '@app/server/src/router.ts',
  },

  void: {
    clientImport: `import type { SharedData } from '../src/lib/shared.ts';`,
    createOptions: `{
  origin: shared.origin,
  userId: shared.auth.user?.id,
}`,
    envKeys: `[]`,
    envValues: `{}`,
    fateModule: './src/fate/server.ts',
    transport: 'void',
    transportImport: `import { useShared } from '@void/vue';`,
    typeModule: './fate/server.ts',
  },
};
transportConfigs.prisma = {
  ...transportConfigs.drizzle,
  createOptions: `{
${trpcLinks}
}`,
};

const vueTemplatePackage = () =>
  path.resolve(packageRoot, 'templates', 'fate', '_shared', 'vue-app');

const frontendRootForVariant = (targetPath, selectedVariant) =>
  ['client-only', 'graphql-client', 'void'].includes(selectedVariant)
    ? targetPath
    : path.join(targetPath, 'client');

const removeIfExists = (entryPath) => {
  if (fs.existsSync(entryPath)) {
    fs.rmSync(entryPath, { force: true, recursive: true });
  }
};

const configureClientOnlyVue = (targetPath) => {
  const pages = path.join(targetPath, 'pages');
  for (const file of fs.readdirSync(pages)) {
    if (file.endsWith('.tsx')) {
      removeIfExists(path.join(pages, file));
    }
  }
  fs.cpSync(path.resolve(packageRoot, 'templates/fate/_shared/client-only-vue'), targetPath, {
    recursive: true,
  });
  const packagePath = path.join(targetPath, 'package.json');
  const packageJson = readPackageJson(packagePath);
  const vuePackageJson = readPackageJson(path.join(vueTemplatePackage(), 'package.json'));
  removePackageEntries(packageJson.dependencies, reactPackageEntries);
  removePackageEntries(packageJson.devDependencies, reactPackageEntries);
  for (const name of ['@void/vue', 'vue', 'vue-fate']) {
    packageJson.dependencies[name] = vuePackageJson.dependencies[name];
  }
  writePackageJson(packagePath, packageJson);
  const agentsPath = path.join(targetPath, 'AGENTS.md');
  fs.writeFileSync(
    agentsPath,
    fs
      .readFileSync(agentsPath, 'utf8')
      .replaceAll('react-fate', 'vue-fate')
      .replaceAll('React', 'Vue'),
  );
};

const removeReactFrontend = (frontendRoot, selectedVariant) => {
  if (selectedVariant === 'void' || selectedVariant === 'graphql-client') {
    for (const entry of [
      'pages',
      'src/ui',
      'translations',
      'src/lib/LocaleContext.tsx',
      'src/lib/AvailableLanguages.tsx',
    ]) {
      removeIfExists(path.join(frontendRoot, entry));
    }
    removeIfExists(path.join(frontendRoot, 'src', 'App.css'));
    removeIfExists(path.join(frontendRoot, 'src', 'user', 'AuthClient.tsx'));
    return;
  }

  removeIfExists(frontendRoot);
};

const configureVuePackageJson = (frontendRoot, selectedVariant, originalPackageJson) => {
  const packagePath = path.join(frontendRoot, 'package.json');
  const vuePackageJson = readPackageJson(packagePath);
  const packageJson = originalPackageJson
    ? {
        ...originalPackageJson,
        dependencies: {
          ...originalPackageJson.dependencies,
          ...vuePackageJson.dependencies,
        },
        devDependencies: {
          ...originalPackageJson.devDependencies,
          ...vuePackageJson.devDependencies,
        },
        scripts: {
          ...originalPackageJson.scripts,
          build: vuePackageJson.scripts.build,
          'dev:setup': originalPackageJson.scripts['dev:setup'].replace('vp run fbtee:all && ', ''),
        },
      }
    : vuePackageJson;

  if (packageJson.scripts) {
    for (const name of Object.keys(packageJson.scripts)) {
      if (name.startsWith('fbtee:')) {
        delete packageJson.scripts[name];
      }
    }
  }

  removePackageEntries(packageJson.dependencies, reactPackageEntries);
  removePackageEntries(packageJson.devDependencies, reactPackageEntries);

  if (selectedVariant !== 'drizzle' && selectedVariant !== 'prisma') {
    delete packageJson.dependencies?.['@trpc/client'];
  }

  if (selectedVariant !== 'graphql' && selectedVariant !== 'graphql-client') {
    delete packageJson.dependencies?.['graphql-sse'];
  }

  if (selectedVariant !== 'graphql-client' && selectedVariant !== 'void') {
    packageJson.dependencies = {
      '@app/server': 'workspace:*',
      ...packageJson.dependencies,
    };
  }

  if (packageJson.description) {
    packageJson.description = packageJson.description.replaceAll('React', 'Vue');
  }

  writePackageJson(packagePath, packageJson);
};

const configureVueRootPackageJson = (targetPath) => {
  const packagePath = path.join(targetPath, 'package.json');
  if (!fs.existsSync(packagePath)) {
    return;
  }

  const packageJson = readPackageJson(packagePath);
  removePackageEntries(packageJson.dependencies, reactPackageEntries);
  removePackageEntries(packageJson.devDependencies, reactPackageEntries);
  removePackageEntries(packageJson.peerDependencies, reactPackageEntries);

  if (packageJson.description) {
    packageJson.description = packageJson.description.replaceAll('React', 'Vue');
  }

  writePackageJson(packagePath, packageJson);
};

const configureVueRootViteConfig = (targetPath) => {
  const configPath = path.join(targetPath, 'vite.config.ts');
  const config = fs.readFileSync(configPath, 'utf8');
  fs.writeFileSync(
    configPath,
    config.replace(
      'overrides: [',
      `overrides: [
      {
        env: { browser: true },
        files: ['**/*.vue'],
        globals: {
          defineEmits: 'readonly',
          defineExpose: 'readonly',
          defineModel: 'readonly',
          defineOptions: 'readonly',
          defineProps: 'readonly',
          defineSlots: 'readonly',
          withDefaults: 'readonly',
        },
      },`,
    ),
  );
};

const configureVoidServerFiles = (frontendRoot) => {
  const oldSessionUser = path.join(frontendRoot, 'src', 'user', 'SessionUser.tsx');
  const nextSessionUser = path.join(frontendRoot, 'src', 'user', 'SessionUser.ts');
  if (fs.existsSync(oldSessionUser)) {
    fs.renameSync(oldSessionUser, nextSessionUser);
  }

  const contextPath = path.join(frontendRoot, 'src', 'fate', 'context.ts');
  fs.writeFileSync(
    contextPath,
    fs
      .readFileSync(contextPath, 'utf8')
      .replace('../user/SessionUser.tsx', '../user/SessionUser.ts'),
  );
};

const configureVueAgents = (targetPath, selectedVariant) => {
  const docsDir = path
    .relative(
      targetPath,
      path.join(frontendRootForVariant(targetPath, selectedVariant), 'node_modules/vue-fate/docs'),
    )
    .split(path.sep)
    .join('/');
  writeAgentsGuide(targetPath, vueAgentsGuide(docsDir));
};

const writeAgentsGuide = (targetPath, guide) => {
  const agentsPath = path.join(targetPath, 'AGENTS.md');
  if (!fs.existsSync(agentsPath)) {
    fs.writeFileSync(agentsPath, `${guide}\n`);
    return;
  }

  const agents = fs.readFileSync(agentsPath, 'utf8');
  const vitePlusIndex = agents.indexOf('<!--VITE PLUS START-->');
  const suffix = vitePlusIndex === -1 ? '' : agents.slice(vitePlusIndex);
  fs.writeFileSync(agentsPath, `${guide}\n\n${suffix.trim()}`.trimEnd() + '\n');
};

const configureVueReadme = (targetPath, selectedVariant) => {
  const readmePath = path.join(targetPath, 'README.md');
  if (!fs.existsSync(readmePath)) {
    return;
  }

  const readme = fs.readFileSync(readmePath, 'utf8');
  fs.writeFileSync(
    readmePath,
    readme
      .replace(/\n## Translations\n[\s\S]*$/, '')
      .replaceAll(/^- \[fbtee\].*\n/gm, '')
      .replaceAll('runs fbtee setup, and ', '')
      .replaceAll('fbtee setup, and ', '')
      .replaceAll(', fbtee setup,', ',')
      .replaceAll(
        `vp create fate -- --template ${selectedVariant}`,
        `vp create fate -- --template ${selectedVariant} --framework vue`,
      )
      .replaceAll(
        'data masking, Async React features, and',
        'data masking, Vue-native composables, and',
      )
      .replaceAll('Async React features', 'Vue-native composables')
      .replaceAll('React applications', 'Vue applications')
      .replaceAll(
        '- [React](https://reactjs.org/) with [React Compiler](https://react.dev/learn/react-compiler) enabled',
        '- [Vue](https://vuejs.org/)',
      )
      .replaceAll('The React client application', 'The Vue client application')
      .replaceAll('React components', 'Vue components')
      .replaceAll('React client', 'Vue client')
      .replaceAll('`react-fate`', '`vue-fate`')
      .replaceAll('`@void/react`', '`@void/vue`')
      .replaceAll(
        'This template uses the Void pages router',
        'This template uses Vue and the Void pages router',
      )
      .replaceAll(', and React Compiler', '')
      .replaceAll(' and React Compiler', '')
      .replaceAll(
        'Better Auth, [Apollo](https://design.nakazawa.tech).',
        'Better Auth and [Apollo](https://design.nakazawa.tech).',
      ),
  );
};

const configureVueVoidDemoContent = (targetPath) => {
  replaceInFiles(targetPath, {
    'Actions in fate are exposed for useActionState, and mutations can carry an optimistic object alongside the input. The cache applies the optimistic update immediately, re-renders affected views, and rolls the affected records back if the server rejects the mutation. This example uses the like button because it is easy to see, but the same model works for comments and other records.':
      'Mutations in fate can carry an optimistic object alongside the input. The cache applies the optimistic update immediately, re-renders affected views, and rolls the affected records back if the server rejects the mutation. This example uses the like button because it is easy to see, but the same model works for comments and other records.',
    'async-react': 'vue-runtime',
    'Async React, Suspense, Actions, and the react-fate hooks.':
      'Vue composables, Suspense, resources, and the vue-fate APIs.',
    'normal React': 'the host framework',
    'react-fate': 'vue-fate',
    'React Integration': 'Vue Integration',
    'Suspense, Actions, use, and concurrent rendering patterns.':
      'Vue Suspense, composables, resources, and reactive rendering patterns.',
    'The cache lifetime post is a good reminder to retain manual requests outside React.':
      'The cache lifetime post is a good reminder to retain manual requests outside component setup.',
    'The React integration leans on Suspense instead of local loading flags.':
      'The Vue integration uses Suspense and composables instead of local loading flags.',
    'The React integration posts make it clear that fate is not trying to replace React state.':
      'The Vue integration posts make it clear that fate is not trying to replace Vue state.',
    'The server adapters now cover Prisma and Drizzle with the same data view concepts. Sources describe how to resolve records, fields, lists, counts, and computed values, while fate builds the selected shape for the client. This makes the examples useful for teams with different database layers without changing the React component model.':
      'The server adapters now cover Prisma and Drizzle with the same data view concepts. Sources describe how to resolve records, fields, lists, counts, and computed values, while fate builds the selected shape for the client. This makes the examples useful for teams with different database layers without changing the component data model.',
    'The useActionState integration is practical because the form code still looks like React instead of a custom mutation framework.':
      'The Vue composable integration is practical because the component code still looks like Vue instead of a custom mutation framework.',
    'The Void example is a nice proof that the transport and React APIs are portable.':
      'The Void example is a nice proof that the transport and framework adapters are portable.',
    'The Void example uses the same fate ideas in a full-stack app with file-system routing, shared data, auth, mutations, live comments, categories, tags, and events. It exists to prove the core protocol and React APIs are not tied to one server framework. The seed data includes this post so search and category views can show the newest example alongside the Prisma and Drizzle servers.':
      'The Void example uses the same fate ideas in a full-stack app with file-system routing, shared data, auth, mutations, live comments, categories, tags, and events. It exists to prove the core protocol and framework adapters are not tied to one server framework. The seed data includes this post so search and category views can show the newest example alongside the Prisma and Drizzle servers.',
  });
};

const configureVueTemplate = (targetPath, selectedVariant) => {
  const frontendRoot = frontendRootForVariant(targetPath, selectedVariant);
  const originalPackageJson =
    selectedVariant === 'void' || selectedVariant === 'graphql-client'
      ? readPackageJson(path.join(frontendRoot, 'package.json'))
      : null;

  removeReactFrontend(frontendRoot, selectedVariant);
  fs.mkdirSync(frontendRoot, { recursive: true });
  fs.cpSync(vueTemplatePackage(), frontendRoot, {
    filter: (source) => selectedVariant !== 'void' || path.basename(source) !== 'void.config.ts',
    recursive: true,
  });

  if (selectedVariant === 'graphql') {
    fs.cpSync(
      path.join(packageRoot, 'templates/fate/graphql/client/src/fate'),
      path.join(frontendRoot, 'src/fate'),
      { recursive: true },
    );
  }

  if (selectedVariant === 'void') {
    configureVoidServerFiles(frontendRoot);
  }

  configureVuePackageJson(frontendRoot, selectedVariant, originalPackageJson);
  if (frontendRoot !== targetPath) {
    configureVueRootPackageJson(targetPath);
    configureVueRootViteConfig(targetPath);
  }
  configureVueAgents(targetPath, selectedVariant);
  if (selectedVariant === 'void') {
    configureVueVoidDemoContent(targetPath);
  }

  const config = transportConfigs[selectedVariant];
  const standalone = selectedVariant === 'void' || selectedVariant === 'graphql-client';
  const typeImport = `import type { Post, User } from '${config.typeModule}';`;
  const viewImport = "import { view } from 'vue-fate';";
  replaceInFiles(frontendRoot, {
    __CREATE_FATE_OPTIONS__: config.createOptions.replaceAll('\n', '\n  '),
    __ENV_KEYS__: config.envKeys,
    __ENV_VALUES__: config.envValues,
    __FATE_MODULE__: config.fateModule,
    '"__TSCONFIG_EXTENDS__"': standalone
      ? '"./.void/tsconfig.json"'
      : '["../tsconfig.json", "./.void/tsconfig.json"]',
    '"__TSCONFIG_INCLUDE__"':
      selectedVariant === 'void'
        ? `[
    ".fate/**/*.ts",
    ".void/**/*.d.ts",
    "db/**/*.ts",
    "middleware/**/*.ts",
    "pages/**/*.ts",
    "pages/**/*.vue",
    "routes/**/*.ts",
    "src/**/*.ts",
    "src/**/*.vue"
  ]`
        : `[
    ".fate/**/*.ts",
    ".void/**/*.d.ts",
    "pages/**/*.ts",
    "pages/**/*.vue",
    "src/**/*.ts",
    "src/**/*.vue"
  ]`,
    '/* __BUILD_CONFIG__ */': standalone
      ? 'build: {},'
      : "build: { outDir: join(root, '../dist/client') },",
    '/* __DOTENV_IMPORT__ */\n': standalone ? '' : "import dotenv from 'dotenv';\n",
    '/* __ENV_CONFIG__ */\n\n': standalone
      ? ''
      : `const root = process.cwd();
dotenv.config({
  path: join(
    root,
    '../server',
    process.env.NODE_ENV === 'development' || process.env.DEV ? '.env' : '.prod.env',
  ),
  quiet: true,
});

`,
    '/* __FATE_TRANSPORT__ */': `transport: '${config.transport}',`,
    '/* __LOCAL_CLIENT_IMPORT__ */\n': config.clientImport ? `${config.clientImport}\n` : '',
    '      /* __PARENT_DIST_FMT__ */\n': standalone ? '' : "      '../dist/',\n",
    '      /* __PARENT_DIST_LINT__ */\n': standalone ? '' : "      '../dist',\n",
    '/* __PATH_IMPORT__ */\n': standalone ? '' : "import { join } from 'node:path';\n",
    '/* __SHARED_DATA__ */\n':
      selectedVariant === 'void' ? 'const shared = useShared<SharedData>();\n' : '',
    '/* __TRANSPORT_IMPORT__ */\n': config.transportImport ? `${config.transportImport}\n` : '',
    '/* __VIEW_IMPORTS__ */': config.typeModule.startsWith('.')
      ? `${viewImport}\n${typeImport}`
      : `${typeImport}\n${viewImport}`,
    '      /* __WRANGLER_IGNORE__ */\n': standalone ? "      '.void-wrangler.jsonc',\n" : '',
  });
};

const effectDependencies = { effect: '^4.2.2', 'effect-fate': 'latest' };

const configureEffectUI = (target, variant) => {
  const root = frontendRootForVariant(target, variant);
  const shared = path.join(packageRoot, 'templates/fate/_shared');
  const local = variant === 'client-only';
  const standalone = root === target;
  const config = transportConfigs[variant];

  if (variant === 'void') {
    removeReactFrontend(root, variant);
    configureVoidServerFiles(root);
    removeIfExists(path.join(root, 'src/lib/formatLabel.tsx'));
  } else {
    if (!standalone) {
      fs.renameSync(path.join(root, 'src/lib/env.tsx'), path.join(root, 'src/env.ts'));
    }
    for (const file of [
      'pages',
      'src/ui',
      'src/lib',
      'src/user',
      'translations',
      'start.mjs',
      'void.config.ts',
    ]) {
      removeIfExists(path.join(root, file));
    }
    if (standalone) {
      fs.writeFileSync(
        path.join(root, 'void.config.ts'),
        "import { defineConfig } from 'void/config';\n\nexport default defineConfig({});\n",
      );
    }
  }
  fs.cpSync(path.join(shared, 'effect-app'), root, { recursive: true });
  fs.copyFileSync(
    path.join(shared, local ? 'effect-tasks.ts' : 'effect-feed.ts'),
    path.join(root, 'src/App.ts'),
  );

  const manifest = path.join(root, 'package.json');
  const json = readPackageJson(manifest);
  const keep = new Set([
    '@app/server',
    '@nkzw/define-env',
    '@nkzw/design',
    '@nkzw/fate-indexeddb',
    '@trpc/client',
    'graphql-sse',
    'zod',
    ...(standalone ? ['void'] : []),
    ...(variant === 'void' ? ['@nkzw/core', 'better-auth', 'drizzle-orm', 'void-fate'] : []),
  ]);
  json.dependencies = {
    ...Object.fromEntries(Object.entries(json.dependencies).filter(([name]) => keep.has(name))),
    '@nkzw/fate': 'latest',
    ...effectDependencies,
  };
  if (!standalone) {
    const { devDependencies } = readPackageJson(path.join(target, 'package.json'));
    for (const name of ['@nkzw/oxlint-config', 'dotenv']) {
      json.devDependencies[name] = devDependencies[name];
    }
  }
  removePackageEntries(json.devDependencies, reactPackageEntries);
  for (const name of Object.keys(json.scripts)) {
    if (name.startsWith('fbtee:') || name === 'start' || (!standalone && name === 'prepare:void')) {
      delete json.scripts[name];
    }
  }
  json.scripts.build = 'vp build';
  json.scripts['dev:setup'] = [
    ...(standalone ? ['vp run prepare:void'] : []),
    ...(variant === 'void' ? ['vp run db:seed'] : []),
    ...(local ? [] : ['vp run fate:generate']),
  ].join(' && ');
  writePackageJson(manifest, json);

  const plugins = [];
  if (standalone) {
    plugins.push('voidPlugin()');
  }
  if (config) {
    plugins.push(`fate({ module: '${config.fateModule}', transport: '${config.transport}' })`);
  }
  const typeImport = config ? `import type { Post } from '${config.typeModule}';\n` : '';
  const localType = config?.typeModule.startsWith('.');
  const replacements = {
    __CREATE_FATE_OPTIONS__:
      variant === 'void' ? '' : (config?.createOptions.replaceAll('\n', '\n  ') ?? ''),
    __LIVE__:
      variant === 'graphql-client'
        ? '!!import.meta.env.VITE_GRAPHQL_LIVE_URL'
        : String(variant !== 'prisma'),
    __PORT__: standalone ? '6001' : '5173',
    '  "extends": "__EXTENDS__",\n': standalone ? '' : '  "extends": "../tsconfig.json",\n',
    '/* __DOTENV_IMPORT__ */\n': standalone ? '' : "import dotenv from 'dotenv';\n",
    '/* __ENV_CONFIG__ */\n': standalone
      ? ''
      : "dotenv.config({ path: '../server/.env', quiet: true });\n\n",
    '/* __ENV_IMPORT__ */\n': standalone ? '' : "import env from './env.ts';\n",
    '/* __FATE_IMPORT__ */\n': local ? '' : "import { fate } from '@nkzw/fate/vite';\n",
    '/* __LOCAL_TYPE__ */\n': localType ? typeImport : '',
    '/* __PLUGINS__ */': plugins.join(', '),
    '/* __SERVER_TYPE__ */\n': localType ? '' : typeImport,
    '/* __TRPC_IMPORT__ */\n':
      !standalone && config.transportImport ? `${config.transportImport}\n` : '',
    '/* __VOID_IMPORT__ */\n': standalone ? "import { voidPlugin } from 'void';\n" : '',
  };
  for (const file of ['src/App.ts', 'tsconfig.json', 'vite.config.ts']) {
    replaceInFile(path.join(root, file), replacements);
  }
};

const configureEffectGuide = (target, variant) => {
  const standalone = frontendRootForVariant(target, variant) === target;
  const entry = standalone ? 'src/App.ts' : 'client/src/App.ts';
  const guide = `# Using fate with Effect UI

Start with \`${entry}\` and the [Effect guide](https://fate.technology/integrations/effect).
Keep records in fate. Use \`toAtom\` with \`observeRequest\` and \`observeView\` to render the current selection. Use \`command\` for mutations and map the result to component messages with \`Command.match\`.

Run \`vp check --fix\`, \`vp run test:all\` and \`vp run build\` to verify changes.`;
  writeAgentsGuide(target, guide);

  const file = path.join(target, 'README.md');
  const intro = `# fate with Effect UI

\`\`\`sh
vp create fate -- --template ${variant} --framework effect
\`\`\`

Open \`${entry}\` to see how [Effect UI](https://fate.technology/integrations/effect) reads from fate and sends mutations. The interface uses [Apollo](https://design.nakazawa.tech) through its CSS classes.`;
  if (variant === 'client-only') {
    fs.writeFileSync(
      file,
      `${intro}

Run \`vp run dev:setup\` and \`vp run dev\`. Add a task, check it off and reload. The task list is saved in IndexedDB in this browser. The schema and mutations live in \`src/state.ts\`.

Run \`vp run build\` to build the app. Deploy with \`vp exec void deploy --platform cloudflare\`.
`,
    );
    return;
  }

  const heading = variant === 'graphql-client' ? '## Connect Your Server' : '## Initial Setup';
  const original = fs.readFileSync(file, 'utf8');
  const setup = original
    .slice(original.indexOf(heading))
    .split('## Translations')[0]
    .replace('runs fbtee setup, and ', 'and ')
    .replace('seed data, translations, and', 'seed data, and')
    .replace('Generate the _fate_ client:', 'Prepare Void and generate the _fate_ client:')
    .replace('\nvp run fate:generate\n', '\nvp run dev:setup\n')
    .replace(', fbtee setup,', ',')
    .trim();
  fs.writeFileSync(
    file,
    `${intro}

Click Like on a post. The mutation returns the updated post, and the count changes when fate updates the cached record. Click Next page to load the next ten posts.
${!standalone ? '\nServe the built client from `client/dist/`.\n' : ''}
${setup}
`,
  );
};

const configureEffectServer = (targetPath) => {
  const server = path.join(targetPath, 'server');
  const manifest = path.join(server, 'package.json');
  const json = readPackageJson(manifest);
  Object.assign(json.dependencies, effectDependencies);
  writePackageJson(manifest, json);
  fs.copyFileSync(
    path.join(packageRoot, 'templates/fate/_shared/effect-server/handler.ts'),
    path.join(server, 'src/fate/handler.ts'),
  );
  const readme = path.join(targetPath, 'README.md');
  fs.writeFileSync(
    readme,
    fs
      .readFileSync(readme, 'utf8')
      .replaceAll('--template http', '--template effect')
      .replace(
        '## Initial Setup',
        'In `server/src/fate/handler.ts`, `fateRoutes` mounts `/fate` and `/fate/live` on an Effect HTTP router. Hono handles CORS and Better Auth.\n\n## Initial Setup',
      ),
  );
};

const addDesignGuide = (target, framework) => {
  const usage =
    framework === 'react'
      ? 'Import components from `@nkzw/design`. Use `action` for async buttons and keep fate mutations in the app.'
      : 'Use `@nkzw/design/apollo.css` with semantic HTML and Apollo classes such as `nkzw-button`, `nkzw-input` and `nkzw-panel`.';
  const guide = `## Design

Use [Apollo](https://design.nakazawa.tech/components) for controls and layout. ${usage} Keep the system appearance and configure accents, corners and density once at the app root. Use the shared tokens for app-specific styles.`;
  const file = path.join(target, 'AGENTS.md');
  const agents = fs.readFileSync(file, 'utf8');
  const marker = '<!--VITE PLUS START-->';
  fs.writeFileSync(
    file,
    agents.includes(marker)
      ? agents.replace(marker, `${guide}\n\n${marker}`)
      : `${agents.trimEnd()}\n\n${guide}\n`,
  );
};

const runCommand = (command, args, cwd) => {
  const result = spawnSync(command, args, {
    cwd,
    shell: process.platform === 'win32',
    stdio: 'inherit',
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`Command failed: ${[command, ...args].join(' ')}`);
  }
};

const setupProject = (targetPath, selectedVariant) => {
  runCommand('vp', ['install'], targetPath);

  const frontendRoot = frontendRootForVariant(targetPath, selectedVariant);
  const { scripts } = readPackageJson(path.join(frontendRoot, 'package.json'));
  if (scripts?.['fbtee:all']) {
    runCommand('vp', ['run', 'fbtee:all'], frontendRoot);
  }

  if (selectedVariant === 'graphql' || selectedVariant === 'prisma') {
    runCommand('vp', ['run', '--filter', '@app/server', 'dev:setup'], targetPath);
  }
  if (scripts?.['prepare:void']) {
    runCommand('vp', ['run', 'prepare:void'], frontendRoot);
  }
  if (selectedVariant !== 'client-only') {
    runCommand('vp', ['run', 'fate:generate'], targetPath);
  }
};

const printReadme = (targetPath) => {
  const readmePath = path.join(targetPath, 'README.md');
  if (!fs.existsSync(readmePath)) {
    return;
  }

  process.stdout.write(`\nNext steps are in README.md. Follow these instructions:\n\n`);
  process.stdout.write(fs.readFileSync(readmePath, 'utf8'));
  process.stdout.write('\n');
};

const packageRoot = path.resolve(import.meta.dirname, '..');

const resolveTemplateRoot = (template) => {
  const templateRoot = path.resolve(packageRoot, 'templates', 'fate', template);
  if (!fs.existsSync(templateRoot)) {
    throw new Error(`Template '${template}' could not be found.`);
  }

  return templateRoot;
};

const main = async () => {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }

  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  if (interactive) {
    intro('create-fate');
  }

  const selectedVariant = options.variant ?? (interactive ? await promptForVariant() : 'void');
  if (!selectedVariant || !variants[selectedVariant]) {
    throw new Error(
      `Unknown template '${selectedVariant}'. Expected one of: ${Object.keys(variants).join(', ')}.`,
    );
  }
  const selectedFramework =
    options.framework ?? (interactive ? await promptForFramework() : 'react');
  if (!selectedFramework || !frontendFrameworks[selectedFramework]) {
    throw new Error(
      `Unknown framework '${selectedFramework}'. Expected one of: ${Object.keys(frontendFrameworks).join(', ')}.`,
    );
  }

  const targetDir = validateTargetDir(
    options.targetDir ?? (interactive ? await promptForTargetDir() : 'my-app'),
  );
  const targetPath = path.resolve(process.cwd(), targetDir);
  if (fs.existsSync(targetPath) && fs.readdirSync(targetPath).length > 0) {
    throw new Error(`Target directory '${targetDir}' is not empty.`);
  }

  const base = variants[selectedVariant].template;
  const templateRoot = resolveTemplateRoot(base);
  fs.mkdirSync(targetPath, { recursive: true });
  fs.cpSync(templateRoot, targetPath, { recursive: true });
  if (fs.existsSync(path.join(targetPath, 'server'))) {
    fs.copyFileSync(
      path.resolve(packageRoot, 'templates', 'fate', '_shared', 'local-seed.ts'),
      path.join(targetPath, 'server', 'src', 'lib', 'local-seed.ts'),
    );
  }
  if (selectedVariant === 'graphql') {
    fs.copyFileSync(
      path.resolve(packageRoot, 'templates', 'fate', 'void', 'seedData.ts'),
      path.join(targetPath, 'seedData.ts'),
    );
  }
  if (selectedFramework === 'vue') {
    if (selectedVariant === 'client-only') {
      configureClientOnlyVue(targetPath);
    } else {
      configureVueTemplate(targetPath, base);
    }
  }
  if (selectedFramework === 'effect') {
    configureEffectUI(targetPath, base);
    configureEffectGuide(targetPath, base);
  }
  const frontendRoot = frontendRootForVariant(targetPath, base);
  const shared = path.join(packageRoot, 'templates/fate/_shared');
  fs.cpSync(path.join(shared, 'public'), path.join(frontendRoot, 'public'), { recursive: true });
  for (const asset of ['theme.css', 'ribbon.svg']) {
    fs.copyFileSync(path.join(shared, asset), path.join(frontendRoot, 'src', asset));
  }
  const usesFeed =
    selectedFramework === 'vue' || (selectedFramework === 'react' && base !== 'graphql-client');
  if (base !== 'client-only' && usesFeed) {
    fs.copyFileSync(path.join(shared, 'feed.css'), path.join(frontendRoot, 'src/feed.css'));
  }
  addDesignGuide(targetPath, selectedFramework);
  restoreTemplateFileNames(targetPath);
  if (selectedFramework === 'vue') {
    configureVueReadme(targetPath, base);
  }
  if (selectedVariant === 'effect') {
    configureEffectServer(targetPath);
  }
  createServerEnv(
    selectedVariant === 'void' ? targetPath : path.join(targetPath, 'server'),
    selectedVariant,
  );
  const fateDependencyVersions = await resolveFateDependencyVersions(targetPath);
  updatePackageJsonFiles(
    targetPath,
    targetPath,
    normalizePackageName(path.basename(targetDir)),
    fateDependencyVersions,
  );

  if (options.setup) {
    setupProject(targetPath, selectedVariant);
  }

  const message = `Created ${frontendFrameworks[selectedFramework].label} ${variants[selectedVariant].label} fate app in ${targetDir}`;
  if (interactive) {
    outro(message);
  } else {
    process.stdout.write(`${message}\n`);
  }

  printReadme(targetPath);
};

try {
  await main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

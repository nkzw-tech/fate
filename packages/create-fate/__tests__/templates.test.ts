import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseEnv, promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test';

const execFileAsync = promisify(execFile);
const packageRoot = dirname(import.meta.dirname);
const builtinModules = new Set(['node:fs', 'node:path', 'node:url']);

const findViteConfigs = (dir: string): Array<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      return findViteConfigs(entryPath);
    }

    return entry.name === 'vite.config.ts' ? [entryPath] : [];
  });

const templateNames = () =>
  readdirSync(join(packageRoot, 'templates/fate'), { withFileTypes: true })
    .filter((template) => template.isDirectory() && !template.name.startsWith('_'))
    .map((template) => template.name);

const getPackageName = (specifier: string): string => {
  if (!specifier.startsWith('@')) {
    return specifier.split('/')[0]!;
  }

  return specifier.split('/').slice(0, 2).join('/');
};

const getViteConfigImports = (source: string): Array<string> =>
  Array.from(source.matchAll(/import\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"]/g), ([, specifier]) =>
    getPackageName(specifier!),
  ).filter((specifier) => !specifier.startsWith('.') && !builtinModules.has(specifier));

const readDependencies = (dir: string) =>
  (
    JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    }
  ).dependencies;

function checkApollo(target: string, client: string, framework: string) {
  const manifest = JSON.parse(readFileSync(join(client, 'package.json'), 'utf8'));
  expect(manifest.dependencies['@nkzw/design']).toBe(
    readDependencies(join(packageRoot, '../../example/void'))['@nkzw/design'],
  );
  if (framework === 'react' && existsSync(join(client, 'src/ui/CommentCard.tsx'))) {
    expect(manifest.dependencies['@nkzw/design-editor']).toBe(
      manifest.dependencies['@nkzw/design'],
    );
  } else {
    expect(manifest.dependencies).not.toHaveProperty('@nkzw/design-editor');
  }
  expect(manifest.devDependencies).not.toHaveProperty('@tailwindcss/vite');
  expect(readFileSync(join(target, 'AGENTS.md'), 'utf8')).toContain('@nkzw/design');
  const layout =
    framework === 'effect'
      ? 'index.html'
      : framework === 'vue'
        ? 'pages/layout.vue'
        : 'pages/layout.tsx';
  const source = readFileSync(join(client, layout), 'utf8');
  expect(source).toContain('data-nkzw="auto"');
  expect(source).not.toContain('data-nkzw-shape');
  const header = join(client, 'src/ui', framework === 'vue' ? 'Header.vue' : 'Header.tsx');
  expect(source + (existsSync(header) ? readFileSync(header, 'utf8') : '')).toContain(
    '/fate-logo.svg',
  );
  for (const asset of ['fate-logo.svg', 'icon.svg']) {
    expect(existsSync(join(client, 'public', asset))).toBe(true);
  }
  const src = join(client, 'src');
  const styles = readdirSync(src).filter((file) => file.endsWith('.css'));
  for (const file of [layout, ...styles.map((name) => join('src', name))]) {
    const contents = readFileSync(join(client, file), 'utf8');
    for (const [, asset] of contents.matchAll(/['"](\.\.?\/[^'"]+\.(?:css|svg))['"]/g)) {
      expect(existsSync(join(client, dirname(file), asset!)), `${file} references ${asset}`).toBe(
        true,
      );
    }
  }
  if (framework === 'react') {
    expect(source).toContain("from '@nkzw/design'");
    expect(source).toContain('@nkzw/design/apollo.css');
    expect(existsSync(join(client, 'src/ui/Button.tsx'))).toBe(false);
  } else {
    const css = join(client, 'src/App.css');
    expect(source + (existsSync(css) ? readFileSync(css, 'utf8') : '')).toContain(
      '@nkzw/design/apollo.css',
    );
  }
}

describe.concurrent('create-fate templates', () => {
  const registryVersions = new Map([
    ['@nkzw/fate', '1.2.3'],
    ['@nkzw/fate-indexeddb', '1.2.4'],
    ['effect-fate', '5.6.7'],
    ['react-fate', '2.3.4'],
    ['void-fate', '3.4.5'],
    ['vue-fate', '4.5.6'],
  ]);
  const registry = createServer((request, response) => {
    const packageName = decodeURIComponent(request.url!.slice(1));
    const version = registryVersions.get(packageName);
    response.writeHead(version ? 200 : 404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(version ? { 'dist-tags': { latest: version } } : {}));
  });
  let registryURL: string;

  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      registry.once('error', reject);
      registry.listen(0, '127.0.0.1', resolve);
    });
    const address = registry.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected the test registry to listen on a TCP port.');
    }
    registryURL = `http://127.0.0.1:${address.port}/`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      registry.close((error) => (error ? reject(error) : resolve()));
    });
  });

  test('do not resolve workspace-only source exports', () => {
    const viteConfigs = findViteConfigs(join(packageRoot, 'templates/fate')).filter(
      (configPath) => !configPath.includes('/_shared/'),
    );

    expect(viteConfigs.length).toBeGreaterThan(0);

    for (const viteConfigPath of viteConfigs) {
      expect(readFileSync(viteConfigPath, 'utf8')).not.toContain('@nkzw/source');
    }
  });

  test('declare packages imported by root vite configs', ({ expect }) => {
    for (const templateName of templateNames()) {
      const templateRoot = join(packageRoot, 'templates/fate', templateName);
      const packageJson = JSON.parse(readFileSync(join(templateRoot, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const dependencies = {
        ...packageJson.dependencies,
        ...packageJson.devDependencies,
      };

      for (const specifier of getViteConfigImports(
        readFileSync(join(templateRoot, 'vite.config.ts'), 'utf8'),
      )) {
        expect
          .soft(dependencies, `${templateName} is missing ${specifier}`)
          .toHaveProperty(specifier);
      }
    }
  });

  test('keeps generated client modules out of dependency optimization', () => {
    const voidViteConfig = readFileSync(
      join(packageRoot, 'templates/fate/void/vite.config.ts'),
      'utf8',
    );

    expect(voidViteConfig).toContain("'@nkzw/fate/client'");
    expect(voidViteConfig).toContain("'react-fate/client'");
    expect(voidViteConfig).toContain("'void-fate/react'");
    expect(voidViteConfig).not.toContain('include:');
    expect(voidViteConfig).not.toContain("dedupe: ['react', 'react-dom']");
  });

  test('ships a gitignore for the Void template', () => {
    const voidGitignore = readFileSync(join(packageRoot, 'templates/fate/void/_gitignore'), 'utf8');

    expect(voidGitignore).toContain('node_modules/');
    expect(voidGitignore).toContain('.fate/');
    expect(voidGitignore).toContain('.void/');
  });

  test.each(
    templateNames().flatMap((template) =>
      ['react', 'vue'].map((framework) => [template, framework]),
    ),
  )('enables typed routes in a new %s %s app', async (template, framework) => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'create-fate-typed-routes-'));
    try {
      const target = join(tempRoot, 'app');
      await execFileAsync(
        process.execPath,
        [
          join(packageRoot, 'bin/create-fate.mjs'),
          target,
          '--template',
          template,
          '--framework',
          framework,
          '--no-setup',
        ],
        { env: { ...process.env, npm_config_registry: registryURL } },
      );

      await execFileAsync('git', ['init', '--quiet', target]);
      if (template === 'void') {
        expect(readFileSync(join(target, 'env.ts'), 'utf8')).toContain('FATE_RECEIPT_KEY');
        expect(existsSync(join(target, '.env.example'))).toBe(false);
        if (framework === 'react') {
          expect(readFileSync(join(target, 'vite.config.ts'), 'utf8')).toContain(
            "'@nkzw/fate/server/drizzle'",
          );
        }
      } else if (!existsSync(join(target, 'server'))) {
        expect(existsSync(join(target, '.env'))).toBe(false);
      }
      const localFiles = ['.env', '.env.local', 'client/.env.production.local', 'server/.env'];
      const { stdout } = await execFileAsync('git', [
        '-C',
        target,
        'check-ignore',
        ...localFiles,
        '.env.example',
        'server/.env.example',
      ]);
      expect(stdout.trim().split('\n')).toEqual(localFiles);

      if (existsSync(join(target, 'server')) || template === 'void') {
        const adapter = template === 'http' || template === 'drizzle' ? 'drizzle' : 'prisma';
        const seedData =
          template === 'void' || template === 'graphql'
            ? join(target, 'seedData.ts')
            : join(target, 'server/src', adapter, 'seedData.ts');
        expect(readFileSync(seedData, 'utf8')).not.toContain("role: 'admin'");
        if (template !== 'void') {
          const seed = readFileSync(join(target, 'server/src', adapter, 'seed.tsx'), 'utf8');
          expect(seed).toContain("import '../lib/local-seed.ts'");
          expect(existsSync(join(target, 'server/src/lib/local-seed.ts'))).toBe(true);
        }
      }

      const frontend = existsSync(join(target, 'client')) ? join(target, 'client') : target;
      expect(readFileSync(join(frontend, 'void.config.ts'), 'utf8')).toContain('typedRoutes: true');
      expect(existsSync(join(frontend, 'void.json'))).toBe(false);
      const tsconfig = JSON.parse(readFileSync(join(frontend, 'tsconfig.json'), 'utf8'));
      expect([tsconfig.extends].flat()).toContain('./.void/tsconfig.json');
      const { dependencies, scripts } = JSON.parse(
        readFileSync(join(frontend, 'package.json'), 'utf8'),
      );
      checkApollo(target, frontend, framework);
      expect(scripts['dev:setup']).toContain('prepare:void');
      expect(dependencies.void).toMatch(/^\d+\.\d+\.\d+$/);
      expect(dependencies.void).toBe(
        JSON.parse(readFileSync(join(packageRoot, '../../example/void/package.json'), 'utf8'))
          .dependencies.void,
      );
      expect(dependencies[`@void/${framework}`]).toBe(dependencies.void);
      if (existsSync(join(frontend, 'pages/post'))) {
        const page = readFileSync(
          join(frontend, `pages/post/[id].${framework === 'react' ? 'tsx' : 'vue'}`),
          'utf8',
        );
        expect(page).toContain("useParams<'/post/[id]'>()");
      }
    } finally {
      rmSync(tempRoot, { force: true, recursive: true });
    }
  });

  test('generates independent private development secrets for each server', async () => {
    const root = mkdtempSync(join(tmpdir(), 'create-fate-auth-'));
    const secrets = new Set<string>();
    try {
      const templates = ['http', 'http', 'drizzle', 'graphql', 'prisma', 'void'];
      for (const [index, template] of templates.entries()) {
        const target = join(root, String(index));
        const { stderr, stdout } = await execFileAsync(
          process.execPath,
          [join(packageRoot, 'bin/create-fate.mjs'), target, '--template', template, '--no-setup'],
          { env: { ...process.env, npm_config_registry: registryURL } },
        );
        const env = join(target, template === 'void' ? '.env' : 'server/.env');
        const values = parseEnv(readFileSync(env, 'utf8'));
        const keys = ['FATE_RECEIPT_KEY'];
        if (template !== 'void') {
          keys.push('BETTER_AUTH_SECRET');
          const example = parseEnv(readFileSync(`${env}.example`, 'utf8'));
          for (const key of keys) {
            expect(example[key]).toBe('');
          }
        }
        for (const key of keys) {
          const secret = values[key]!;
          expect(Buffer.from(secret, 'base64').length).toBe(32);
          expect(secrets.has(secret)).toBe(false);
          expect((stdout + stderr).includes(secret)).toBe(false);
          secrets.add(secret);
        }
      }

      const server = join(root, '0/server');
      const original = readFileSync(join(server, '.env'), 'utf8');
      await execFileAsync(process.execPath, [
        join(packageRoot, 'bin/create-server-env.mjs'),
        server,
      ]);
      expect(readFileSync(join(server, '.env'), 'utf8') === original).toBe(true);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test('only seeds local development databases', async () => {
    const guard = join(packageRoot, 'templates/fate/_shared/local-seed.ts');
    const check = (database: string, mode = 'development') =>
      execFileAsync(process.execPath, [guard], {
        env: { ...process.env, DATABASE_URL: database, NODE_ENV: mode },
      });
    const local = 'postgresql://localhost:5432/fate';
    await check(local);
    await expect(check(local, 'production')).rejects.toThrow('local development');
    await expect(check('postgresql://db.example.com/fate')).rejects.toThrow('local development');
    await expect(check(local + '?host=db.example.com')).rejects.toThrow('local development');
  });

  test('Void migrations preserve existing data without installing demo accounts', () => {
    const migrationsRoot = join(packageRoot, 'templates/fate/void/db/migrations');
    const journal = JSON.parse(
      readFileSync(join(migrationsRoot, 'meta/_journal.json'), 'utf8'),
    ) as { entries: Array<{ idx: number; tag: string }> };
    const database = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: false });

    try {
      database.exec('PRAGMA foreign_keys = ON');
      const data = () =>
        ['user', 'account', 'Post', 'Comment'].map((table) =>
          database.prepare(`SELECT id FROM "${table}" ORDER BY id`).all(),
        );

      for (const [index, { idx, tag }] of journal.entries.entries()) {
        expect(idx).toBe(index);
        database.exec(readFileSync(join(migrationsRoot, `${tag}.sql`), 'utf8'));
        if (index === 0) {
          expect(data()).toEqual([[], [], [], []]);
          database.exec(`
            INSERT INTO user (id, email, name) VALUES ('u', 'test@example.com', 'Test');
            INSERT INTO account (id, accountId, providerId, userId, issuer)
              VALUES ('a', 'u', 'credential', 'u', 'local');
            INSERT INTO Post (id, authorId, content, title) VALUES ('p', 'u', 'body', 'title');
            INSERT INTO Comment (id, postId, content) VALUES ('c', 'p', 'comment');
          `);
        }
      }
      expect(data()).toEqual(['u', 'a', 'p', 'c'].map((id) => [{ id }]));
      expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(database.prepare('SELECT impersonatedBy FROM session').all()).toEqual([]);
      expect(
        database
          .prepare(
            'SELECT id, identifier, value, expiresAt, createdAt, updatedAt FROM verification',
          )
          .all(),
      ).toEqual([]);
      database.exec(`
        INSERT INTO account (id, accountId, providerId, userId, createdAt, updatedAt)
        SELECT 'new-account', id, 'credential', id, unixepoch(), unixepoch()
        FROM user LIMIT 1;
      `);
      expect(database.prepare("SELECT id FROM account WHERE id = 'new-account'").get()).toEqual({
        id: 'new-account',
      });
    } finally {
      database.close();
    }
  });

  test('ships a GraphQL client template for existing servers', () => {
    const templateRoot = join(packageRoot, 'templates/fate/graphql-client');
    const readme = readFileSync(join(templateRoot, 'README.md'), 'utf8');
    const viteConfig = readFileSync(join(templateRoot, 'vite.config.ts'), 'utf8');
    const fateManifest = readFileSync(join(templateRoot, 'src/fate/graphql.ts'), 'utf8');
    const packageJson = readFileSync(join(templateRoot, 'package.json'), 'utf8');

    expect(readme).toContain('existing GraphQL server');
    expect(viteConfig).toContain("module: './src/fate/graphql.ts'");
    expect(viteConfig).toContain("transport: 'graphql'");
    expect(fateManifest).toContain("import schema from './schema.graphql?raw'");
    expect(fateManifest).toContain('GraphQLEntities');
    expect(fateManifest).not.toContain('dataView');
    expect(readFileSync(join(templateRoot, 'src/fate/schema.graphql'), 'utf8')).toContain(
      'type Query',
    );
    expect(fateManifest).toContain('export const fateGraphQL');
    expect(packageJson).not.toContain('@app/server');
  });

  test('generates GraphQL contracts from the full template server schema', () => {
    const templateRoot = join(packageRoot, 'templates/fate/graphql');
    const mapping = readFileSync(join(templateRoot, 'client/src/fate/graphql.ts'), 'utf8');
    expect(mapping).toContain("import schema from '@app/server/src/graphql/schema.graphql?raw'");
    expect(mapping).toContain("GraphQLEntities['Post']");
    expect(mapping).not.toContain('graphqlMutation');
    expect(readFileSync(join(templateRoot, 'server/src/graphql/fate.ts'), 'utf8')).not.toContain(
      'fateGraphQL',
    );
    expect(readFileSync(join(templateRoot, 'server/src/graphql/views.ts'), 'utf8')).not.toContain(
      'Entity<',
    );
  });

  test.each(['react', 'vue'])(
    'generates a GraphQL %s client with the Void environment schema',
    async (framework) => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'create-fate-graphql-env-'));
      try {
        const target = join(tempRoot, 'app');
        await execFileAsync(
          process.execPath,
          [
            join(packageRoot, 'bin/create-fate.mjs'),
            target,
            '--template',
            'graphql-client',
            '--framework',
            framework,
            '--no-setup',
          ],
          {
            cwd: tempRoot,
            encoding: 'utf8',
            env: { ...process.env, npm_config_registry: registryURL },
            timeout: 30_000,
          },
        );

        expect(existsSync(join(target, '.env.example'))).toBe(false);
        expect(readFileSync(join(target, 'env.ts'), 'utf8')).toBe(
          readFileSync(join(packageRoot, 'templates/fate/graphql-client/env.ts'), 'utf8'),
        );
        expect(readFileSync(join(target, '.gitignore'), 'utf8')).toContain('.env');
        expect(readFileSync(join(target, 'vite.config.ts'), 'utf8')).not.toContain('dotenv');
      } finally {
        rmSync(tempRoot, { force: true, recursive: true });
      }
    },
    30_000,
  );

  test.each(templateNames())('points React agents to bundled docs for %s', async (templateName) => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'create-fate-react-docs-'));
    try {
      const target = join(tempRoot, 'app');
      await execFileAsync(
        process.execPath,
        [
          join(packageRoot, 'bin/create-fate.mjs'),
          target,
          '--template',
          templateName,
          '--no-setup',
        ],
        {
          cwd: tempRoot,
          encoding: 'utf8',
          env: { ...process.env, npm_config_registry: registryURL },
          timeout: 30_000,
        },
      );

      const docsDir = ['client-only', 'graphql-client', 'void'].includes(templateName)
        ? 'node_modules/react-fate/docs/'
        : 'client/node_modules/react-fate/docs/';
      const agents = readFileSync(join(target, 'AGENTS.md'), 'utf8');
      expect(agents).toContain(`\`${docsDir}\``);
      expect(agents).toContain('`index.md`');
      expect(agents).not.toContain('react-fate/README.md');
    } finally {
      rmSync(tempRoot, { force: true, recursive: true });
    }
  });

  test.each([
    ...[...templateNames(), 'effect'].map((template) => [template, 'effect'] as const),
    ['effect', 'react'] as const,
    ['effect', 'vue'] as const,
  ])('scaffolds %s with %s independently', async (template, framework) => {
    const target = mkdtempSync(join(tmpdir(), 'create-fate-effect-'));
    try {
      await execFileAsync(
        process.execPath,
        [
          join(packageRoot, 'bin/create-fate.mjs'),
          target,
          '--template',
          template,
          '--framework',
          framework,
          '--no-setup',
        ],
        { env: { ...process.env, npm_config_registry: registryURL } },
      );
      const client = existsSync(join(target, 'client')) ? join(target, 'client') : target;
      const deps = readDependencies(client);
      checkApollo(target, client, framework);
      if (framework === 'effect') {
        expect(deps['effect-fate']).toBe('^5.6.7');
        expect(deps['@nkzw/fate']).toBe('^1.2.3');
        expect(deps.effect).toBeDefined();
        expect(deps).not.toHaveProperty('react');
        expect(deps).not.toHaveProperty('vue');
        expect(existsSync(join(client, 'pages'))).toBe(false);
        const app = readFileSync(join(client, 'src/App.ts'), 'utf8');
        expect(app).toContain('Html.component(');
        expect(app).toContain('toAtom(');
        expect(app).toContain('command(');
        expect(app).toContain('Atom.get(');
        expect(app).toContain('Command.match(');
        const command = template === 'client-only' ? 'SaveTask' : 'LikePost';
        expect(app).toContain(`export const commands = ${command}.layer;`);
        expect(app).not.toMatch(/__[A-Z_]+__/);
        expect(readFileSync(join(client, 'vite.config.ts'), 'utf8')).not.toMatch(/__[A-Z_]+__/);
        expect(app.includes('createFateClient(')).toBe(template !== 'client-only');
        expect(app.includes('httpBatchLink(')).toBe(['prisma', 'drizzle'].includes(template));
        expect(readFileSync(join(target, 'AGENTS.md'), 'utf8')).toContain('`command`');
        expect(readFileSync(join(target, 'README.md'), 'utf8')).not.toMatch(/React|fbtee/);
      } else {
        expect(deps[`${framework}-fate`]).toBeDefined();
        expect(deps).not.toHaveProperty('effect-fate');
      }
      if (client !== target) {
        const server = join(target, 'server');
        if (template === 'effect') {
          expect(readDependencies(server)['effect-fate']).toBe('^5.6.7');
          expect(readFileSync(join(server, 'src/fate/handler.ts'), 'utf8')).toContain(
            'HttpRouter.toWebHandler(fateRoutes(fateServer)',
          );
          expect(existsSync(join(server, '.env'))).toBe(true);
          expect(readFileSync(join(target, 'README.md'), 'utf8')).toContain('--template effect');
        } else {
          expect(readDependencies(server)).not.toHaveProperty('effect-fate');
        }
      }
    } finally {
      rmSync(target, { force: true, recursive: true });
    }
  });

  test('generates Vue projects for every backend template', async ({ expect }) => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'create-fate-vue-'));
    try {
      for (const templateName of templateNames().filter((name) => name !== 'client-only')) {
        const target = join(tempRoot, templateName);
        await execFileAsync(
          process.execPath,
          [
            join(packageRoot, 'bin/create-fate.mjs'),
            target,
            '--template',
            templateName,
            '--framework',
            'vue',
            '--no-setup',
          ],
          {
            cwd: tempRoot,
            encoding: 'utf8',
            env: { ...process.env, npm_config_registry: registryURL },
            timeout: 30_000,
          },
        );

        const appRoot =
          templateName === 'void' || templateName === 'graphql-client'
            ? target
            : join(target, 'client');
        const packageJson = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')) as {
          dependencies?: Record<string, string>;
          description?: string;
          devDependencies?: Record<string, string>;
          engines?: Record<string, string>;
          packageManager?: string;
          scripts?: Record<string, string>;
        };
        const dependencies = {
          ...packageJson.dependencies,
          ...packageJson.devDependencies,
        };
        const rootPackageJson = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')) as {
          dependencies?: Record<string, string>;
          description?: string;
          devDependencies?: Record<string, string>;
        };
        const rootDependencies = {
          ...rootPackageJson.dependencies,
          ...rootPackageJson.devDependencies,
        };
        const viteConfig = readFileSync(join(appRoot, 'vite.config.ts'), 'utf8');
        const layout = readFileSync(join(appRoot, 'pages/layout.vue'), 'utf8');
        const agents = readFileSync(join(target, 'AGENTS.md'), 'utf8');
        const readme = readFileSync(join(target, 'README.md'), 'utf8');

        expect
          .soft(packageJson.description, templateName)
          .toBe('A modern data client for the web.');
        expect
          .soft(rootPackageJson.description, templateName)
          .toBe('A modern data client for the web.');
        expect.soft(dependencies, templateName).toHaveProperty('vue');
        expect.soft(dependencies['vue-fate'], templateName).toBe('^4.5.6');
        expect.soft(dependencies, templateName).toHaveProperty('@void/vue');
        expect.soft(dependencies, templateName).not.toHaveProperty('react');
        expect.soft(dependencies, templateName).not.toHaveProperty('react-dom');
        expect.soft(dependencies, templateName).not.toHaveProperty('react-fate');
        expect.soft(dependencies, templateName).not.toHaveProperty('@void/react');
        expect.soft(dependencies, templateName).not.toHaveProperty('@nkzw/stack');
        expect.soft(dependencies, templateName).not.toHaveProperty('@rolldown/plugin-babel');
        expect.soft(dependencies, templateName).not.toHaveProperty('fbtee');
        expect.soft(JSON.stringify(packageJson.scripts), templateName).not.toContain('fbtee');
        expect
          .soft(existsSync(join(appRoot, 'src/lib/LocaleContext.tsx')), templateName)
          .toBe(false);
        if (templateName === 'void') {
          expect.soft(dependencies['void-fate'], templateName).toBe('^3.4.5');
          expect.soft(packageJson.scripts?.['dev:setup'], templateName).toContain('db:seed');
        }
        expect.soft(dependencies, templateName).not.toHaveProperty('@nkzw/fbtee-compiler');
        expect.soft(dependencies, templateName).not.toHaveProperty('@nkzw/vite-plugin-fbtee');
        expect.soft(dependencies, templateName).not.toHaveProperty('oxc-transform-react');
        expect
          .soft(rootDependencies, templateName)
          .not.toHaveProperty('babel-plugin-react-compiler');
        expect.soft(rootDependencies, templateName).not.toHaveProperty('eslint-plugin-react-hooks');
        expect.soft(viteConfig, templateName).toContain("from 'vue-fate/vite'");
        expect.soft(viteConfig, templateName).toContain("from '@void/vue/plugin'");
        expect.soft(viteConfig, templateName).not.toContain(';;');
        expect.soft(layout, templateName).not.toContain(';;');
        expect.soft(layout, templateName).not.toContain('\n;\n');
        expect.soft(readme, templateName).toContain(`--template ${templateName} --framework vue`);
        expect.soft(readme, templateName).toContain('Vue');
        expect.soft(readme, templateName).not.toContain('react-fate');
        expect.soft(readme, templateName).not.toContain('React Compiler');
        expect.soft(agents, templateName).toContain('Vue applications');
        expect.soft(agents, templateName).toContain('vue-fate');
        const docsDir =
          templateName === 'void' || templateName === 'graphql-client'
            ? 'node_modules/vue-fate/docs/'
            : 'client/node_modules/vue-fate/docs/';
        expect.soft(agents, templateName).toContain(`\`${docsDir}\``);
        expect.soft(agents, templateName).toContain('`index.md`');
        expect.soft(agents, templateName).toContain('`guide/vue.md`');
        expect.soft(agents, templateName).not.toContain('vue-fate/README.md');
        expect.soft(agents, templateName).not.toContain('React applications');
        expect.soft(agents, templateName).not.toContain('React Actions');
        expect.soft(agents, templateName).not.toContain('Async React');
        expect.soft(agents, templateName).not.toContain('react-fate');
        expect
          .soft(readFileSync(join(appRoot, 'pages/index.vue'), 'utf8'), templateName)
          .toContain('useRequest');

        expect(() => readFileSync(join(appRoot, 'pages/index.tsx'), 'utf8')).toThrow();

        if (templateName === 'void') {
          const seedData = readFileSync(join(target, 'seedData.ts'), 'utf8');
          expect
            .soft(readFileSync(join(target, 'src/fate/server.ts'), 'utf8'))
            .toContain('createFateServer');
          expect
            .soft(readFileSync(join(target, 'src/fate/context.ts'), 'utf8'))
            .toContain('../user/SessionUser.ts');
          expect
            .soft(readFileSync(join(target, 'src/fate/context.ts'), 'utf8'))
            .not.toContain('../user/SessionUser.tsx');
          expect.soft(seedData).toContain('Vue Integration');
          expect.soft(seedData).toContain('vue-fate');
          expect.soft(seedData).not.toContain('React');
          expect.soft(seedData).not.toContain('react-fate');
        }

        if (templateName === 'graphql') {
          expect(readFileSync(join(appRoot, 'src/fate/graphql.ts'), 'utf8')).toContain(
            "import schema from '@app/server/src/graphql/schema.graphql?raw'",
          );
          expect(readFileSync(join(appRoot, 'src/fateViews.ts'), 'utf8')).toContain(
            "from './fate/graphql.ts'",
          );
        }

        if (templateName === 'graphql-client') {
          expect.soft(dependencies['@nkzw/fate'], templateName).toBe('^1.2.3');
          expect.soft(packageJson.scripts, templateName).toHaveProperty('test:all');
          expect.soft(packageJson.engines, templateName).toHaveProperty('node');
          expect.soft(packageJson.packageManager, templateName).toBeTruthy();
          expect
            .soft(readFileSync(join(target, 'src/fate/graphql.ts'), 'utf8'), templateName)
            .toContain('fateGraphQL');
        }
      }
    } finally {
      rmSync(tempRoot, { force: true, recursive: true });
    }
  }, 180_000);

  test.each(['http', 'void'])(
    'uses React as the default UI framework for %s',
    async (template) => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'create-fate-default-'));
      try {
        const target = join(tempRoot, 'app');
        await execFileAsync(
          process.execPath,
          [
            join(packageRoot, 'bin/create-fate.mjs'),
            target,
            ...(template === 'void' ? [] : ['--template', template]),
            '--no-setup',
          ],
          {
            cwd: tempRoot,
            encoding: 'utf8',
            env: { ...process.env, npm_config_registry: registryURL },
            timeout: 30_000,
          },
        );

        const appRoot = template === 'void' ? target : join(target, 'client');
        const packageJson = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')) as {
          dependencies?: Record<string, string>;
        };

        expect(packageJson.dependencies).toHaveProperty('react');
        expect(packageJson.dependencies?.['react-fate']).toBe('^2.3.4');
        expect(packageJson.dependencies).not.toHaveProperty('vue');
        expect(packageJson.dependencies).not.toHaveProperty('vue-fate');
        if (template === 'void') {
          expect(packageJson.dependencies?.['void-fate']).toBe('^3.4.5');
          expect(readFileSync(join(appRoot, 'vite.config.ts'), 'utf8')).toContain(
            "transport: 'void'",
          );
        }
      } finally {
        rmSync(tempRoot, { force: true, recursive: true });
      }
    },
    30_000,
  );

  test.each(['react', 'vue'])(
    'generates a static client-only %s starter with IndexedDB',
    async (framework) => {
      const tempRoot = mkdtempSync(join(tmpdir(), 'create-fate-client-only-'));
      try {
        const target = join(tempRoot, 'app');
        await execFileAsync(
          process.execPath,
          [
            join(packageRoot, 'bin/create-fate.mjs'),
            target,
            '--template',
            'client-only',
            '--framework',
            framework,
            '--no-setup',
          ],
          { env: { ...process.env, npm_config_registry: registryURL } },
        );
        const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
        const [extension, other] = framework === 'vue' ? ['vue', 'tsx'] : ['tsx', 'vue'];
        expect(manifest.dependencies).toHaveProperty('@nkzw/fate-indexeddb', '^1.2.4');
        expect(manifest.dependencies).toHaveProperty(`@void/${framework}`);
        expect(manifest.dependencies).toHaveProperty(`${framework}-fate`);
        expect(manifest.dependencies).not.toHaveProperty('void-fate');
        expect(manifest.scripts['dev:setup']).toBe('vp run prepare:void');
        expect(readFileSync(join(target, 'void.config.ts'), 'utf8')).toContain("output: 'static'");
        expect(readFileSync(join(target, 'src/state.ts'), 'utf8')).toContain(
          'createIndexedDBStorage()',
        );
        for (const page of ['index', 'about', 'layout']) {
          expect(existsSync(join(target, `pages/${page}.${extension}`))).toBe(true);
          expect(existsSync(join(target, `pages/${page}.${other}`))).toBe(false);
        }
        expect(existsSync(join(target, 'routes'))).toBe(false);
        expect(existsSync(join(target, 'db'))).toBe(false);
      } finally {
        rmSync(tempRoot, { force: true, recursive: true });
      }
    },
  );
});

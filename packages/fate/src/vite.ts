import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  runnerImport,
  transformWithOxc,
  type InlineConfig,
  type Plugin,
  type ResolvedConfig,
  type ViteDevServer,
} from 'vite';
import { createClientSource, type ClientSourceOptions } from './codegen.ts';

type ModuleExports = Record<string, unknown>;
type VoidPluginApi = { voidPrefetchContext?: string };

export type FateViteTransport = NonNullable<ClientSourceOptions['transport']>;

export type FateVitePluginOptions = {
  clientModule?: ClientSourceOptions['clientModule'];
  generatedFile?: false | string;
  module: string;
  transport?: FateViteTransport;
  tsconfigFile?: false | string;
};

const defaultClientRuntime = '@nkzw/fate';
const defaultClientModule = `${defaultClientRuntime}/client`;
const defaultGeneratedFile = '.fate/client.generated.ts';
const legacyDeclarationFile = '.fate/client.d.ts';
const defaultTsconfigFile = '.fate/tsconfig.json';
const resolvedClientModule = `\0${defaultClientModule}.ts`;

// Apps keep void-fate out of dependency pre-bundling because it imports the
// generated client. Its imports of fate then load unbundled next to the
// pre-bundled copy, and the two copies don't recognize each other's record refs
// or errors. Pre-bundling these with the rest of fate keeps one copy.
const voidDependencies = {
  client: ['void-fate > @nkzw/fate/persistence', 'void-fate > @nkzw/fate-indexeddb'],
  server: ['void-fate > @nkzw/fate/persistence/server'],
} as const;

const toTsconfigPath = (fromFile: string, toFile: string) => {
  const relativePath = path.relative(path.dirname(fromFile), toFile).replaceAll(path.sep, '/');
  return relativePath.startsWith('.') ? relativePath : `./${relativePath}`;
};

const toGeneratedModuleName = ({
  fromFile,
  moduleName,
  root,
}: {
  fromFile: string;
  moduleName: string;
  root: string;
}) => {
  if (!moduleName.startsWith('.') && !path.isAbsolute(moduleName)) {
    return moduleName;
  }

  return toTsconfigPath(
    fromFile,
    path.isAbsolute(moduleName) ? moduleName : path.resolve(root, moduleName),
  );
};

const toVirtualRuntimeModuleName = ({ moduleName, root }: { moduleName: string; root: string }) => {
  if (!moduleName.startsWith('.') && !path.isAbsolute(moduleName)) {
    return moduleName;
  }

  const resolvedModule = path.isAbsolute(moduleName) ? moduleName : path.resolve(root, moduleName);
  const rootRelativeModule = path.relative(root, resolvedModule).replaceAll(path.sep, '/');

  return rootRelativeModule.startsWith('..') || path.isAbsolute(rootRelativeModule)
    ? `/@fs/${resolvedModule.replaceAll(path.sep, '/')}`
    : `/${rootRelativeModule}`;
};

const writeIfChanged = async (file: string, contents: string) => {
  try {
    if ((await readFile(file, 'utf8')) === contents) {
      return;
    }
  } catch {
    // The generated file does not exist yet.
  }

  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, contents);
};

const removeIfExists = async (file: string) => {
  try {
    await rm(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
};

export const fate = (options: FateVitePluginOptions): Plugin => {
  const voidPages = options.transport === 'void' && options.clientModule === 'react-fate';
  const api: VoidPluginApi = {};
  const clientModule = `${options.clientModule ?? defaultClientRuntime}/client`;
  const clientModules = new Set([defaultClientModule, clientModule]);
  let config: ResolvedConfig;
  let noExternal: ResolvedConfig['ssr']['noExternal'];
  let dependencies = new Set<string>();
  let generatedSource: string | null = null;
  let generationPromise: Promise<string> | null = null;
  let regeneratedAt: number | null = null;
  let regeneration: Promise<string> | null = null;
  let serverModuleFile: string | null = null;
  let server: ViteDevServer | null = null;

  const getGeneratedFile = () =>
    options.generatedFile === false
      ? null
      : path.resolve(config.root, options.generatedFile ?? defaultGeneratedFile);

  const getTsconfigFile = () =>
    options.tsconfigFile === false
      ? null
      : path.resolve(config.root, options.tsconfigFile ?? defaultTsconfigFile);

  const writeGeneratedFiles = async (moduleExports: ModuleExports) => {
    const generatedFile = getGeneratedFile();
    if (!generatedFile) {
      return;
    }

    await writeIfChanged(
      generatedFile,
      createClientSource({
        clientModule: options.clientModule ?? defaultClientRuntime,
        moduleExports,
        moduleName: toGeneratedModuleName({
          fromFile: generatedFile,
          moduleName: options.module,
          root: config.root,
        }),
        transport: options.transport ?? 'trpc',
      }),
    );
    await removeIfExists(path.resolve(config.root, legacyDeclarationFile));

    const tsconfigFile = getTsconfigFile();
    if (!tsconfigFile) {
      return;
    }

    await writeIfChanged(
      tsconfigFile,
      `${JSON.stringify(
        {
          files: [toTsconfigPath(tsconfigFile, generatedFile)],
        },
        null,
        2,
      )}\n`,
    );
  };

  const importServerModule = async () => {
    const inlineConfig: InlineConfig = {
      configFile: false,
      mode: config.mode,
      resolve: {
        alias: config.resolve.alias,
        conditions: config.resolve.conditions,
        noExternal,
      },
      root: config.root,
    };

    const result = await runnerImport<ModuleExports>(options.module, inlineConfig);
    dependencies = new Set(result.dependencies.map((dependency) => path.normalize(dependency)));
    // `runnerImport` does not list the entry module itself.
    if (serverModuleFile) {
      dependencies.add(serverModuleFile);
    }
    return result.module;
  };

  const generate = async () => {
    const moduleExports = await importServerModule();
    const source = createClientSource({
      clientModule: options.clientModule ?? defaultClientRuntime,
      moduleExports,
      moduleName: options.module,
      runtimeModuleName: toVirtualRuntimeModuleName({
        moduleName: options.module,
        root: config.root,
      }),
      transport: options.transport ?? 'trpc',
    });

    generatedSource = source;
    await writeGeneratedFiles(moduleExports);
    server?.watcher.add([...dependencies]);

    return source;
  };

  const ensureGenerated = () => {
    generationPromise ??= generate().finally(() => {
      generationPromise = null;
    });

    return generationPromise;
  };

  return {
    async buildStart() {
      await ensureGenerated();

      const resolvedServerModule = await this.resolve(options.module);
      if (resolvedServerModule) {
        serverModuleFile = path.normalize(resolvedServerModule.id);
        dependencies.add(serverModuleFile);
      }

      for (const dependency of dependencies) {
        this.addWatchFile(dependency);
      }
    },
    config: (userConfig) => {
      if (voidPages) {
        // Void emits a static import specifier, even for apps without a page
        // prefetch. Check the app's adapter before advertising the entry.
        const entry = 'void-fate/prefetch-context';
        try {
          createRequire(path.resolve(userConfig.root ?? '.', 'package.json')).resolve(entry);
          api.voidPrefetchContext = entry;
        } catch {
          delete api.voidPrefetchContext;
        }
      }
      return {
        // The React provider and the lazy context must share their registration.
        ...(api.voidPrefetchContext && { optimizeDeps: { exclude: ['void-fate'] } }),
        ssr: {
          noExternal: [
            ...new Set([defaultClientRuntime, options.clientModule ?? defaultClientRuntime]),
          ],
        },
      };
    },
    configEnvironment: (name, environment) => {
      // Vitest later sets noExternal to true for its own runner. Keep the
      // app's SSR rules for the separate Node runner used by codegen.
      if (name === 'ssr') {
        noExternal = environment.resolve?.noExternal;
      }

      if (options.transport !== 'void') {
        return;
      }

      const consumer = environment.consumer ?? (name === 'client' ? 'client' : 'server');
      // When the app doesn't pre-bundle fate itself, every copy is already unbundled.
      if (
        environment.optimizeDeps?.exclude?.includes(
          consumer === 'client' ? defaultClientRuntime : `${defaultClientRuntime}/server`,
        )
      ) {
        return;
      }

      return { optimizeDeps: { include: [...voidDependencies[consumer]] } };
    },
    configResolved: (resolvedConfig) => {
      config = resolvedConfig;
    },
    configureServer: (viteServer) => {
      server = viteServer;
    },
    enforce: 'pre',
    async hotUpdate({ file, modules, timestamp }) {
      // Vite calls this once per environment for the same change. Regenerate on the first
      // call and let the other environments reuse the result.
      if (regeneratedAt !== timestamp) {
        if (!dependencies.has(path.normalize(file))) {
          return;
        }

        regeneratedAt = timestamp;
        generatedSource = null;
        regeneration = ensureGenerated();
      }
      await regeneration;

      const { moduleGraph } = this.environment;
      const clientModuleNode = moduleGraph.getModuleById(resolvedClientModule);
      if (clientModuleNode) {
        moduleGraph.invalidateModule(clientModuleNode);
        return modules.includes(clientModuleNode) ? modules : [...modules, clientModuleNode];
      }
    },
    load: async (id) => {
      if (id !== resolvedClientModule) {
        return;
      }

      return transformWithOxc(generatedSource ?? (await ensureGenerated()), id, {
        lang: 'ts',
      });
    },
    ...(voidPages && { api }),
    name: '@nkzw/fate',
    resolveId: (id) => (clientModules.has(id) ? resolvedClientModule : undefined),
  };
};

export {
  createGraphQLArgumentSchema,
  createGraphQLSchemaSource,
  type GraphQLScalarTypes,
} from './codegen/graphql.ts';

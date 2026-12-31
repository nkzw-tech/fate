import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  runnerImport,
  transformWithOxc,
  type InlineConfig,
  type Plugin,
  type PluginOption,
  type ResolvedConfig,
  type ViteDevServer,
} from 'vite';
import { createGraphSource, createClientSource, type ClientSourceOptions } from './codegen.ts';

type ModuleExports = Record<string, unknown>;
type VoidPluginApi = { voidPrefetchContext?: string };

/** The transport the Vite plugin configures for the generated client. */
export type FateViteTransport = NonNullable<ClientSourceOptions['transport']>;

/** Configures the schema module, runtime and transport used during client generation. */
export type FateVitePluginOptions = {
  clientModule?: ClientSourceOptions['clientModule'];
  /** Module exporting fateOptions with the client schema and optional client mutations. */
  clientSchema?: string;
  generatedFile?: false | string;
  /** Publish the server's Graph export with type-only imports from a public module. */
  graph?: { file?: string; mutations?: ReadonlyArray<string>; name: string; types: string };
  module: string;
  transport?: FateViteTransport;
  tsconfigFile?: false | string;
};

const defaultClientRuntime = '@nkzw/fate';
const defaultClientModule = `${defaultClientRuntime}/client`;
const defaultGeneratedFile = '.fate/client.generated.ts';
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

// Only the Node codegen runner needs this fallback. App plugins get first
// choice, and the Worker still imports the real bindings at runtime.
const workersModule = '\0@nkzw/fate/cloudflare-workers';
const workersImport = 'cloudflare:workers';
const workersBindings: Plugin = {
  enforce: 'post',
  load(id) {
    if (id === workersModule) {
      return `
        function unavailable() {
          throw new Error('fate: cloudflare:workers is unavailable during client generation. Access bindings inside a request handler.');
        }
        export const env = new Proxy({}, {
          get: unavailable,
          has: unavailable,
          ownKeys: unavailable,
        });
        export { env as exports, unavailable as waitUntil };
      `;
    }
  },
  name: '@nkzw/fate:workers-bindings',
  resolveId(id, importer) {
    if (id === workersImport && importer && this.getModuleInfo(importer)?.meta.fateWorkers) {
      return workersModule;
    }
  },
  transform(code) {
    // Only static imports need a stand-in. Optional import() calls must still
    // reject in Node so the app can use its own fallback.
    if (
      code.includes(workersImport) &&
      this.parse(code).body.some((node) => 'source' in node && node.source?.value === workersImport)
    ) {
      return { meta: { fateWorkers: true } };
    }
  },
};

const collectPlugins = async (options: Array<PluginOption>, plugins = new Set<Plugin>()) => {
  for (const plugin of await Promise.all(options)) {
    if (Array.isArray(plugin)) {
      await collectPlugins(plugin, plugins);
    } else if (plugin) {
      plugins.add(plugin);
    }
  }
  return plugins;
};

/** Generates a typed client from your schema as part of the Vite build. */
export const fate = (options: FateVitePluginOptions): Plugin => {
  const voidPages = options.transport === 'void' && options.clientModule === 'react-fate';
  const api: VoidPluginApi = {};
  const clientModule = `${options.clientModule ?? defaultClientRuntime}/client`;
  const clientModules = new Set([defaultClientModule, clientModule]);
  let config: ResolvedConfig;
  let appPlugins: Promise<Set<Plugin>>;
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
    if (options.graph) {
      if (options.transport !== 'native' && options.transport !== 'void') {
        throw new Error('fate: Publish graphs from a native or Void server.');
      }
      const { file = '.fate/graph.generated.ts', mutations, name, types } = options.graph;
      const output = path.resolve(config.root, file);
      await writeIfChanged(
        output,
        createGraphSource({
          moduleExports,
          mutations,
          name,
          transport: options.transport,
          types: toGeneratedModuleName({ fromFile: output, moduleName: types, root: config.root }),
        }),
      );
    }
    const generatedFile = getGeneratedFile();
    if (!generatedFile) {
      return;
    }

    await writeIfChanged(
      generatedFile,
      createClientSource({
        clientModule: options.clientModule ?? defaultClientRuntime,
        clientSchema:
          options.clientSchema &&
          toGeneratedModuleName({
            fromFile: generatedFile,
            moduleName: options.clientSchema,
            root: config.root,
          }),
        moduleExports,
        moduleName: toGeneratedModuleName({
          fromFile: generatedFile,
          moduleName: options.module,
          root: config.root,
        }),
        transport: options.transport ?? 'trpc',
      }),
    );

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
    // Reuse only module hooks from active app plugins. Starting the app's
    // plugins again would also run fate recursively inside its own runner.
    const plugins = await appPlugins;
    // runnerImport only returns dependencies on success. Remember what it
    // tried so edits can recover from errors before evaluation finishes.
    const attempted = new Set<string>();
    const missing = new Set<string>();
    const inlineConfig: InlineConfig = {
      configFile: false,
      mode: config.mode,
      plugins: [
        {
          enforce: 'pre',
          load(id) {
            if (path.isAbsolute(id)) {
              attempted.add(path.normalize(id));
            }
          },
          name: '@nkzw/fate:track-imports',
          resolveId: {
            handler(id, importer) {
              if (
                importer &&
                path.isAbsolute(importer) &&
                (id.startsWith('.') || path.isAbsolute(id))
              ) {
                // An alias can produce an absolute path, while /foo may also refer to the Vite root.
                missing.add(path.resolve(path.dirname(importer), id));
                if (id.startsWith('/')) {
                  missing.add(path.resolve(config.root, '.' + id));
                }
              }
            },
            order: 'post',
          },
        },
        ...(config.environments.ssr?.plugins ?? config.plugins)
          .filter(
            (plugin) =>
              plugin.name !== '@nkzw/fate' &&
              (plugin.resolveId || plugin.load || plugin.transform) &&
              // applyToEnvironment can replace a plugin with new objects. Leave
              // Vite's own environment-specific resolvers to the Node runner.
              (plugins.has(plugin) ||
                (!config.plugins.includes(plugin) && !/^(vite|builtin):/.test(plugin.name))),
          )
          .map(({ enforce, load, name, resolveId, transform }) => ({
            enforce,
            load,
            name,
            resolveId,
            transform,
          })),
        workersBindings,
      ],
      resolve: {
        alias: config.resolve.alias,
        conditions: config.resolve.conditions,
        noExternal,
      },
      root: config.root,
    };

    let result;
    try {
      result = await runnerImport<ModuleExports>(options.module, inlineConfig);
    } catch (error) {
      // Watch candidate files only. A directory watch can recursively
      // subscribe Vite to an entire workspace. Include TS sources for JS imports.
      for (const file of missing) {
        const extension = path.extname(file);
        if (extension) {
          attempted.add(file);
        }
        const base = file.replace(/\.[cm]?jsx?$/, '');
        for (const suffix of config.resolve.extensions) {
          attempted.add(base + suffix);
          if (!extension) {
            attempted.add(path.join(file, 'index' + suffix));
          }
        }
      }
      for (const dependency of attempted) {
        dependencies.add(dependency);
      }
      server?.watcher.add([...attempted]);
      throw error;
    }
    // The runner includes virtual modules which cannot be watched as files.
    dependencies = new Set(
      result.dependencies.filter(path.isAbsolute).map((file) => path.normalize(file)),
    );
    // `runnerImport` does not list the entry module itself.
    if (serverModuleFile) {
      dependencies.add(serverModuleFile);
    }
    server?.watcher.add([...dependencies]);
    return result.module;
  };

  const generate = async () => {
    const moduleExports = await importServerModule();
    const source = createClientSource({
      clientModule: options.clientModule ?? defaultClientRuntime,
      clientSchema:
        options.clientSchema &&
        toVirtualRuntimeModuleName({
          moduleName: options.clientSchema,
          root: config.root,
        }),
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
      if (resolvedServerModule && path.isAbsolute(resolvedServerModule.id)) {
        serverModuleFile = path.normalize(resolvedServerModule.id);
        dependencies.add(serverModuleFile);
      }

      for (const dependency of dependencies) {
        this.addWatchFile(dependency);
      }
    },
    config: (userConfig) => {
      appPlugins = collectPlugins(userConfig.plugins ?? []);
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

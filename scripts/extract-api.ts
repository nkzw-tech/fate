import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { SyntaxKind, type Node, type Statement } from 'tsrs/ast';
import {
  isClassDeclaration,
  isComputedPropertyName,
  isGetAccessorDeclaration,
  isMethodDeclaration,
  isMethodSignatureDeclaration,
  isPropertyDeclaration,
  isPropertySignatureDeclaration,
  isSetAccessorDeclaration,
  isFunctionDeclaration,
  isFunctionTypeNode,
  isInterfaceDeclaration,
  isModuleDeclaration,
  isTypeReferenceNode,
  isTypeAliasDeclaration,
  isVariableStatement,
} from 'tsrs/ast/is';
import { API, SymbolFlags } from 'tsrs/sync';
import { format } from 'vite-plus/fmt';
import { modules, type Reference } from './api.ts';

const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const paths: Record<string, Array<string>> = {};
for (const file of globSync('packages/*/package.json')) {
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  for (const [key, entry] of Object.entries<{ '@nkzw/source'?: string }>(pkg.exports ?? {})) {
    if (entry['@nkzw/source']) {
      paths[pkg.name + key.slice(1)] = [resolve(dirname(file), entry['@nkzw/source'])];
    }
  }
}

// Ask the compiler for the public type, including inferred returns and overloads.
// Never show the implementation signature or private class state.
function describe(ref: Reference, node: Statement, names: Set<string>) {
  let signature = node.getText();
  if (isTypeAliasDeclaration(node) && node.name.getText() !== ref.name) {
    signature = signature.replace('type ' + node.name.getText(), 'type ' + ref.name);
  }
  const variable = isVariableStatement(node) ? node.declarationList.declarations[0] : undefined;
  const call = isFunctionDeclaration(node)
    ? node
    : variable?.type && isFunctionTypeNode(variable.type)
      ? variable.type
      : undefined;
  if (call) {
    ref.kind = 'function';
    ref.calls.push({
      parameters: call.parameters.map((param) => ({
        name: param.name.getText().startsWith('{') ? 'options' : param.name.getText(),
        optional: Boolean(param.questionToken),
        type: param.type?.getText() ?? 'unknown',
      })),
      result: call.type?.getText() ?? 'void',
    });
  } else if (isTypeAliasDeclaration(node)) {
    ref.kind = 'type';
  } else if (isInterfaceDeclaration(node) || isClassDeclaration(node)) {
    ref.kind = isInterfaceDeclaration(node) ? 'interface' : 'class';
    const memberName = (m: (typeof node.members)[number]) =>
      isMethodDeclaration(m) ||
      isPropertyDeclaration(m) ||
      isMethodSignatureDeclaration(m) ||
      isPropertySignatureDeclaration(m) ||
      isGetAccessorDeclaration(m) ||
      isSetAccessorDeclaration(m)
        ? m.name
        : undefined;
    const members = node.members.filter(
      (m) =>
        !m
          .getModifiers()
          ?.some(
            (mod) =>
              mod.kind === SyntaxKind.PrivateKeyword || mod.kind === SyntaxKind.ProtectedKeyword,
          ) &&
        !(memberName(m) && isComputedPropertyName(memberName(m)!)) &&
        memberName(m)?.kind !== SyntaxKind.PrivateIdentifier,
    );
    for (const m of members) {
      const description =
        m
          .getFullText()
          .match(/\/\*\*([^]*?)\*\//)?.[1]
          ?.replaceAll(/^\s*\* ?/gm, '')
          .trim() ?? '';
      const name = memberName(m)?.getText() ?? 'constructor';
      const last = ref.members.at(-1);
      if (last?.name === name) {
        last.signature += '\n' + m.getText();
        last.description ||= description;
      } else {
        ref.members.push({ description, name, signature: m.getText() });
      }
    }
    signature =
      signature.slice(0, node.members.pos - node.getStart()) +
      '\n' +
      members.map((m) => '  ' + m.getText()).join('\n') +
      '\n}';
  }

  function collect(n: Node) {
    if (isTypeReferenceNode(n)) {
      names.add(n.typeName.getText());
    }
    n.forEachChild(collect);
  }
  collect(node);

  ref.signatures.push(signature.replace(/^export (default )?(declare )?/, ''));
}

export async function extract() {
  const typeNames = new Map<Reference, Set<string>>();
  using api = new API();
  const config = api.parseConfigFile(resolve('tsconfig.json'));
  const roots = modules.map(([id]) => paths[id][0]);
  const program = api.createProgram(roots, { ...config.options, paths, stripInternal: true });
  const { checker } = program.getProject();
  const sources = new Map<string, Map<string, Reference>>();
  const exportsByModule = new Map<string, Array<Reference>>();
  for (const [id, slug] of modules) {
    const file = program.getSourceFile(paths[id][0])!;
    const exports: Array<Reference> = [];
    for (const symbol of checker.getExportsOfModule(checker.getSymbolAtLocation(file)!)) {
      const target = symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const tags = target.getJsDocTags(checker);
      if (tags.some((tag) => tag.name === 'internal')) {
        continue;
      }
      const declaration = target.declarations[0].resolve()!;
      const source = declaration.getSourceFile();
      const filename = source.fileName;
      const name =
        symbol.name === 'default' && isFunctionDeclaration(declaration)
          ? declaration.name!.getText()
          : symbol.name;
      if (!sources.has(filename)) {
        sources.set(filename, new Map());
      }
      const symbols = sources.get(filename)!;
      let ref = symbols.get(target.name);
      if (!ref) {
        const line = source.getLineAndCharacterOfPosition(declaration.getStart()).line + 1;
        const description = target.getDocumentationComment(checker);
        if (!description) {
          throw new Error('Missing documentation for ' + id + ' ' + name);
        }
        ref = {
          calls: [],
          description,
          imports: [],
          importStatement:
            symbol.name === 'default'
              ? `import ${name} from '${id}';`
              : `import { ${name} } from '${id}';`,
          kind: 'constant',
          members: [],
          name,
          path: slug + '/' + name,
          related: [],
          see: tags.filter((t) => t.name === 'see').map((t) => t.text ?? ''),
          signatures: [],
          source:
            'https://github.com/nkzw-tech/fate/blob/' +
            revision +
            '/' +
            relative('.', filename) +
            '#L' +
            line,
        };
        for (const tag of tags) {
          if (tag.name === 'example' && tag.text) {
            ref.example = tag.text;
          }
          if (tag.name === 'deprecated') {
            ref.deprecated = tag.text || 'Deprecated.';
          }
        }
        typeNames.set(ref, new Set());
        symbols.set(target.name, ref);
      }
      ref.imports.push(id);
      exports.push(ref);
    }
    exportsByModule.set(
      id,
      exports.sort((a, b) => a.name.localeCompare(b.name)),
    );
  }
  const output = program.getDeclarationEmit([...sources.keys()]);
  if (output.emitSkipped || output.diagnostics.length) {
    throw new Error('Declaration emit failed: ' + JSON.stringify(output.diagnostics[0]));
  }
  const byOutput = new Map(
    [...sources].map(([file, refs]) => [file.replace(/\.tsx?$/, '.d.ts'), refs]),
  );
  for (const [filename, { text }] of output.outputFiles) {
    const refs = byOutput.get(filename);
    if (!refs) {
      continue;
    }
    const { code, errors } = await format(filename, text, { printWidth: 72, singleQuote: true });
    if (errors.length) {
      throw new Error('Could not format ' + filename);
    }
    using parsed = api.createSourceFile(filename, code);
    for (const node of parsed.sourceFile.statements) {
      const name = isVariableStatement(node)
        ? node.declarationList.declarations[0].name.getText()
        : isFunctionDeclaration(node) ||
            isTypeAliasDeclaration(node) ||
            isClassDeclaration(node) ||
            isInterfaceDeclaration(node) ||
            isModuleDeclaration(node)
          ? node.modifiers?.some((m) => m.kind === SyntaxKind.DefaultKeyword)
            ? 'default'
            : node.name?.getText()
          : undefined;
      const ref = name && refs.get(name);
      if (ref) {
        describe(ref, node, typeNames.get(ref)!);
      }
    }
  }
  const references = [...sources.values()].flatMap((refs) => [...refs.values()]);
  for (const ref of references) {
    if (!ref.signatures.length) {
      throw new Error('No declaration for ' + ref.path);
    }
    if (ref.kind === 'type' || ref.kind === 'interface') {
      ref.importStatement = ref.importStatement.replace('import ', 'import type ');
      ref.path = dirname(ref.path) + '/types/' + ref.name;
    }
  }
  const byName = Map.groupBy(references, (ref) => ref.name);
  for (const ref of references) {
    const related = new Set<Reference>();
    for (const token of typeNames.get(ref)!) {
      const matches = byName.get(token);
      const target =
        matches?.find((r) => r.imports.includes(ref.imports[0])) ??
        (matches?.length === 1 ? matches[0] : undefined);
      if (target && target !== ref) {
        related.add(target);
      }
    }
    ref.related = [...related].map(({ name, path }) => ({ name, path }));
  }
  return { exportsByModule, references };
}

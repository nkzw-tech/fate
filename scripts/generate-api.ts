import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { modules } from './api.ts';
import { extract } from './extract-api.ts';

const { exportsByModule, references } = await extract();

const code = (text: string) => '```ts\n' + text + '\n```';
const output = 'docs/api';
function write(path: string, text: string) {
  const file = output + '/' + path;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text + '\n');
}

rmSync(output, { force: true, recursive: true });
for (const ref of references) {
  const file = ref.path + '.md';
  write(
    file,
    [
      '# ' + ref.name,
      ref.imports.map((id) => '`' + id + '`').join(' · '),
      ref.description,
      ref.deprecated && '**Deprecated** ' + ref.deprecated,
      code(ref.importStatement + (ref.example ? '\n\n' + ref.example : '')),
      code(ref.signatures.join('\n\n')),
      ...ref.members
        .filter((m) => m.description)
        .map((m) => '### ' + m.name + '\n\n' + m.description),
      ...ref.see,
      ref.related
        .map((r) => '[' + r.name + '](' + relative(dirname(file), r.path + '.md') + ')')
        .join(' · '),
      '[Source](' + ref.source + ')',
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
}

for (const [id, slug, , , intro] of modules) {
  write(
    slug + '/index.md',
    '# ' +
      id +
      '\n\n' +
      intro +
      '\n\n' +
      exportsByModule
        .get(id)!
        .map((ref) => '- [' + ref.name + '](' + relative(slug, ref.path + '.md') + ')')
        .join('\n'),
  );
}
write(
  'index.md',
  '# API reference\n\n' +
    modules.map(([id, slug]) => '- [' + id + '](' + slug + '/index.md)').join('\n'),
);
write(
  'search.json',
  JSON.stringify(
    [
      ...references.map((r) => ({
        body: r.description,
        href: '/api/' + r.path + '/',
        label: r.name,
        title: r.imports.join(' · '),
      })),
      ...references.flatMap((r) =>
        r.members.map((m) => ({
          body: m.description,
          href: '/api/' + r.path + '/#' + m.name.toLowerCase(),
          label: r.name + '.' + m.name,
          title: r.imports[0],
        })),
      ),
      ...modules.map(([id, slug, title, , body]) => ({
        body,
        href: '/api/' + slug + '/',
        label: title,
        title: id,
      })),
    ].sort((a, b) => a.label.localeCompare(b.label, 'en')),
  ),
);
write('reference.json', JSON.stringify(references));
console.log(
  'Generated ' + references.length + ' API entries across ' + modules.length + ' modules.',
);

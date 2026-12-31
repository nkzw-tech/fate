import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { modules, type Reference } from '../scripts/api.ts';

const output = 'dist/client';
const origin = 'https://fate.technology';
const pages = new Map<string, Set<string>>();
const links = new Map<string, Set<string>>();
for (const file of globSync('**/index.html', { cwd: output }).sort()) {
  const path = '/' + file.slice(0, -'index.html'.length);
  const html = readFileSync(join(output, file), 'utf8');
  if (!html.includes(`href="${origin}${path}" rel="canonical"`)) {
    throw new Error(`Missing canonical URL for ${path}`);
  }
  pages.set(path, new Set(Array.from(html.matchAll(/ id="([^"]+)"/g), (match) => match[1])));
  links.set(
    path,
    new Set(Array.from(html.matchAll(/<a [^>]*?href="([/#][^"]*)"/g), (match) => match[1])),
  );
}

// GitHub Pages serves only the static output. Check both routes and fragments before deploying.
for (const [path, targets] of links) {
  for (const target of targets) {
    const { hash, pathname } = new URL(target, origin + path);
    const ids = pages.get(decodeURIComponent(pathname));
    if (!ids || (hash && !ids.has(decodeURIComponent(hash.slice(1))))) {
      throw new Error(`Broken link from ${path} to ${target}`);
    }
  }
}
const urls = Array.from(pages.keys(), (path) => `<url><loc>${origin}${path}</loc></url>`);
writeFileSync(
  join(output, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`,
);

// Publish the source guides for tools that read Markdown directly.
const index = ['# fate', '> A modern data client for the web.'];
const full = [];
for (const folder of ['guide', 'integrations']) {
  const links = [];
  for (const file of globSync(folder + '/*.md', { cwd: '../docs' }).sort()) {
    const markdown = readFileSync(join('../docs', file), 'utf8')
      .replaceAll(/\]\(\/(guide|integrations)\/([\w-]+)/g, `](${origin}/$1/$2.md`)
      .replaceAll('src="/public/', `src="${origin}/`);
    const title = markdown.split('\n', 1)[0].slice(2);
    writeFileSync(join(output, file), markdown);
    full.push(markdown);
    links.push(`- [${title}](${origin}/${file})`);
  }
  index.push(folder === 'guide' ? '## Guide' : '## Integrations', links.join('\n'));
}
writeFileSync(join(output, 'llms.txt'), index.join('\n\n') + '\n');
writeFileSync(join(output, 'llms-full.txt'), full.join('\n'));

// Keep previously published URLs working on GitHub Pages without indexing duplicate pages.
function redirect(from: string, to: string) {
  const href = '/api/' + to + '/';
  if (!pages.has(href)) {
    throw new Error('Unknown API redirect target ' + href);
  }
  const dir = join(output, 'api', from);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'index.html'),
    `<!doctype html><meta charset="utf-8"><link rel="canonical" href="${origin}${href}"><meta http-equiv="refresh" content="0;url=${href}"><a href="${href}">API reference</a>`,
  );
}

const legacy = {
  '@nkzw/fate-devtools': 'devtools',
  '@nkzw/fate-devtools/react': 'devtools/react',
  '@nkzw/fate-devtools/vite': 'devtools/vite',
  '@nkzw/fate/server': 'server',
  '@nkzw/fate/server/drizzle': 'drizzle',
  '@nkzw/fate/server/prisma': 'prisma',
  'fate-indexeddb/src': 'indexeddb',
  'fate/src': 'client',
  'fate/src/codegen': 'codegen',
  'fate/src/idempotency': 'receipts',
  'fate/src/persistence': 'persistence',
  'fate/src/vite': 'vite',
  'react-fate/src': 'react',
  'vue-fate': 'vue',
};

const refs: Array<Reference> = JSON.parse(readFileSync('../docs/api/reference.json', 'utf8'));
const kinds = {
  class: 'classes',
  constant: 'variables',
  function: 'functions',
  interface: 'interfaces',
  type: 'type-aliases',
};
for (const [old, path] of Object.entries(legacy)) {
  const [id] = modules.find((m) => m[1] === path)!;
  redirect(old, path);
  for (const ref of refs) {
    if (ref.imports.includes(id)) {
      redirect(old + '/' + kinds[ref.kind] + '/' + ref.name, ref.path);
    }
  }
}
for (const name of ['field', 'temporaryId', 'toEntityId']) {
  redirect('react-fate/src/variables/' + name, 'client/' + name);
}
redirect('react-fate/src/namespaces/clientQuery', 'client/clientQuery');
redirect('react-fate/src/namespaces/clientQuery/variables/byId', 'client/clientQuery');

const guide = [
  ['Introduction', 'guide/why-fate', 'Why fate?'],
  ['Introduction', 'guide/getting-started', 'Getting started'],
  ['Introduction', 'guide/core-concepts', 'Core concepts'],
  ['Reading data', 'guide/views', 'Views'],
  ['Reading data', 'guide/requests', 'Requests'],
  ['Reading data', 'guide/list-views', 'List views'],
  ['Reading data', 'guide/live-views', 'Live views'],
  ['Reading data', 'guide/deferred-views', 'Deferred views'],
  ['Managing data', 'guide/actions', 'Actions'],
  ['Managing data', 'guide/client-state', 'Client state'],
  ['Managing data', 'guide/persistence', 'Persistence'],
  ['Server', 'integrations/server', 'fate server'],
  ['Server', 'integrations/graphql', 'GraphQL'],
  ['Server', 'integrations/graphs', 'Connecting fate servers'],
  ['Integrations', 'integrations/void', 'Void'],
  ['Integrations', 'guide/vue', 'Vue'],
  ['Integrations', 'integrations/effect', 'Effect and Effect UI'],
  ['Integrations', 'integrations/cloudflare', 'Cloudflare'],
  ['Resources', 'guide/devtools', 'Devtools'],
  ['Resources', 'guide/upgrading-to-3', 'Upgrading to fate 3.0'],
] as const;

const order: Array<string> = guide.map(([, slug]) => slug);

const plain = (text: string) =>
  text
    .replaceAll(/\\([\W_])/g, '$1')
    .replaceAll(/[`*]/g, '')
    .replaceAll(/\b_fate_\b/g, 'fate');

function parsePage(filename: string, source: string) {
  const slug = filename.replace('../../docs/', '').replace(/(\/index)?\.md$/, '');
  const api = slug === 'api' || slug.startsWith('api/');
  const header = /^(?:---\ndate: (.+)\n---\n+)?# (.+)\n/.exec(source);
  if (!header) {
    throw new Error('Missing title in ' + filename);
  }
  const title = slug === 'api' ? 'API reference' : plain(header[2]);
  const href = `/${slug}/` as const;
  const date = header[1] ?? null;
  const markdown = source
    .slice(header[0].length)
    .replaceAll(/\]\((\/(?:guide|integrations|posts)\/[^#)]+?)(\/)?(?=[#)])/g, ']($1/')
    // GitHub keeps both spaces around an ampersand when generating heading links.
    .replaceAll(/(\]\([^)]*#[-\w]+)--/g, '$1-')
    .replaceAll(/\]\(([^)#\s]+)\.md(#[^)]*)?\)/g, (link, path: string, hash = '') => {
      if (!api || path.includes(':')) {
        return link;
      }
      const target = new URL(
        path,
        'https://fate.technology/' + filename.slice('../../docs/'.length),
      );
      return '](' + target.pathname.replace(/\/index$/, '') + '/' + hash + ')';
    });
  // Ignore headings inside code examples and keep duplicate TypeDoc anchors distinct.
  const headings = [...markdown.matchAll(/^```[^]*?^```$|^(#{2,6}) (.+)$/gm)].filter((m) => m[1]);
  const intro = markdown.slice(0, headings[0]?.index).trim();
  const seen = new Set<string>();
  function anchor(text: string) {
    const base = text
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}]+/gu, '-')
      .replaceAll(/^-|-$/g, '');
    let id = base;
    for (let i = 1; seen.has(id); i++) {
      id = base + '-' + i;
    }
    seen.add(id);
    return id;
  }
  const id = anchor(plain(header[2]));
  const sections = headings.map((match, i) => {
    const label = plain(match[2]);
    return {
      body: markdown.slice(match.index + match[0].length, headings[i + 1]?.index).trim(),
      id: anchor(label),
      label,
      level: match[1].length,
    };
  });
  const description = api
    ? title + ' · fate API reference'
    : plain((intro || sections[0]?.body || title).split('\n\n')[0]).replaceAll(
        /\[([^\]]+)\]\([^)]+\)/g,
        '$1',
      );
  const chapter: 'API' | 'Blog' | 'Guide' = api ? 'API' : date ? 'Blog' : 'Guide';

  return { chapter, date, description, href, id, intro, sections, slug, title };
}

export type Page = ReturnType<typeof parsePage>;
export type Entry = Pick<Page, 'href' | 'title'> & {
  group: (typeof guide)[number][0] | 'API' | 'Blog';
};
export type DocumentProps = { links: Array<Entry>; page: Page };

const files = import.meta.glob<string>('../../docs/{guide,posts,integrations,api}/**/*.md', {
  eager: true,
  import: 'default',
  query: '?raw',
});
export const pages = Object.entries(files)
  .map(([name, source]) => parsePage(name, source))
  .sort((a, b) => {
    if (a.date && b.date) {
      return Date.parse(b.date) - Date.parse(a.date);
    }
    if (a.chapter === 'API' && b.chapter === 'API') {
      return a.href.localeCompare(b.href);
    }
    return order.indexOf(a.slug) - order.indexOf(b.slug);
  });

export function navigation(page: Page): Array<Entry> {
  const { chapter } = page;
  if (chapter === 'Guide') {
    return guide.map(([group, slug, title]) => ({ group, href: `/${slug}/`, title }));
  }
  return pages
    .filter(
      (p) =>
        p.chapter === chapter &&
        (chapter === 'Blog' ||
          p.slug === 'api' ||
          Object.hasOwn(files, '../../docs/' + p.slug + '/index.md')),
    )
    .map(({ href, title }) => ({
      group: chapter,
      href,
      title: title.replace(/\/src(\/|$)/, '$1').replace(/^fate(\/|$)/, '@nkzw/fate$1'),
    }));
}

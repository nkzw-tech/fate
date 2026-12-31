import { SearchField, TableOfContents, useSearch } from '@nkzw/design';
import { ArticleIcon } from '@phosphor-icons/react/Article';
import { BookOpenIcon } from '@phosphor-icons/react/BookOpen';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { DatabaseIcon } from '@phosphor-icons/react/Database';
import { EyeIcon } from '@phosphor-icons/react/Eye';
import { PlugsIcon } from '@phosphor-icons/react/Plugs';
import { SquaresFourIcon } from '@phosphor-icons/react/SquaresFour';
import { ToolboxIcon } from '@phosphor-icons/react/Toolbox';
import { TreeStructureIcon } from '@phosphor-icons/react/TreeStructure';
import { useRouter } from '@void/react';
import { useMemo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Api, { packageIcons } from './Api.tsx';
import Body from './Body.tsx';
import type { DocumentProps, Page } from './content.ts';
import Site, { canAnimate, Logo, SiteLink } from './Site.tsx';
import './guide.css';

const defaultOpen = new Set(['Introduction', 'Reading data', 'Managing data', 'Server']);
const icons = {
  ...packageIcons,
  API: SquaresFourIcon,
  Blog: ArticleIcon,
  Integrations: PlugsIcon,
  Introduction: BookOpenIcon,
  'Managing data': DatabaseIcon,
  'Reading data': EyeIcon,
  Resources: ToolboxIcon,
  Server: TreeStructureIcon,
  Tooling: ToolboxIcon,
};
const subscribeToPlatform = () => () => {};

type SearchEntry = (typeof import('./search.ts').entries)[number];

const searchOptions = {
  getKeywords: (entry: SearchEntry) => [entry.title, entry.body],
  getLabel: (entry: SearchEntry) => entry.label,
};

function Navigation({ links, page }: DocumentProps) {
  const [entries, setEntries] = useState<Array<SearchEntry>>([]);
  const [failed, setFailed] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const shortcut = useSyncExternalStore(
    subscribeToPlatform,
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'),
    () => '',
  );
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'k'
      ) {
        return;
      }
      event.preventDefault();
      if (menu.current?.getClientRects().length) {
        menu.current.open = true;
      }
      input.current?.focus({ preventScroll: true });
      input.current?.select();
      input.current?.scrollIntoView({ block: 'nearest' });
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);
  const { query, results, setQuery } = useSearch(entries, searchOptions);
  const current = links.findLast(
    (link) => page.href === link.href || page.href.startsWith(link.href),
  );
  useEffect(() => {
    if (query.trim() && !entries.length) {
      void import('./search.ts').then(
        (module) => setEntries(module.entries),
        () => setFailed(true),
      );
    }
  }, [query, entries]);
  return (
    <>
      <details className="guide-mobile" ref={menu}>
        <summary aria-controls="guide-navigation">
          <BookOpenIcon aria-hidden size={18} />
          {page.chapter} <CaretDownIcon aria-hidden size={15} />
        </summary>
      </details>
      <nav
        aria-label="Documentation"
        className="guide-sidebar"
        id="guide-navigation"
        onClick={(event) => {
          if (menu.current && (event.target as Element).closest('a')) {
            menu.current.open = false;
          }
        }}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.altKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey
          ) {
            return;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            if (query) {
              setQuery('');
              input.current?.focus();
            } else {
              input.current?.blur();
              if (menu.current?.open) {
                menu.current.open = false;
                menu.current.querySelector('summary')?.focus();
              }
            }
          } else if (query.trim() && event.key === 'Enter' && event.target === input.current) {
            event.preventDefault();
            event.currentTarget.querySelector<HTMLAnchorElement>('.guide-results a')?.click();
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const links = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'summary, details[open] a, div > a',
              ),
            );
            const index = links.indexOf(event.target as HTMLElement);
            const next =
              event.key === 'ArrowDown' ? index + 1 : index === -1 ? links.length - 1 : index - 1;
            (links[next] ?? input.current)?.focus();
          }
        }}
      >
        <div aria-keyshortcuts="Meta+K Control+K" className="guide-search">
          <SearchField label="Search docs" onChange={setQuery} ref={input} value={query} />
          {!query && shortcut && <kbd>{shortcut}</kbd>}
        </div>
        {query.trim() ? (
          <div className="guide-results">
            {results.length ? (
              results.slice(0, 50).map(({ href, label, title }) => (
                <SiteLink href={href} key={href}>
                  {label !== title && <small>{title}</small>}
                  {label}
                </SiteLink>
              ))
            ) : (
              <p>
                {failed
                  ? 'Could not load search. Reload to try again.'
                  : entries.length
                    ? 'No matches. Try another search.'
                    : 'Searching…'}
              </p>
            )}
          </div>
        ) : (
          [...Map.groupBy(links, (link) => link.group)].map(([name, items]) => {
            const Icon = icons[name];
            const label = (
              <>
                <Icon aria-hidden size={17} />
                {name}
              </>
            );
            const pages = items.map(({ href, title }) => (
              <SiteLink
                aria-current={current?.href === href ? 'page' : undefined}
                href={href}
                key={href}
              >
                {name === 'API' && <Icon aria-hidden size={17} />}
                {title}
              </SiteLink>
            ));
            return name !== 'Blog' && name !== 'API' ? (
              <details
                key={name}
                open={
                  (page.chapter === 'Guide' && defaultOpen.has(name)) ||
                  name === current?.group ||
                  (page.href === '/api/' && name === 'Client')
                }
              >
                <summary>
                  {label}
                  <CaretDownIcon aria-hidden size={14} />
                </summary>
                {pages}
              </details>
            ) : (
              <div key={name}>
                {name === 'Blog' && <h2>{label}</h2>}
                {pages}
              </div>
            );
          })
        )}
      </nav>
    </>
  );
}

function Outline({ page }: { page: Page }) {
  const sections = useMemo(
    () =>
      page.sections.flatMap(({ id, label, level }) => {
        if (level > 3) {
          return [];
        }
        const item = { id, label, level };
        if (id !== 'members' || !page.api?.ref) {
          return [item];
        }
        return [
          item,
          ...page.api.ref.members.map(({ name }) => ({
            id: name.toLowerCase(),
            label: name,
            level: 3,
          })),
        ];
      }),
    [page],
  );
  const [active, setActive] = useState('');
  useEffect(() => {
    const headings = sections.map(({ id }) => document.getElementById(id));
    function update() {
      const bottom =
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
      setActive(
        (bottom
          ? headings.at(-1)
          : headings.findLast((node) => node && node.getBoundingClientRect().top <= 64)
        )?.id ?? '',
      );
    }
    update();
    window.addEventListener('scroll', update);
    return () => window.removeEventListener('scroll', update);
  }, [sections]);
  return (
    <aside className="guide-outline">
      <h2>On this page</h2>
      <TableOfContents
        items={sections.map(({ id, label, level }) => ({ id, label, level }))}
        label="On this page"
        onChange={(id) => {
          window.location.hash = id;
        }}
        persistent
        side="left"
        value={active}
      />
    </aside>
  );
}

export default function Guide({ links, page }: DocumentProps) {
  const router = useRouter();
  const index = links.findIndex((link) => link.href === page.href);
  const previous = links[index - 1];
  const next = links[index + 1];
  const logo = page.date ? page.title.indexOf('fate') : -1;
  return (
    <Site active={page.chapter}>
      <main className={page.api ? 'guide api' : 'guide'} key={page.slug}>
        <Navigation links={links} page={page} />
        <article
          onClick={(event) => {
            const link = (event.target as Element).closest<HTMLAnchorElement>(
              '.nkzw-markdown a[href^="/"]',
            );
            if (
              !link ||
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.altKey ||
              event.shiftKey ||
              link.origin !== location.origin
            ) {
              return;
            }
            event.preventDefault();
            void router.visit(new URL(link.href), { viewTransition: canAnimate() });
          }}
        >
          {page.api ? (
            <Api page={page} />
          ) : (
            <>
              <h1 id={page.id}>
                {logo >= 0 ? (
                  <>
                    {page.title.slice(0, logo)}
                    <Logo />
                    {page.title.slice(logo + 'fate'.length)}
                  </>
                ) : (
                  page.title
                )}
              </h1>
              {page.date && (
                <p className="byline">
                  {page.date} by <a href="https://x.com/cnakazawa">Christoph Nakazawa</a>
                </p>
              )}
              {page.intro && (
                <div className="guide-intro">
                  <Body source={page.intro} />
                </div>
              )}
              {page.sections.map(({ body, id, label, level }) => {
                const Heading = (['h2', 'h3', 'h4', 'h5', 'h6'] as const)[level - 2];
                return (
                  <section key={id}>
                    <Heading id={id}>
                      <a href={'#' + id}>{label}</a>
                    </Heading>
                    {body && <Body source={body} />}
                  </section>
                );
              })}
              {index >= 0 && (
                <nav aria-label="More guides" className="guide-pager">
                  {previous && (
                    <SiteLink href={previous.href} rel="prev">
                      {previous.title}
                    </SiteLink>
                  )}
                  {next && (
                    <SiteLink href={next.href} rel="next">
                      {next.title}
                    </SiteLink>
                  )}
                </nav>
              )}
            </>
          )}
        </article>
        {page.sections.length > 0 && <Outline page={page} />}
      </main>
    </Site>
  );
}

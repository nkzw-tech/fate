import { defineHandler, defineHead } from 'void';
import { navigation, pages as articles, type DocumentProps } from '../src/content.ts';
import { pageHead } from '../src/head.ts';
import { apiLinks, apiPages } from '../src/reference.ts';
const pages = [...articles, ...apiPages];
export const getPrerenderPaths = () => pages.map(({ slug }) => ({ slug }));

export const loader = defineHandler((c) => {
  const page = pages.find(({ slug }) => slug === c.req.param('slug'));
  return page
    ? { links: page.chapter === 'API' ? apiLinks : navigation(page), page }
    : c.notFound();
});

export const head = defineHead<DocumentProps>((_, { page }) =>
  pageHead(
    page.href,
    [page.title, page.api?.module, 'fate'].filter(Boolean).join(' · '),
    page.description,
  ),
);

import { defineHandler, defineHead } from 'void';
import { navigation, pages, type DocumentProps } from '../src/content.ts';
import { pageHead } from '../src/head.ts';

export const getPrerenderPaths = () => pages.map(({ slug }) => ({ slug }));

export const loader = defineHandler((c) => {
  const page = pages.find(({ slug }) => slug === c.req.param('slug'));
  return page ? { links: navigation(page), page } : c.notFound();
});

export const head = defineHead<DocumentProps>((_, { page }) =>
  pageHead(page.href, page.title + ' · fate', page.description),
);

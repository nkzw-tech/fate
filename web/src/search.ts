import api from '../../docs/api/search.json?raw';
import { pages } from './content.ts';

const articles = pages.flatMap(({ href, intro, sections, title }) => {
  const label = title;
  return [
    { body: intro, href, label, title },
    ...sections.map(({ body, id, label }) => ({
      body,
      href: `${href}#${id}` as const,
      label,
      title,
    })),
  ];
});

export const entries: typeof articles = [...JSON.parse(api), ...articles];

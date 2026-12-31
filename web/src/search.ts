import { pages } from './content.ts';

export const entries = pages.flatMap(({ chapter, href, intro, sections, title }) => {
  // Index the symbol by its name so createFateServer ranks ahead of mentions in signatures.
  const label =
    chapter === 'API' ? title.replace(/^[^:]+: /, '').replace(/(?:<.*>|\(\))$/, '') : title;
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

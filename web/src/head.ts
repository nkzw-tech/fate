export function pageHead(path: string, title: string, description: string) {
  const url = 'https://fate.technology' + path;
  return {
    link: [{ href: url, rel: 'canonical' }],
    meta: [
      { content: description, name: 'description' },
      { content: title, property: 'og:title' },
      { content: description, property: 'og:description' },
      { content: path.startsWith('/posts/') ? 'article' : 'website', property: 'og:type' },
      { content: url, property: 'og:url' },
    ],
    title,
  };
}

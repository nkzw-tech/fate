import { defineConfig } from 'void/config';

export default defineConfig({
  head: {
    htmlAttrs: { lang: 'en' },
    link: [{ href: '/icon.svg', rel: 'icon' }],
    meta: [
      { charset: 'utf8' },
      { content: 'width=device-width, initial-scale=1', name: 'viewport' },
      { content: 'summary_large_image', name: 'twitter:card' },
      { content: 'https://fate.technology/og-image.png', property: 'og:image' },
      { content: '1730', property: 'og:image:width' },
      { content: '909', property: 'og:image:height' },
      { content: 'fate — A modern data client for the web.', property: 'og:image:alt' },
    ],
  },
  output: 'static',
  routing: { trailingSlash: true },
});

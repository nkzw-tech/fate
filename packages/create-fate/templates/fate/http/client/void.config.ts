import { defineConfig } from 'void/config';

export default defineConfig({
  head: {
    htmlAttrs: {
      lang: 'en',
    },
    link: [
      {
        href: '/icon.svg',
        rel: 'icon',
      },
    ],
    meta: [
      {
        charset: 'utf8',
      },
      {
        content: 'width=device-width, initial-scale=1',
        name: 'viewport',
      },
      {
        content: '#fff',
        name: 'theme-color',
      },
    ],
    title: 'fate',
  },
  routing: {
    typedRoutes: true,
  },
  target: 'node',
});

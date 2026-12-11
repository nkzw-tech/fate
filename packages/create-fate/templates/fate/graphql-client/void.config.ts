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
    ],
    title: 'fate',
    titleTemplate: '%s | fate',
  },
  routing: {
    typedRoutes: true,
  },
  worker: {
    compatibility_date: '2025-12-01',
    compatibility_flags: ['nodejs_compat', 'no_handle_cross_request_promise_resolution'],
  },
});

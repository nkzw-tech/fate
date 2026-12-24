import { defineConfig } from 'void/config';

export default defineConfig({
  head: { link: [{ href: '/icon.svg', rel: 'icon' }] },
  pages: {
    router: true,
  },
  routing: {
    typedRoutes: true,
  },
});

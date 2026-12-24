import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type HeadConfig } from 'vitepress';
import apiItems from '../docs/api/typedoc-sidebar.json';
import pkg from '../packages/fate/package.json' with { type: 'json' };
import dunkel from './theme/dunkel.json';
import licht from './theme/licht.json';

const origin = 'https://fate.technology';
const description = 'A modern data client for the web.';
const ogImage = `${origin}/og-image.png`;
const nkzwLogo = readFileSync(join(import.meta.dirname, './nkzw-logo.svg'), 'utf8');

const meta = (attribute: 'name' | 'property', value: string, content: string): HeadConfig => {
  const attributes: Record<string, string> = {};
  attributes[attribute] = value;
  attributes.content = content;
  return ['meta', attributes];
};

const guideSidebar = [
  {
    collapsed: false,
    items: [
      { link: '/guide/why-fate', text: 'Why fate?' },
      { link: '/guide/getting-started', text: 'Getting Started' },
      { link: '/guide/core-concepts', text: 'Core Concepts' },
      { link: '/guide/views', text: 'Views' },
      { link: '/guide/list-views', text: 'List Views' },
      { link: '/guide/live-views', text: 'Live Views' },
      { link: '/guide/actions', text: 'Actions' },
      { link: '/guide/client-state', text: 'Client State' },
      { link: '/guide/persistence', text: 'Persistence' },
      { link: '/guide/requests', text: 'Requests' },
      { link: '/guide/deferred-views', text: 'Deferred Views' },
      { link: '/guide/vue', text: 'Vue' },
      { link: '/guide/devtools', text: 'Devtools' },
      { link: '/guide/upgrading-to-3', text: 'Upgrading to 3.0' },
    ],
    text: 'Guide',
  },
  {
    collapsed: false,
    items: [
      { link: '/integrations/graphql', text: 'GraphQL' },
      { link: '/integrations/server', text: 'Server' },
      { link: '/integrations/graphs', text: 'Connecting fate Servers' },
      { link: '/integrations/effect', text: 'Effect and Effect UI' },
      { link: '/integrations/cloudflare', text: 'Cloudflare' },
      { link: '/integrations/void', text: 'Void' },
    ],
    text: 'Integrations',
  },
];

export default defineConfig({
  cleanUrls: true,
  description,
  head: [
    ['link', { href: '/icon.svg', rel: 'icon' }],
    meta('property', 'og:type', 'website'),
    meta('property', 'og:title', 'fate'),
    meta('property', 'og:description', description),
    meta('property', 'og:url', origin),
    meta('property', 'og:image', ogImage),
    meta('property', 'og:image:width', '1730'),
    meta('property', 'og:image:height', '909'),
    meta('property', 'og:image:type', 'image/png'),
    meta('property', 'og:image:alt', 'fate — A modern data client for the web.'),
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', 'fate'),
    meta('name', 'twitter:description', description),
    meta('name', 'twitter:image', ogImage),
    meta('name', 'twitter:image:alt', 'fate — A modern data client for the web.'),
  ],
  markdown: {
    theme: {
      dark: dunkel,
      // @ts-expect-error The custom light theme is accepted by Shiki at runtime.
      light: licht,
    },
  },
  rewrites: {
    'docs/:path*': ':path*',
    'guide/graphql-integration': 'integrations/graphql',
    'guide/server-integration': 'integrations/server',
    'guide/void-integration': 'integrations/void',
  },
  sitemap: {
    hostname: 'https://fate.technology',
  },
  // Discover pages only under docs/, excluding the fragments used to build the README.
  srcExclude: ['*.md', '!(docs)/**', 'docs/parts/**'],
  themeConfig: {
    footer: {
      copyright: `Copyright © 2025-present Nakazawa Tech`,
      message: `Released under the MIT License`,
    },
    logo: { alt: 'fate', dark: '/fate-logo-dark.svg', light: '/fate-logo.svg' },
    nav: [
      { link: '/', text: 'Home' },
      { activeMatch: '^/(guide|integrations)/', link: '/guide/why-fate', text: 'Guide' },
      { activeMatch: '^/api(?:/|$)', link: '/api', text: 'API' },
      { activeMatch: '^/posts/', link: '/posts/whats-new-in-fate-2.0', text: 'Blog' },
      {
        items: [
          {
            link: 'https://github.com/nkzw-tech/fate/releases',
            text: 'Releases',
          },
          {
            link: 'https://github.com/nkzw-tech/fate/blob/main/CONTRIBUTING.md',
            text: 'Contributing',
          },
        ],
        text: `v${pkg.version}`,
      },
    ],
    outline: {
      label: 'On this page',
    },
    search: {
      provider: 'local',
    },
    sidebar: {
      '/api': [{ collapsed: false, items: apiItems, text: 'API' }],
      '/guide/': guideSidebar,
      '/integrations/': guideSidebar,
      '/posts/': [
        {
          collapsed: false,
          items: [
            { link: '/posts/whats-new-in-fate-2.0', text: "What's new in fate 2.0?" },
            { link: '/posts/fate-1.0', text: 'fate 1.0' },
            { link: '/posts/introducing-fate', text: 'Introducing fate' },
          ],
          text: 'Blog',
        },
      ],
    },
    siteTitle: false,
    socialLinks: [
      {
        icon: {
          svg: nkzwLogo,
        },
        link: 'https://nakazawa.tech',
      },
      { icon: 'x', link: 'https://twitter.com/cnakazawa' },
      { icon: 'github', link: 'https://github.com/nkzw-tech/fate' },
    ],
  },
  title: 'fate',
  vite: {
    resolve: {
      alias: [
        {
          find: /^\.\/VPNavBarSearch\.vue$/,
          replacement: join(import.meta.dirname, 'theme/NavBarSearch.vue'),
        },
      ],
    },
  },
});

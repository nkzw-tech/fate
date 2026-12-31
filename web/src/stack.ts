export const layers = [
  {
    name: 'Application',
    projects: [
      {
        description: 'A modern data client for the web.',
        href: '/guide/why-fate/',
        name: 'fate',
        tone: 'blue',
      },
      {
        description: 'A design system for every app, interactive report and mockup.',
        href: 'https://design.nakazawa.tech',
        name: 'Apollo',
        tone: 'purple',
      },
    ],
  },
  {
    name: 'Framework',
    projects: [
      {
        description: 'Deploy your stack to Cloudflare.',
        href: 'https://void.cloud',
        name: 'Void',
        tone: 'blue',
      },
      {
        description:
          'Fast, lightweight, built on Web Standards. Support for any JavaScript runtime.',
        href: 'https://hono.dev',
        name: 'Hono',
        tone: 'pink',
      },
    ],
  },
  {
    name: 'Toolchain',
    projects: [
      {
        description: 'The Unified Toolchain for the Web.',
        href: 'https://viteplus.dev',
        name: 'Vite+',
        tone: 'purple',
      },
    ],
  },
  {
    name: 'Foundation',
    note: 'Bundled with Vite+',
    projects: [
      {
        description: 'The development server and build tool for the modern web.',
        href: 'https://vite.dev',
        name: 'Vite',
        tone: 'purple',
      },
      {
        description: 'Fast JavaScript bundling, powered by Rust.',
        href: 'https://rolldown.rs',
        name: 'Rolldown',
        tone: 'pink',
      },
      {
        description: 'Next Generation Testing Framework.',
        href: 'https://vitest.dev',
        name: 'Vitest',
        tone: 'blue',
      },
      {
        description: 'The Rust-powered engine for JavaScript tooling.',
        href: 'https://oxc.rs',
        name: 'Oxc',
        tone: 'pink',
      },
      {
        description: 'Fast, type-aware linting to catch problems early.',
        href: 'https://oxc.rs/docs/guide/usage/linter',
        name: 'Oxlint',
        tone: 'blue',
      },
      {
        description: 'Fast, consistent formatting for your whole project.',
        href: 'https://oxc.rs/docs/guide/usage/formatter',
        name: 'Oxfmt',
        tone: 'purple',
      },
    ],
  },
  {
    name: 'Shared defaults',
    projects: [
      {
        description: 'Opinionated Oxlint config with sensible defaults.',
        href: 'https://github.com/nkzw-tech/oxlint-config',
        name: '@nkzw/oxlint-config',
        tone: 'blue',
      },
      {
        description: 'An internationalization framework for JavaScript & React.',
        href: 'https://fbtee.dev',
        name: 'fbtee',
        tone: 'purple',
      },
      {
        description: 'Lightweight core JavaScript functions.',
        href: 'https://github.com/nkzw-tech/core',
        name: '@nkzw/core',
        tone: 'pink',
      },
    ],
  },
  {
    name: 'Interactive apps',
    note: 'Optional packages',
    projects: [
      {
        description:
          'Accessible React autocomplete with Unicode-aware search across local and remote data.',
        href: 'https://github.com/nkzw-tech/typeahead',
        name: '@nkzw/typeahead',
        tone: 'blue',
      },
      {
        description:
          'Play spatial sound effects and loop music without decoding the whole track at once.',
        href: 'https://github.com/nkzw-tech/audio',
        name: '@nkzw/audio',
        tone: 'pink',
      },
      {
        description:
          'Map gamepad buttons and sticks to actions and let players rebind their controls.',
        href: 'https://github.com/nkzw-tech/joymap',
        name: '@nkzw/joymap',
        tone: 'purple',
      },
    ],
  },
  {
    name: 'Developer tools',
    projects: [
      {
        description: 'A fast local diff viewer.',
        href: 'https://codiff.dev',
        name: 'Codiff',
        tone: 'blue',
      },
    ],
  },
] as const;

export const commands = 'vp create fate\ncd my-app\nvp run dev:setup\nvp run dev';

export const agentPrompt = `Set up a new project using the fate stack: React, TypeScript, fate, Apollo, Void, fbtee, and Vite+.

Read https://fate.technology, https://design.nakazawa.tech, https://void.cloud, https://fbtee.dev, and https://viteplus.dev/guide/ for current setup instructions. Use Node.js 24+ and Vite+.

Install Vite+ if it's not already installed.

Create the project in a new empty directory, using the project name I provide or my-app by default:

vp create fate -- --framework react
cd my-app
vp run dev:setup

Keep the template's full-stack Void app with the React pages router, void-fate, D1, Drizzle, and void/live for live updates. Use native Cloudflare deployment through vp exec void deploy --platform cloudflare. Preserve fbtee, Better Auth, Apollo from @nkzw/design, React Compiler, and @nkzw/oxlint-config. Follow the generated README and AGENTS.md.

Use the template's fbtee integration for translated React components, preserving its translation extraction and runtime initialization.

Run the generated project's checks, tests, and production build, fix any setup issues, then start the app with vp run dev. Tell me the local URL, what is configured, and any remaining Cloudflare deployment setup steps.`;

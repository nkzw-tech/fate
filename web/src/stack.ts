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

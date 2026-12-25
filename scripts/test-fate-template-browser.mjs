import { spawn } from 'node:child_process';
import console from 'node:console';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { pathToFileURL, URL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { chromium, expect } from '@playwright/test';

const [target, framework, template] = process.argv.slice(2);
if (!target || !['react', 'vue', 'effect'].includes(framework)) {
  throw new Error('Usage: test-fate-template-browser.mjs <project> <react|vue|effect> <template>');
}

// The server-rendered heading can appear before the page handles clicks.
const waitForPosts = (tab) =>
  expect(
    tab
      .locator('#app[data-hydrated="true"]')
      .getByRole('heading', { exact: true, name: 'Latest posts' }),
  ).toBeVisible({ timeout: 30_000 });
const likeCount = (post) => post.getByText(/^\d+ likes?$/);
const isLiveControl = (response) =>
  response.request().method() === 'POST' && new URL(response.url()).pathname === '/fate-live';

const portServer = createServer();
await new Promise((resolve, reject) => {
  portServer.once('error', reject);
  portServer.listen(0, '127.0.0.1', resolve);
});
const { port } = portServer.address();
await new Promise((resolve, reject) =>
  portServer.close((error) => (error ? reject(error) : resolve())),
);

const url = `http://localhost:${port}/`;
const projectRoot = resolve(target);
const hasBackend = existsSync(join(projectRoot, 'server'));
const servers = [];
let output = '';
let browser;
const startServer = (args, cwd, readyMessage, env = process.env) => {
  const server = spawn('vp', args, {
    cwd,
    detached: true,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(server);
  return new Promise((resolve, reject) => {
    let serverOutput = '';
    const timeout = setTimeout(() => reject(new Error('Dev server did not start.')), 60_000);
    const onOutput = (chunk) => {
      output = `${output}${chunk}`.slice(-20_000);
      serverOutput += chunk;
      if (stripVTControlCharacters(serverOutput).includes(readyMessage)) {
        clearTimeout(timeout);
        resolve();
      }
    };
    server.stdout.on('data', onOutput);
    server.stderr.on('data', onOutput);
    server.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    server.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Dev server exited with code ${code}.`));
    });
  });
};
try {
  if (hasBackend) {
    await startServer(
      [
        'exec',
        'node',
        '--no-warnings',
        '--import',
        '@oxc-node/core/register',
        '--env-file',
        '.env',
        'src/index.tsx',
      ],
      join(projectRoot, 'server'),
      'Server running on port',
      { ...process.env, NODE_ENV: 'development', OXC_TSCONFIG_PATH: '../tsconfig.json' },
    );
  }
  await startServer(
    ['dev', '--port', String(port)],
    hasBackend ? join(projectRoot, 'client') : projectRoot,
    url,
  );
  browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  if (template === 'graphql-client') {
    const { buildSchema, graphql } = await import('graphql');
    const schema = buildSchema(readFileSync(join(projectRoot, 'src/fate/schema.graphql'), 'utf8'));
    const posts = Array.from({ length: 12 }, (_, index) => ({
      id: String(index),
      likes: 0,
      title: `Post ${index}`,
    }));
    const rootValue = {
      postLike({ input }) {
        const post = posts[Number(input.id)];
        post.likes++;
        return post;
      },
      posts({ after, first }) {
        const start = after ? Number(after) + 1 : 0;
        const edges = posts.slice(start, start + first).map((node) => ({ cursor: node.id, node }));
        return {
          edges,
          pageInfo: {
            endCursor: edges.at(-1)?.cursor,
            hasNextPage: start + first < posts.length,
            hasPreviousPage: start > 0,
          },
        };
      },
    };
    await page.route('http://localhost:9000/graphql', async (route) => {
      const { query, variables } = route.request().postDataJSON();
      const result = await graphql({ rootValue, schema, source: query, variableValues: variables });
      await route.fulfill({ json: result });
    });
  }
  // Live streams stay open. Wait for the UI below to signal readiness.
  await page.goto(url);
  if (template === 'client-only') {
    const task = page.getByRole('checkbox', { name: 'Add your first task' });
    await expect(page.getByText('0 of 1 complete')).toBeVisible();
    await task.click();
    await expect(page.getByText('1 of 1 complete')).toBeVisible();
    await expect(task).toBeEnabled();
    await page.reload();
    await expect(task).toBeChecked();
    await expect(page.getByText('1 of 1 complete')).toBeVisible();
    if (framework === 'effect') {
      await page.getByRole('textbox', { name: 'Task title' }).fill('Another task');
      await page.getByRole('button', { name: 'Add task' }).click();
      await expect(page.getByText('1 of 2 complete')).toBeVisible();
      await page.getByRole('button', { name: 'Remove Another task' }).click();
      await expect(page.getByText('1 of 1 complete')).toBeVisible();
    }
  } else if (framework === 'effect') {
    const posts = page.locator('article');
    await expect(posts).toHaveCount(10, { timeout: 30_000 });
    const first = posts.first();
    const title = await first.getByRole('heading').innerText();
    const nextCount = Number.parseInt(await likeCount(first).innerText(), 10) + 1;
    const expectedLikes = `${nextCount} ${nextCount === 1 ? 'like' : 'likes'}`;
    const live = !['prisma', 'graphql-client'].includes(template);
    const observer = live ? await browser.newPage() : null;
    if (observer) {
      observer.on('pageerror', (error) => errors.push(error.message));
      // GraphQL SSE subscribes once per post. Native and Void batch the page.
      let remaining = template === 'graphql' ? await posts.count() : 1;
      await Promise.all([
        observer.waitForResponse((response) => {
          if (response.request().method() !== 'POST' || !response.ok()) {
            return false;
          }
          const { pathname } = new URL(response.url());
          if (!['/fate/live', '/fate-live', '/graphql/stream'].includes(pathname)) {
            return false;
          }
          remaining--;
          return remaining === 0;
        }),
        observer.goto(url),
      ]);
      await expect(observer.locator('article').first().getByRole('heading')).toHaveText(title);
    }
    await first.getByRole('button', { exact: true, name: 'Like' }).click();
    await expect(likeCount(first)).toHaveText(expectedLikes);
    if (observer) {
      await expect(likeCount(observer.locator('article').first())).toHaveText(expectedLikes, {
        timeout: 15_000,
      });
      await observer.close();
    }
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(page.getByRole('button', { name: 'First page' })).toBeVisible();
    await expect(posts).not.toHaveCount(0);
    await expect(page.getByRole('heading', { exact: true, name: title })).toHaveCount(0);
    await page.getByRole('button', { name: 'First page' }).click();
    await expect(first.getByRole('heading')).toHaveText(title);
    await expect(likeCount(first)).toHaveText(expectedLikes);
  } else if (framework === 'react') {
    await waitForPosts(page);
    const documentRequests = [];
    const liveControlErrors = [];
    if (!hasBackend) {
      page.on('request', (request) => {
        if (request.resourceType() === 'document') {
          documentRequests.push(request.url());
        }
      });
      page.on('response', (response) => {
        if (isLiveControl(response) && !response.ok()) {
          liveControlErrors.push(response.status());
        }
      });
    }
    const logo = page.getByRole('img', { exact: true, name: 'fate' });
    const logoX = await logo.evaluate((element) => element.getBoundingClientRect().x);
    await page.getByRole('link', { exact: true, name: 'Login' }).click();
    await page.getByRole('button', { exact: true, name: 'Sign in' }).waitFor();
    expect(await logo.evaluate((element) => element.getBoundingClientRect().x)).toBe(logoX);
    await page.locator('input[name=email]').fill('alex@example.com');
    await page.locator('input[name=password]').fill('password-alex');
    await page.getByRole('button', { exact: true, name: 'Sign in' }).click();
    await page.waitForURL(url);
    await expect(page.getByText('Logout', { exact: true })).toBeVisible();
    await waitForPosts(page);

    const observer = await browser.newPage();
    observer.on('pageerror', (error) => errors.push(error.message));
    // The Void observer must be subscribed before the other tab posts a comment.
    await Promise.all([
      !hasBackend &&
        observer.waitForResponse((response) => isLiveControl(response) && response.ok()),
      observer.goto(url),
    ]);
    await waitForPosts(observer);
    const comment = `Template browser test ${Date.now()}`;
    const form = page
      .locator('form')
      .filter({ has: page.getByRole('textbox', { name: 'Add a comment' }) })
      .first();
    const input = form.getByRole('textbox', { name: 'Add a comment' });
    await input.fill(comment);
    await input.selectText();
    await input.press('ControlOrMeta+b');
    await expect(input.locator('strong')).toHaveText(comment);
    await form.getByRole('button', { exact: true, name: 'Post comment' }).click();
    await expect(input).toHaveText('', { timeout: 30_000 });
    const searchComments = async () => {
      await observer.goto(`${url}search`);
      const search = observer.getByPlaceholder('Search comments...', { exact: true });
      // The input receives focus when React attaches its ref.
      await expect(search).toBeFocused({ timeout: 30_000 });
      await search.fill(comment);
    };
    if (hasBackend) {
      await searchComments();
    } else {
      // Live delivery can briefly overlap the optimistic comment before reconciliation.
      await expect(page.getByText(comment, { exact: true })).toHaveCount(1, { timeout: 30_000 });
      await expect(page.getByText(comment, { exact: true })).toBeVisible({ timeout: 30_000 });
    }
    await expect(observer.locator('.comment strong').filter({ hasText: comment })).toBeVisible({
      timeout: 30_000,
    });

    if (hasBackend) {
      const deleteButton = (tab) =>
        tab
          .locator('.comment')
          .filter({ hasText: comment })
          .getByRole('button', { name: 'Delete comment' });
      await expect(deleteButton(observer)).toHaveCount(0);
      const deleted = page.waitForResponse((response) => {
        const request = response.request();
        return (
          request.method() === 'POST' &&
          /comment(?:\.delete|Delete)/.test(request.url() + request.postData())
        );
      });
      await deleteButton(page).click();
      expect((await deleted).ok()).toBe(true);
      await searchComments();
      await expect(observer.getByText('No matches for', { exact: false })).toBeVisible();
    } else {
      await page.getByRole('button', { exact: true, name: 'Create post' }).click();
      const title = `Post ${Date.now()}`;
      await page.getByRole('textbox', { exact: true, name: 'Title' }).fill(title);
      const content = page.getByRole('textbox', { exact: true, name: 'Content' });
      await content.pressSequentially('A **formatted** post');
      await content.press('ControlOrMeta+Enter');
      await expect(content).toHaveText('');
      const createdPost = page.getByRole('link', { exact: true, name: title });
      const href = await createdPost.getAttribute('href');
      await observer.goto(new URL(href, url).href);
      await expect(observer.locator('.post-body strong')).toHaveText('formatted');
      await page.getByText('Logout', { exact: true }).click();
      await expect(page.getByRole('link', { exact: true, name: 'Login' }).first()).toBeVisible();
      await waitForPosts(page);
      expect(documentRequests).toEqual([]);
      expect(liveControlErrors).toEqual([]);
    }
  } else {
    await waitForPosts(page);
    const posts = page.locator('article');
    await expect(posts).toHaveCount(10);
    await page.getByRole('button', { exact: true, name: 'Load more posts' }).click();
    // The second page should complete the feed even when seeded posts share timestamps.
    const [seed] = globSync(['seedData.ts', 'server/src/*/seedData.ts'], { cwd: projectRoot });
    const { posts: seededPosts } = await import(pathToFileURL(join(projectRoot, seed)).href);
    await expect
      .poll(async () => (await posts.getByRole('link').allInnerTexts()).sort())
      .toEqual(seededPosts.map(({ title }) => title).sort());
    const firstPost = posts.first().getByRole('link');
    const title = await firstPost.innerText();
    await firstPost.click();
    await expect(page).toHaveURL(/\/post\//);
    await expect(posts).toHaveCount(1);
    await expect(posts.getByRole('link', { exact: true, name: title })).toBeVisible();
  }

  expect(errors).toEqual([]);
  console.log(`${framework} template browser checks passed.`);
} catch (error) {
  console.error(output);
  throw error;
} finally {
  await browser?.close();
  for (const server of servers) {
    if (!server.pid) {
      continue;
    }
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') {
        console.error(error);
        process.exitCode = 1;
      }
    }
  }
}

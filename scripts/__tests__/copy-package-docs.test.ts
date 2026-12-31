import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vite-plus/test';

const execFileAsync = promisify(execFile);

test('bundles guides and the matching API reference for every package that ships docs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fate-package-docs-'));
  try {
    const sources = [
      'api/client/index.md',
      'api/server/index.md',
      'api/react/index.md',
      'api/vue/index.md',
      'guide/getting-started.md',
      ...[
        'drizzle',
        'prisma',
        'persistence',
        'codegen',
        'vite',
        'receipts',
        'vue/vite',
        'react/vite',
      ].map((path) => 'api/' + path + '/index.md'),
      'guide/vue.md',
      'integrations/server.md',
    ];
    for (const source of sources) {
      const file = join(root, 'docs', source);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, '# Docs\n\n[Vue](/guide/vue#installation)\n[API](/api)\n');
    }
    const sharedApi = 'docs/api/react/types/Deferred.md';
    const referencedApi = 'docs/api/client/types/ViewRef.md';
    for (const file of [sharedApi, referencedApi]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
    }
    writeFileSync(
      join(root, sharedApi),
      '# Deferred\n\n[ViewRef](../../client/types/ViewRef.md#type-parameters)\n',
    );
    writeFileSync(
      join(root, referencedApi),
      '# ViewRef\n\n[Deferred](../../react/types/Deferred.md)\n',
    );
    writeFileSync(
      join(root, 'docs/api/vue/index.md'),
      '# Vue\n\n[Deferred](../react/types/Deferred.md)\n',
    );

    await execFileAsync(process.execPath, [join(import.meta.dirname, '../copy-package-docs.ts')], {
      cwd: root,
      timeout: 30_000,
    });

    const packages = [
      ['fate', 'api/client/index.md'],
      ['react-fate', 'api/react/index.md'],
      ['vue-fate', 'api/vue/index.md'],
    ] as const;
    for (const [packageDir, apiIndex] of packages) {
      const docs = join(root, 'packages', packageDir, 'docs');
      for (const file of [
        'index.md',
        'api/index.md',
        apiIndex,
        ...sources.filter((p) => !p.startsWith('api/')),
      ]) {
        expect(existsSync(join(docs, file)), `${packageDir}/${file}`).toBe(true);
      }
      for (const index of ['index.md', 'api/index.md']) {
        for (const [, link] of readFileSync(join(docs, index), 'utf8').matchAll(/\]\(([^)]+)\)/g)) {
          expect(
            existsSync(join(docs, dirname(index), link!)),
            `${packageDir}/${index}: ${link}`,
          ).toBe(true);
        }
      }
      expect(readFileSync(join(docs, 'guide/getting-started.md'), 'utf8')).toContain(
        '[Vue](vue.md#installation)',
      );
      expect(readFileSync(join(docs, 'guide/getting-started.md'), 'utf8')).toContain(
        '[API](../api/index.md)',
      );
    }
    expect(readFileSync(join(root, 'packages/vue-fate/docs/api/index.md'), 'utf8')).toContain(
      '[Vue](vue/index.md)',
    );
    for (const file of [sharedApi, referencedApi]) {
      expect(readFileSync(join(root, 'packages/vue-fate', file), 'utf8')).toBe(
        readFileSync(join(root, file), 'utf8'),
      );
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

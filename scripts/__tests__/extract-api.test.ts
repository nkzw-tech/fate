import { expect, test } from 'vite-plus/test';
import { modules } from '../api.ts';
import { extract } from '../extract-api.ts';

test('extracts the published API from source without duplicating re-exports or exposing implementation details', async () => {
  const { exportsByModule, references } = await extract();
  const pages = new Map(references.map((ref) => [ref.path, ref]));
  expect(new Set(references.map((r) => r.path.toLowerCase())).size).toBe(references.length);
  for (const [id] of modules) {
    expect(exportsByModule.get(id)?.length, id).toBeGreaterThan(0);
  }
  for (const ref of references) {
    expect(ref.description, ref.name).toBeTruthy();
    expect(ref.signatures.join('\n'), ref.name).not.toMatch(
      /@internal|\/node_modules\/|\bprivate /,
    );
    for (const link of ref.related) {
      expect(pages.has(link.path), link.path).toBe(true);
    }
  }
  expect(pages.get('client/view')?.imports).toEqual(
    expect.arrayContaining(['react-fate', 'vue-fate']),
  );
  expect(pages.get('client/types/FateRecord')?.signatures[0]).toContain('type FateRecord');
  expect(pages.get('client/field')?.deprecated).toBeTruthy();
  expect(pages.get('client/clientQuery')?.signatures.join(' ')).toContain('byId');
  const client = pages.get('client/FateClient')!;
  expect(client.members.find((m) => m.name === 'request')?.signature).not.toContain('revalidation');
  expect(client.members.some((m) => m.name === 'request')).toBe(true);
  expect(client.members.some((m) => m.name === 'resolveEntityType')).toBe(false);
  const request = pages.get('react/useRequest')!;
  expect(request.calls).toHaveLength(2);
  expect(request.calls[0].parameters[1].optional).toBe(true);
  expect(request.calls[1].result).toContain('undefined');
  expect(request.example).toContain('useRequest(');
  expect(pages.get('vue/useRequest')?.calls[0].result).toContain('RequestResource');
  expect(pages.get('void/prefetch/prefetchContext')?.importStatement).toBe(
    "import prefetchContext from 'void-fate/prefetch-context';",
  );
  expect(pages.get('effect/toAtom')?.calls).toHaveLength(2);
});

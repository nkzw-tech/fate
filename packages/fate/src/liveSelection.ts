import { fromPaths, isCovered } from './mask.ts';

// A change to a parent refreshes its children, and vice versa.
function matchesAny(paths: ReadonlyArray<string>) {
  if (paths.length === 1) {
    const [only] = paths;
    const prefix = `${only}.`;
    return (path: string) =>
      path === only || path.startsWith(prefix) || only.startsWith(`${path}.`);
  }
  const mask = fromPaths(paths);
  return (path: string) => isCovered(mask, path, true);
}

export function createLiveSelection(select: ReadonlyArray<string>, id = 'id') {
  const identities = select.filter((path) => path.endsWith('.id'));

  return (changed?: ReadonlyArray<string>): Array<string> | null => {
    if (!changed) {
      return null;
    }
    const changes = changed.filter(Boolean);
    if (!changes.length) {
      return [];
    }
    const selected = select.filter(matchesAny(changes));
    if (!selected.length) {
      return [];
    }

    const result = new Set(selected);
    result.add(id);
    if (identities.length && selected.length < select.length) {
      const matches = matchesAny(selected);
      for (const path of identities) {
        if (matches(path.slice(0, -3))) {
          result.add(path);
        }
      }
    }
    return [...result];
  };
}

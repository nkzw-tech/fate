// Structural ceilings apply before an optional work estimate. Count raw
// segments, including duplicates, before building any selection trees.
export const defaultMaxIds = 1000;
export const maxPathDepth = 64;
export const maxSelectionSegments = 16_384;

export function validSelection(value: unknown): value is Array<string> {
  if (!Array.isArray(value) || value.length > maxSelectionSegments) {
    return false;
  }
  let remaining = maxSelectionSegments;
  for (const path of value) {
    if (typeof path !== 'string') {
      return false;
    }
    let depth = 1;
    let index = path.indexOf('.');
    while (index >= 0) {
      if (++depth > maxPathDepth) {
        return false;
      }
      index = path.indexOf('.', index + 1);
    }
    remaining -= depth;
    if (remaining < 0) {
      return false;
    }
  }
  return true;
}

// Aliased branches and nested mixed lists share the operation's planning budget.
export const aliasBudget = Symbol('fate.aliasBudget');
export const createAliasBudget = () => ({ remaining: 64 });

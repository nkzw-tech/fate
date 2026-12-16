import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';

/**
 * Narrows nested args to the slice relevant for a particular selection path.
 */
export function getScopedArgs(args: AnyRecord | undefined, path: string): AnyRecord | undefined {
  if (!args) {
    return undefined;
  }

  const segments = path.split('.');
  let current: unknown = args;

  for (const segment of segments) {
    if (!isRecord(current)) {
      return undefined;
    }
    current = current[segment];
  }

  return isRecord(current) ? current : undefined;
}

import type { SelectionArgs } from '../types.ts';

export { getArgsAtPath as getScopedArgs } from '../args.ts';

// A nested source starts its own selection at the reference or list.
export function nestedArgs(selectionArgs: SelectionArgs | undefined, path: string) {
  if (!selectionArgs) {
    return;
  }
  const prefix = path + '.';
  let result: SelectionArgs | undefined;
  for (const key of Object.keys(selectionArgs)) {
    if (key.startsWith(prefix)) {
      (result ??= Object.create(null))[key.slice(prefix.length)] = selectionArgs[key];
    }
  }
  return result;
}

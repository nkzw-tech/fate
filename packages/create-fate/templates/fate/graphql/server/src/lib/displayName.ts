export function parseDisplayName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : '';
  return name.length >= 2 && name.length <= 50 ? name : undefined;
}

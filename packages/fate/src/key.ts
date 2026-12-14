// Prefix variable-length parts so IDs, arguments and paths can contain any delimiter.
export const keyPart = (value: string | undefined) =>
  value === undefined ? '-' : `${value.length}:${value}`;

export const keyParts = (values: ReadonlyArray<string>) => values.map(keyPart).join('');

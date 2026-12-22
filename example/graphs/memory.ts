import type { SourceDefinition, SourceRegistry } from '@nkzw/fate/server';

// Each server has its own table. Use your usual database adapter in an app.
export function memory(view: SourceDefinition['view'], rows: Array<{ id: string }>) {
  const source = { id: 'id', view };
  const registry: SourceRegistry<unknown> = new Map([
    [
      source,
      {
        byIds: async ({ ids }) => rows.filter(({ id }) => ids.includes(id)),
        connection: async ({ cursor, direction, take }) => {
          const index = rows.findIndex(({ id }) => id === cursor);
          if (direction === 'backward') {
            const end = index < 0 ? rows.length : index;
            return rows.slice(Math.max(0, end - take), end);
          }
          return rows.slice(index + 1, index + 1 + take);
        },
      },
    ],
  ]);
  return { getSource: () => source, registry };
}

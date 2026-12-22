// A single shop counter shared by every open tab. Restart the demo to reset it.
export const releases = [
  { artist: 'June Harbor', copies: 5, held: 1, id: 'drift', price: 28, title: 'Soft Focus' },
  { artist: 'Anika West', copies: 2, held: 0, id: 'pulse', price: 32, title: 'Night Signal' },
  { artist: 'Garden State', copies: 7, held: 0, id: 'bloom', price: 26, title: 'In Bloom' },
  { artist: 'Kito & The Waves', copies: 4, held: 0, id: 'echo', price: 30, title: 'Echo Park' },
  { artist: 'Leo Vale', copies: 3, held: 1, id: 'orbit', price: 34, title: 'Blue Hour' },
  { artist: 'Mira Sol', copies: 6, held: 0, id: 'solar', price: 24, title: 'Sun Room' },
];

export type Release = (typeof releases)[number];
export type Change = { delta: 1 | -1; id: string };

export function createInventory() {
  const albums = new Map(releases.map((album) => [album.id, album]));
  return {
    all: () => [...albums.values()],
    // Check the limit and write in one turn, including when two tabs
    // try to reserve the last copy at the same time.
    change({ delta, id }: Change) {
      const album = albums.get(id);
      if (!album) {
        return 'Unknown record.';
      }
      const held = album.held + delta;
      if (held > album.copies) {
        return 'The last copy is already on hold.';
      }
      if (held < 0) {
        return 'No copies left to release.';
      }
      const next = { ...album, held };
      albums.set(id, next);
      return next;
    },
  };
}
export type Inventory = ReturnType<typeof createInventory>;

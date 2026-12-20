import { expect, test } from 'vite-plus/test';
import { createLiveSelection } from '../liveSelection.ts';

test('live selection retains nested identities without selecting unrelated siblings', () => {
  const select = createLiveSelection(
    ['author.id', 'author.name', 'author.team.id', 'author.team.name', 'title', 'settings'],
    'key',
  );

  expect(select()).toBeNull();
  expect(select([])).toEqual([]);
  expect(select(['', 'authors', 'author.image'])).toEqual([]);
  expect(select(['author.name'])).toEqual(['author.name', 'key', 'author.id']);
  expect(select(['author.team', 'author.team.name', 'settings.theme'])).toEqual([
    'author.team.id',
    'author.team.name',
    'settings',
    'key',
    'author.id',
  ]);
  expect(select(['author.team.name', 'title'])).toEqual([
    'author.team.name',
    'title',
    'key',
    'author.id',
    'author.team.id',
  ]);
  expect(select(['author'])).toEqual([
    'author.id',
    'author.name',
    'author.team.id',
    'author.team.name',
    'key',
  ]);
});

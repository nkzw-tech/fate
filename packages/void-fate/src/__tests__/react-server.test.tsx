/**
 * @vitest-environment node
 */

import type { FateClient as FateClientType } from '@nkzw/fate';
import { renderToString } from 'react-dom/server';
import { useFateClient } from 'react-fate';
import { expect, test, vi } from 'vite-plus/test';
import { VoidFateClient } from '../react.tsx';

vi.mock('react-fate/client', () => ({
  createFateClient: () => ({ closeLiveSubscriptions: vi.fn() }),
}));

const render = (userId: string) => {
  let client: FateClientType<any, any> | undefined;
  const Capture = () => {
    client = useFateClient();
    return null;
  };
  renderToString(
    <VoidFateClient persistence userId={userId}>
      <Capture />
    </VoidFateClient>,
  );
  return client;
};

test('server renders never share a client, even for the same user', () => {
  const first = render('u1');
  const second = render('u1');
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  expect(second).not.toBe(first);
  expect(render('u2')).not.toBe(second);
});

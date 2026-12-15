import { createVoidFateSubscriptionHandler } from 'void-fate/server';
import { defineLiveStream } from 'void/live';
import { fateServer } from './server.ts';

export const fateStream = defineLiveStream({
  allowAnonymousControl: true,
  id: 'fate',
  onSubscribe: createVoidFateSubscriptionHandler(fateServer),
});

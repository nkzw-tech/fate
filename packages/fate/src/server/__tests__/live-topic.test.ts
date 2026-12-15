import { expect, test } from 'vite-plus/test';
import {
  liveConnectionTopic,
  liveEntityTopic,
  liveGlobalConnectionTopic,
} from '../../liveTopics.ts';
import { parseLiveTopic } from '../live-topic.ts';

test('live policy inputs match the exact published topic', () => {
  expect(parseLiveTopic(liveEntityTopic('Post', 'one: /%🚀'))).toEqual({
    id: 'one: /%🚀',
    kind: 'entity',
    type: 'Post',
  });
  expect(parseLiveTopic(liveGlobalConnectionTopic('User.posts'))).toEqual({
    kind: 'global',
    procedure: 'User.posts',
  });
  const filters = {
    q: '",string:"value',
    values: [1, 1e-7, true, false, null, undefined, BigInt(123), new Date(1000)],
  };
  const topic = liveConnectionTopic('User.posts', { after: 'cursor', filters, first: 1, id: 123 });
  expect(parseLiveTopic(topic)).toEqual({
    args: { filters, id: '123' },
    kind: 'connection',
    procedure: 'User.posts',
  });
  expect(parseLiveTopic(liveConnectionTopic('posts'))).toEqual({
    args: {},
    kind: 'connection',
    procedure: 'posts',
  });
});

test('topic keys are data and never provide inherited arguments', () => {
  const args = { ['__proto__']: { id: 'old' }, nested: { constructor: 'x' } };
  const topic = parseLiveTopic(liveConnectionTopic('posts', args));
  expect(topic).toMatchObject({ args });
  expect(topic?.kind === 'connection' && topic.args.id).toBeUndefined();
});

test('malformed and non-canonical topics fail closed', () => {
  for (const topic of [
    'entity:User:',
    'entity:User:%',
    'entity:User:1:extra',
    'entity:User:%61',
    'connection:posts:whatever',
    'connection:posts:%2A',
    'connection:: *',
    '',
    'anything:else:*',
    ...[
      'object:{"id":number:1}',
      'object:{"first":number:1}',
      'object:{"x":true}',
      'object:{"x":string:"x",}',
      'object:{"x":null,"x":null}',
      'object:{}extra',
      'array:[]',
      'object:{"id":string:"abc"',
    ].map((value) => 'connection:posts:' + encodeURIComponent(value)),
  ]) {
    expect(parseLiveTopic(topic), topic).toBeUndefined();
  }
});

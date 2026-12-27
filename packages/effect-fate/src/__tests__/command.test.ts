import { Context, Effect, Schema } from 'effect';
import { Command, Component, MessageLog, UiSchema } from 'effect/ui';
import { Locator, Story, TestHost } from 'effect/ui/testing';
import { expect, expectTypeOf, test, vi } from 'vite-plus/test';
import { command } from '../index.ts';

const Change = { delta: Schema.Literals([-1, 1]), id: Schema.String };
type Input = Schema.Struct.Type<typeof Change>;
type Reply = { error: undefined; result: number } | { error: Error; result: undefined };
class Shop extends Context.Service<Shop, { save: (input: Input) => Promise<Reply> }>()(
  'test/Shop',
) {}
const input = { delta: 1, id: 'a' } as const;

const Save = command('test/Save', Shop, {
  args: Change,
  run: (client, input) => client.save(input),
  success: Schema.Number,
});
const Message = UiSchema.TaggedEnum({ Clicked: Change, Finished: { text: Schema.String } });
const failed = vi.fn((error: typeof Save.error.Type) =>
  Message.Finished({ text: error._tag === 'Rejected' ? error.message : error._tag }),
);
const Button = Component.define({ message: Message, model: Schema.String, name: 'Button' }).make({
  init: () => 'Save',
  update: {
    Clicked: ($, { delta, id }) =>
      $.run(
        Save.make({ delta, id }).pipe(
          Command.match({
            onFailure: failed,
            onSuccess: (count) => Message.Finished({ text: count.toFixed() }),
          }),
        ),
      ),
    Finished: (_, { text }) => text,
  },
  view: (h, text) => h.el('button').on('click', Message.Clicked(input)).children(text),
});

test('the host submits once per click and keeps rejections separate from thrown errors', async () => {
  failed.mockClear();
  const save = vi
    .fn<(input: Input) => Promise<Reply>>()
    .mockResolvedValueOnce({ error: undefined, result: 0 })
    .mockResolvedValueOnce({ error: new Error('Out of stock'), result: undefined })
    .mockRejectedValueOnce(new Error('Private details'));
  const program = Effect.gen(function* () {
    const root = yield* TestHost.mount(Button, {});
    expect(save).not.toHaveBeenCalled();
    for (const [before, after] of [
      ['Save', '0'],
      ['0', 'Out of stock'],
      ['Out of stock', 'CallFailed'],
    ]) {
      Locator.fire(root.get(Locator.text(before)), 'click');
      yield* TestHost.settle;
      expect(root.text()).toBe(after);
    }
  }).pipe(Effect.scoped, Effect.provide(Save.layer), Effect.provide(TestHost.layer()));
  expectTypeOf<Effect.Services<typeof program>>().toEqualTypeOf<Shop>();
  await Effect.runPromise(Effect.provideService(program, Shop, { save }));
  expect(save.mock.calls).toEqual([[input], [input], [input]]);
  expect(failed.mock.calls.map(([error]) => error)).toStrictEqual([
    { _tag: 'Rejected', message: 'Out of stock' },
    { _tag: 'CallFailed' },
  ]);
});

test('a story can settle the command without a client', () => {
  Effect.gen(function* () {
    const story = yield* Story.make(Button, {});
    story.send(Message.Clicked(input)).expectExact(Save.make(input)).resolve(Save, 2);
    expect(story.model).toBe('2');
    story.send(Message.Clicked(input)).fail(Save, { _tag: 'Rejected', message: 'Unavailable' });
    expect(story.model).toBe('Unavailable');
  }).pipe(Effect.scoped, Effect.runSync);
});

test('an omitted success schema discards the result but preserves the logged arguments', async () => {
  const Confirm = command('test/Confirm', Shop, {
    args: Schema.Struct(Change),
    run: (client, input) => client.save(input),
  });
  const click = Confirm.make(input).pipe(
    Command.match({
      onFailure: (error) => Message.Finished({ text: error._tag }),
      onSuccess: (ack) => {
        expectTypeOf(ack).toBeVoid();
        expect(ack).toBeUndefined();
        return Message.Finished({ text: 'Saved' });
      },
    }),
  );
  expect(MessageLog.encodeCommand(click)).toMatchObject({ args: input, name: 'test/Confirm' });
  const ConfirmButton = Component.define({
    message: Message,
    model: Schema.String,
    name: 'ConfirmButton',
  }).make({
    init: () => 'Confirm',
    update: { Clicked: ($) => $.run(click), Finished: (_, { text }) => text },
    view: (h, text) => h.el('button').on('click', Message.Clicked(input)).children(text),
  });
  await Effect.gen(function* () {
    const root = yield* TestHost.mount(ConfirmButton, {});
    Locator.fire(root.get(Locator.text('Confirm')), 'click');
    yield* TestHost.settle;
    expect(root.text()).toBe('Saved');
  }).pipe(
    Effect.scoped,
    Effect.provide(Confirm.layer),
    Effect.provideService(Shop, { save: async () => ({ error: undefined, result: 42 }) }),
    Effect.provide(TestHost.layer()),
    Effect.runPromise,
  );
});

test('the schemas constrain command arguments and mutation results', () => {
  expect(Schema.is(Save.args)({ delta: 2, id: 'a' })).toBe(false);
  // @ts-expect-error only the declared deltas are accepted
  Save.make({ delta: 2, id: 'a' });
  command('test/BadResult', Shop, {
    args: Change,
    // @ts-expect-error save returns a number
    run: (client, input) => client.save(input),
    success: Schema.String,
  });
});

test('command layers require distinct literal keys', () => {
  const options = {
    args: Change,
    run: (client: typeof Shop.Service, input: Input) => client.save(input),
  };
  const Other = command('test/Other', Shop, options);
  const missing = Effect.provide(Save, Other.layer);
  expectTypeOf<Exclude<Effect.Services<typeof missing>, Shop>>().toEqualTypeOf<
    Effect.Services<typeof Save>
  >();
  const key: string = 'test/Widened';
  // @ts-expect-error a widened key would allow one command to supply another's layer
  command(key, Shop, options);
  // @ts-expect-error a dynamic suffix cannot distinguish the two command layers
  command(`test/${key}`, Shop, options);
  // @ts-expect-error a layer must identify one command
  command(key === 'a' ? 'test/Save' : 'test/Other', Shop, options);
});

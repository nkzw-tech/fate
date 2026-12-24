import type { ViewRef } from '@nkzw/fate';
import { Effect, Layer, Schema } from 'effect';
import { mutate, toAtom } from 'effect-fate';
import { Atom, AtomRegistry } from 'effect/reactivity';
import { Command, UiAtom, UiSchema } from 'effect/ui';
import { Html, BrowserHost } from 'effect/ui/html';
import { AlbumView, catalog, type Client, summary } from './client.ts';
import type { Release } from './inventory.ts';

const Change = { delta: Schema.Literals([-1, 1]), id: Schema.String };
const Message = UiSchema.TaggedEnum({ Clicked: Change, Finished: { message: Schema.String } });

export function createCounter(client: Client) {
  const request = toAtom(client.observeRequest(catalog));
  const row = Atom.family((ref: ViewRef<'Album'>) =>
    toAtom(client.observeView(AlbumView, ref, { live: true })),
  );
  const albums = UiAtom.share(
    Atom.readable((get) => {
      const state = get(request);
      if (!state.data) {
        return state.status === 'error' ? 'error' : 'loading';
      }
      const result: Array<Release> = [];
      for (const ref of state.data.albums) {
        const selected = get(row(ref));
        if (selected.status !== 'ready') {
          return 'error';
        }
        result.push(selected.data);
      }
      return result;
    }),
    { name: 'Albums' },
  );

  const save = Command.make('ChangeHold', { args: Change }, (input) =>
    mutate(() => client.mutations.changeHold({ input, view: AlbumView })).pipe(
      Effect.match({
        onFailure: (error) =>
          Message.Finished({
            message:
              error._tag === 'Rejected'
                ? error.error.message
                : 'Could not save. Check the connection.',
          }),
        onSuccess: () => Message.Finished({ message: '' }),
      }),
    ),
  );
  return Html.component({
    message: Message,
    model: Schema.String,
    name: 'Counter',
    reads: { albums },
  }).make({
    init: () => '',
    update: {
      Clicked: ($, { delta, id }) => $.run(save.make({ delta, id })),
      Finished: (_, { message }) => message,
    },
    view: (h, message) => {
      const rows = h.reads.albums;
      if (rows === 'loading') {
        return h.p('Loading records…');
      }
      if (rows === 'error') {
        return h.p('Could not load records. Reload to try again.');
      }
      const { count, held, total } = summary(rows);
      const pending = h.isRunning(save);
      return h.div.class('counter').children(
        h.section.class('records').children(
          rows.map(({ artist, copies, held, id, price, title }) => {
            const left = copies - held;
            return h.article
              .class('nkzw-panel')
              .key(id)
              .children(
                h.img.attrs({ alt: '', src: '/' + id + '.svg' }),
                h.div.class('line').children(h.h3(title), h.b('$' + price)),
                h.p(artist),
                h.div.class('line').children(
                  h.small(left ? left + ' left' : 'All held'),
                  h.button
                    .class('nkzw-button')
                    .attr('aria-label', 'Hold ' + title)
                    .disabled(!left || pending)
                    .on('click', Message.Clicked({ delta: 1, id }))
                    .children('+ Hold'),
                ),
              );
          }),
        ),
        h.aside.class('nkzw-panel').children(
          h.div.class('line').children(h.h2('Pickup crate'), h.strong(String(count))),
          h.p('Holds are shared across all counters.'),
          held.length === 0 && h.p.class('empty').children('Hold a record to add it here.'),
          held.map(({ copies, held, id, price, title }) =>
            h.div
              .key(id)
              .class('hold')
              .children(
                h.img.attrs({ alt: '', src: '/' + id + '.svg' }),
                h.div(
                  h.h3(title),
                  h.div.class('step').children(
                    h.button
                      .class('nkzw-button')
                      .attr('aria-label', 'Release ' + title)
                      .disabled(pending)
                      .on('click', Message.Clicked({ delta: -1, id }))
                      .children('−'),
                    h.span(String(held)),
                    h.button
                      .class('nkzw-button')
                      .attr('aria-label', 'Add another ' + title)
                      .disabled(held === copies || pending)
                      .on('click', Message.Clicked({ delta: 1, id }))
                      .children('+'),
                  ),
                ),
                h.b('$' + held * price),
              ),
          ),
          h.div.class('line total').children(h.span('Total on hold'), h.b('$' + total)),
          message && h.p.attr('role', 'alert').children(message),
        ),
      );
    },
  });
}
export function mount(root: HTMLElement, client: Client) {
  root.replaceChildren();
  BrowserHost.mount(createCounter(client), {}, root).pipe(
    Layer.provide(AtomRegistry.layer),
    Layer.launch,
    Effect.runFork,
  );
}

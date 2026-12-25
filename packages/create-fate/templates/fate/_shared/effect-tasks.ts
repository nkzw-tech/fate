import './style.css';
import type { ViewRef } from '@nkzw/fate';
import { Effect, Schema } from 'effect';
import { mutate, toAtom } from 'effect-fate';
import { Atom } from 'effect/reactivity';
import { Command, UiAtom, UiSchema } from 'effect/ui';
import { Html } from 'effect/ui/html';
import { getTaskClient, WorkspaceView } from './state.ts';

const client = getTaskClient();
const request = toAtom(client.observeRequest({ workspace: { view: WorkspaceView } }));
const workspace = Atom.family((ref: ViewRef<'Workspace'>) =>
  toAtom(client.observeView(WorkspaceView, ref)),
);
const tasks = UiAtom.share(
  Atom.readable((get) => {
    const state = get(request);
    if (!state.data) {
      return state.status === 'error' ? 'error' : 'loading';
    }
    return get(workspace(state.data.workspace));
  }),
  { name: 'Tasks' },
);

const Task = { id: Schema.String };
const Message = UiSchema.TaggedEnum({
  Add: {},
  Changed: { title: Schema.String },
  Finished: { clear: Schema.Boolean, error: Schema.String },
  Remove: Task,
  Toggle: Task,
});
const save = Command.make(
  'SaveTask',
  { args: { action: Schema.Literals(['add', 'remove', 'toggle']), value: Schema.String } },
  ({ action, value }) => {
    const task = client.mutations.task;
    const change =
      action === 'add'
        ? mutate(() => task.add({ input: { title: value } }))
        : mutate<unknown>(() => task[action]({ input: { id: value } }));
    return Effect.match(change, {
      onFailure: (error) =>
        Message.Finished({
          clear: false,
          error: error._tag === 'Rejected' ? error.error.message : 'Could not save task.',
        }),
      onSuccess: () => Message.Finished({ clear: action === 'add', error: '' }),
    });
  },
);

export const App = Html.component({
  message: Message,
  model: Schema.Struct({ error: Schema.String, title: Schema.String }),
  name: 'Tasks',
  reads: { tasks },
}).make({
  init: () => ({ error: '', title: '' }),
  update: {
    Add: ($) => $.run(save.make({ action: 'add', value: $.model.title })),
    Changed: ($, { title }) => ({ ...$.model, title }),
    Finished: ($, { clear, error }) => ({ error, title: clear ? '' : $.model.title }),
    Remove: ($, { id }) => $.run(save.make({ action: 'remove', value: id })),
    Toggle: ($, { id }) => $.run(save.make({ action: 'toggle', value: id })),
  },
  view: (h, { error, title }) => {
    const state = h.reads.tasks;
    if (typeof state === 'string' || state.status !== 'ready') {
      return h.p(state === 'loading' ? 'Restoring tasks…' : 'Could not load tasks.');
    }
    const pending = h.isRunning(save);
    return h.div
      .class('nkzw-panel nkzw-stack')
      .attr('data-nkzw-gap', '16')
      .children(
        h.div
          .class('intro task-heading')
          .children(h.h1('Tasks'), h.span.class('nkzw-badge').children(state.data.progress)),
        h.form.on('submit', Message.Add()).children(
          h.input
            .class('nkzw-input')
            .attr('aria-label', 'Task title')
            .attr('placeholder', 'Add a task')
            .value(title)
            .disabled(pending)
            .on('input', ({ value }) => Message.Changed({ title: value })),
          h.button
            .class('nkzw-button')
            .disabled(pending || !title.trim())
            .children('Add task'),
        ),
        error && h.p.attr('role', 'alert').children(error),
        h.ul(
          state.data.tasks.map(({ done, id, title }) =>
            h.li.key(id).children(
              h.label
                .class('nkzw-checkbox')
                .children(
                  h.input
                    .attr('type', 'checkbox')
                    .checked(done)
                    .disabled(pending)
                    .on('change', Message.Toggle({ id })),
                  h.span(title),
                ),
              h.button
                .class('nkzw-button')
                .attr('aria-label', 'Remove ' + title)
                .attr('data-variant', 'quiet')
                .disabled(pending)
                .on('click', Message.Remove({ id }))
                .children('Remove'),
            ),
          ),
        ),
      );
  },
});

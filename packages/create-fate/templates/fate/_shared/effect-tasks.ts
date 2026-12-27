import './style.css';
import type { ViewRef } from '@nkzw/fate';
import { Schema } from 'effect';
import { command, toAtom } from 'effect-fate';
import { Atom } from 'effect/reactivity';
import { Command, UiAtom, UiSchema } from 'effect/ui';
import { Html } from 'effect/ui/html';
import { createTaskClient, WorkspaceView } from './state.ts';

const taskClient = Atom.readable((get) => {
  const client = createTaskClient();
  get.addFinalizer(() => client.persistence?.dispose());
  return client;
}).pipe(Atom.keepAlive);
const request = toAtom((get) =>
  get(taskClient).observeRequest({ workspace: { view: WorkspaceView } }),
);
const workspace = Atom.family((ref: ViewRef<'Workspace'>) =>
  toAtom((get) => get(taskClient).observeView(WorkspaceView, ref)),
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

const Action = Schema.Literals(['add', 'remove', 'toggle']);
const SaveTask = command('tasks/SaveTask', Atom.get(taskClient), {
  args: { action: Action, value: Schema.String },
  run: (client, { action, value }) => {
    const task = client.mutations.task;
    return action === 'add'
      ? task.add({ input: { title: value } })
      : task[action]({ input: { id: value } });
  },
});
export const commands = SaveTask.layer;

const save = (action: typeof Action.Type, value: string) =>
  SaveTask.make({ action, value }).pipe(
    Command.match({
      onFailure: (error) =>
        Message.Finished({
          clear: false,
          error: error._tag === 'Rejected' ? error.message : 'Could not save task.',
        }),
      onSuccess: () => Message.Finished({ clear: action === 'add', error: '' }),
    }),
  );

export const App = Html.component({
  message: Message,
  model: Schema.Struct({ error: Schema.String, title: Schema.String }),
  name: 'Tasks',
  reads: { tasks },
}).make({
  init: () => ({ error: '', title: '' }),
  update: {
    Add: ($) => $.run(save('add', $.model.title)),
    Changed: ($, { title }) => ({ ...$.model, title }),
    Finished: ($, { clear, error }) => ({ error, title: clear ? '' : $.model.title }),
    Remove: ($, { id }) => $.run(save('remove', id)),
    Toggle: ($, { id }) => $.run(save('toggle', id)),
  },
  view: (h, { error, title }) => {
    const state = h.reads.tasks;
    if (typeof state === 'string' || state.status !== 'ready') {
      return h.p(state === 'loading' ? 'Restoring tasks…' : 'Could not load tasks.');
    }
    const pending = h.isRunning(SaveTask);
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

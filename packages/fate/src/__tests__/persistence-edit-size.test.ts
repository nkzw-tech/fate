import { expect, test, vi } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import { persistenceEntrySize } from '../persistence-utils.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Task = {
  __typename: 'Task';
  done: boolean;
  id: string;
  note?: string;
  project?: Project;
  title: string;
};
type Project = { __typename: 'Project'; id: string; tasks: Array<Task> };

const TaskView = view<Task>()({ done: true, id: true, title: true });
const ProjectView = view<Project>()({ id: true, tasks: { items: { node: TaskView } } });
const roots = {
  project: clientRoot('Project'),
  task: clientRoot('Task'),
  tasks: clientRoot('Task'),
};
const mutations = { check: mutation<Task, { done: boolean; id: string }, Task>('Task') };
const tasks = {
  items: Array.from({ length: 500 }, (_, index) => ({
    cursor: String(index),
    node: {
      __typename: 'Task',
      done: false,
      id: String(index),
      title: `Task ${index} `.repeat(10),
    },
  })),
  pagination: { hasNext: false, hasPrevious: false },
};

const open = (storage = memoryStorage()) => {
  const client = createClient<[typeof roots, typeof mutations]>({
    mutations,
    persistence: createPersistence({ key: 'account:1', online: () => false, storage }),
    roots,
    transport: {
      fetchById: async (type, _ids, paths) =>
        type === 'Task'
          ? [
              {
                __typename: 'Task',
                id: '1',
                note: 'Memory only',
                project: {
                  __typename: 'Project',
                  id: 'project',
                  ...([...paths].includes('project.tasks.title') && {
                    tasks: { ...tasks, items: tasks.items.slice(0, 4) },
                  }),
                },
              },
            ]
          : [{ __typename: 'Project', id: 'project', tasks }],
      fetchList: async () => tasks,
      mutateDurably: async () => {
        throw new TypeError('Offline');
      },
    },
    types: [
      { fields: { tasks: { listOf: 'Task' } }, type: 'Project' },
      {
        fields: { done: 'scalar', note: 'scalar', project: { type: 'Project' }, title: 'scalar' },
        type: 'Task',
      },
    ],
  });
  const session = client.persistence!;
  return {
    checkOff: async (id: string) => {
      const edit = client.mutations.check({
        input: { done: true, id },
        optimistic: { done: true },
      });
      edit.catch(() => {});
      await edit.locallyPersisted;
    },
    client,
    session,
    storage,
    [Symbol.dispose]: () => session.dispose(),
  };
};

/** Loads all tasks, checks one off while offline, and returns how many bytes that edit saved. */
const bytesPerEdit = async (list: 'nested' | 'root') => {
  using app = open();
  await (list === 'nested'
    ? app.client.request({ project: { id: 'project', view: ProjectView } })
    : app.client.request({ tasks: { list: TaskView } }));
  await app.checkOff('1');
  const journal = await app.storage.scan(JSON.stringify(['account:1', 'journal']));
  return journal.reduce((bytes, { key, value }) => bytes + persistenceEntrySize(key, value), 0);
};

test.each(['root', 'nested'])(
  'an edit skips unrelated rows in a pending %s list with nested selections',
  async (list) => {
    const storage = memoryStorage();
    {
      using app = open(storage);
      const task = view<Task>()({ id: true, project: { id: true }, title: true });
      await (list === 'root'
        ? app.client.request({ tasks: { list: task } })
        : app.client.request({
            project: {
              id: 'project',
              view: view<Project>()({ id: true, tasks: { items: { node: task } } }),
            },
          }));
      const read = vi.spyOn(app.client, 'readRemotePersistenceRecord');
      await app.checkOff('1');
      expect(
        read.mock.calls.filter(([id]) => id.startsWith('Task:') && id !== 'Task:1'),
      ).toHaveLength(0);
    }
    using restored = open(storage);
    await restored.session.ready;
    await restored.session.discard(restored.session.getSnapshot().mutations[0].id);
    expect(restored.client.store.read('Task:1')?.title).toBe(tasks.items[1].node.title);
  },
);

test('an edit in a root list doesn’t save the other items', async () => {
  expect(await bytesPerEdit('root')).toBeLessThan(JSON.stringify(tasks).length / 3);
});

test('an edit in a nested list saves about as much as in a root list', async () => {
  expect(await bytesPerEdit('nested')).toBeLessThan(2 * (await bytesPerEdit('root')));
});

test('a nested edit can be rolled back after a reload without the read cache', async () => {
  const storage = memoryStorage();
  {
    using app = open(storage);
    await app.client.request({ project: { id: 'project', view: ProjectView } });
    await app.checkOff('1');
    await app.session.clearCache();
  }
  using app = open(storage);
  await app.session.ready;
  expect(app.client.store.read('Task:1')?.done).toBe(true);
  await app.session.discard(app.session.getSnapshot().mutations[0].id);
  expect(app.client.store.read('Task:1')).toMatchObject(tasks.items[1].node);
});

test.each([false, true])(
  'a back-reference does not pull siblings or unsaved fields into a checkpoint (flushed=%s)',
  async (flushed) => {
    const storage = memoryStorage();
    {
      using app = open(storage);
      await app.client.request({ project: { id: 'project', view: ProjectView } });
      await app.client.request(
        { task: { id: '1', view: view<Task>()({ id: true, note: true, project: { id: true } }) } },
        { persist: { maxAge: 0 } },
      );
      if (flushed) {
        await app.session.flush();
      }
      expect(app.client.store.read('Task:1')?.note).toBe('Memory only');
      await app.checkOff('1');
      const journal = async () =>
        JSON.stringify(await storage.scan(JSON.stringify(['account:1', 'journal'])));
      expect(await journal()).not.toContain('Memory only');
      app.client.write(
        'Task',
        { id: '1', note: 'Still private', title: 'Updated' },
        new Set(['id', 'title', 'note']),
      );
      await app.session.flush();
      expect(await journal()).not.toContain('Still private');
      expect(await journal()).not.toContain('Task 2 ');
      await app.session.clearCache();
    }
    using restored = open(storage);
    await restored.session.ready;
    await restored.session.discard(restored.session.getSnapshot().mutations[0].id);
    expect(restored.client.store.read('Task:1')).toMatchObject({ done: false, title: 'Updated' });
    expect(restored.client.store.read('Task:1')?.note).toBeUndefined();
    expect(restored.client.store.read('Project:project')).toBeUndefined();
  },
);

test('a pending opt-out replaces the old request claim before the next flush', async () => {
  using app = open();
  const request = { task: { id: '1', view: view<Task>()({ id: true, note: true }) } };
  await app.client.request(request);
  await app.session.flush();
  await app.client.request(request, { mode: 'network-only', persist: { maxAge: 0 } });
  await app.checkOff('1');
  expect(
    JSON.stringify(await app.storage.scan(JSON.stringify(['account:1', 'journal']))),
  ).not.toContain('Memory only');
});

test('a path through a related record can select more fields of the edited record', async () => {
  const storage = memoryStorage();
  {
    using app = open(storage);
    await app.session.ready;
    app.client.write(
      'Task',
      {
        done: false,
        id: '1',
        project: { id: 'project', tasks: [{ id: '1', note: 'Unselected', title: 'Selected' }] },
      },
      new Set([
        'id',
        'done',
        'project.id',
        'project.tasks.id',
        'project.tasks.title',
        'project.tasks.note',
      ]),
    );
    const edit = app.client.mutations.check({
      input: { done: true, id: '1' },
      optimistic: { done: true },
      view: view<Task>()({
        id: true,
        project: { id: true, tasks: { items: { node: { id: true, title: true } } } },
      }),
    });
    edit.catch(() => {});
    await edit.locallyPersisted;
  }
  using next = open(storage);
  await next.session.ready;
  await next.session.discard(next.session.getSnapshot().mutations[0].id);
  expect(next.client.store.read('Task:1')).toMatchObject({ done: false, title: 'Selected' });
  expect(next.client.store.read('Task:1')?.note).toBeUndefined();
});

test.each([true, false])(
  'a selected list keeps its members and pagination after restart (disk only=%s)',
  async (diskOnly) => {
    const storage = memoryStorage();
    const detail = view<Task>()({
      id: true,
      project: {
        id: true,
        tasks: {
          items: { cursor: true, node: { id: true, title: true } },
          pagination: { hasNext: true },
        },
      },
    });
    const load = async (app: ReturnType<typeof open>) => {
      await app.client.request({ task: { id: '1', view: detail } });
      await app.session.flush();
    };
    if (diskOnly) {
      using app = open(storage);
      await load(app);
    }
    {
      using app = open(storage);
      if (!diskOnly) {
        await load(app);
      }
      const edit = app.client.mutations.check({
        input: { done: true, id: '1' },
        optimistic: { done: true },
        view: detail,
      });
      edit.catch(() => {});
      await edit.locallyPersisted;
      await app.session.clearCache();
    }
    using next = open(storage);
    await next.session.ready;
    expect(next.client.store.read('Task:2')?.title).toBe(tasks.items[2].node.title);
    const lists = next.client.store.getListsForField('Project:project', 'tasks');
    expect(lists[0]?.[1].cursors?.[2]).toBe('2');
    expect(lists[0]?.[1].pagination?.hasNext).toBe(false);
  },
);

test('a partial memory record still uses the saved edit value for rollback', async () => {
  const storage = memoryStorage();
  {
    using app = open(storage);
    await app.client.request({ project: { id: 'project', view: ProjectView } });
    await app.session.flush();
  }
  {
    using app = open(storage);
    await app.session.ready;
    app.client.write('Task', { id: '1', note: 'Unsaved' }, new Set(['id', 'note']));
    await app.checkOff('1');
    await app.session.clearCache();
  }
  using next = open(storage);
  await next.session.ready;
  await next.session.discard(next.session.getSnapshot().mutations[0].id);
  expect(next.client.store.read('Task:1')).toMatchObject(tasks.items[1].node);
  expect(next.client.store.read('Task:1')?.note).toBeUndefined();
});

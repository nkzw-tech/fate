import { expect, test } from 'vite-plus/test';
import { createClient } from '../client.ts';
import { mutation } from '../mutation.ts';
import { persistenceEntrySize } from '../persistence-utils.ts';
import { createPersistence } from '../persistence.ts';
import { clientRoot } from '../root.ts';
import { view } from '../view.ts';
import { memoryStorage } from './persistenceStorage.ts';

type Task = { __typename: 'Task'; done: boolean; id: string; title: string };
type Project = { __typename: 'Project'; id: string; tasks: Array<Task> };

const TaskView = view<Task>()({ done: true, id: true, title: true });
const ProjectView = view<Project>()({ id: true, tasks: { items: { node: TaskView } } });
const roots = { project: clientRoot('Project'), tasks: clientRoot('Task') };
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
      fetchById: async () => [{ __typename: 'Project', id: 'project', tasks }],
      fetchList: async () => tasks,
      mutateDurably: async () => {
        throw new TypeError('Offline');
      },
    },
    types: [
      { fields: { tasks: { listOf: 'Task' } }, type: 'Project' },
      { fields: { done: 'scalar', title: 'scalar' }, type: 'Task' },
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

test('an edit in a root list doesn’t save the other items', async () => {
  expect(await bytesPerEdit('root')).toBeLessThan(JSON.stringify(tasks).length / 3);
});

test.fails('an edit in a nested list saves about as much as in a root list', async () => {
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

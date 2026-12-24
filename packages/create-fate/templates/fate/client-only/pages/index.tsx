import { Badge, Button, Checkbox, Notice, TextField } from '@nkzw/design';
import { useState } from 'react';
import { useFateClient, useRequest, useView } from 'react-fate';
import { WorkspaceView } from '../src/state.ts';

export default function Tasks() {
  const fate = useFateClient();
  const { workspace } = useRequest({ workspace: { view: WorkspaceView } });
  const { progress, tasks } = useView(WorkspaceView, workspace);
  const [title, setTitle] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const run = async (mutate: () => Promise<{ error?: Error }>) => {
    setPending(true);
    setError('');
    try {
      const result = await mutate();
      if (result.error) {
        setError(result.error.message);
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  };

  const add = async () => {
    if (title.trim()) {
      await run(async () => {
        const result = await fate.mutations.task.add({ input: { title } });
        if (!result.error) {
          setTitle('');
        }
        return result;
      });
    }
  };

  return (
    <>
      <div className="nkzw-row nkzw-between">
        <h1>Tasks</h1>
        <Badge>{progress}</Badge>
      </div>
      <form action={add}>
        <TextField
          aria-label="Task title"
          disabled={pending}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Add a task"
          required
          value={title}
        />
        <Button disabled={pending || !title.trim()} type="submit">
          Add task
        </Button>
      </form>
      {error && <Notice title={error} tone="danger" />}
      <ul>
        {tasks.map(({ done, id, title }) => (
          <li key={id}>
            <Checkbox
              action={() => run(() => fate.mutations.task.toggle({ input: { id } }))}
              checked={done}
              disabled={pending}
              label={title}
            />
            <Button
              action={() => run(() => fate.mutations.task.remove({ input: { id } }))}
              aria-label={`Remove ${title}`}
              disabled={pending}
              variant="quiet"
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}

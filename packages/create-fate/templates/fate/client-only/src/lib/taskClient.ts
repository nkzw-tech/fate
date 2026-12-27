import { createTaskClient } from '../state.ts';

let client: ReturnType<typeof createTaskClient> | undefined;
export const getTaskClient = () => (client ??= createTaskClient());

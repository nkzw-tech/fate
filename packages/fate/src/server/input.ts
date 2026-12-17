import { z } from 'zod';
import { selectionArgs } from './connection.ts';

export const byIdInput = z.strictObject({
  ids: z.array(z.string().min(1)).nonempty(),
  select: z.array(z.string()),
  selectionArgs,
});

export type ByIdInput = z.infer<typeof byIdInput>;

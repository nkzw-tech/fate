import { z } from 'zod';
import { selectionArgs } from './connection.ts';
import { defaultMaxIds } from './selection-limits.ts';

export function createByIdInput(maxIds: number) {
  if (!Number.isSafeInteger(maxIds) || maxIds <= 0) {
    throw new Error('fate: maxIds must be a positive safe integer.');
  }
  return z.strictObject({
    ids: z.array(z.string().min(1)).nonempty().max(maxIds),
    select: z.array(z.string()),
    selectionArgs,
  });
}

export const byIdInput = createByIdInput(defaultMaxIds);

export type ByIdInput = z.infer<typeof byIdInput>;

import { z } from 'zod';

export const displayName = z
  .string()
  .trim()
  .min(2, 'Name must be at least 2 characters.')
  .max(50, 'Name must be at most 50 characters.');

export const parseDisplayName = (value: unknown) => displayName.safeParse(value).data;

import { createHonoFateHandler } from '@nkzw/fate/server';
import { fateServer } from './server.ts';

export const fateHandler = createHonoFateHandler(fateServer);

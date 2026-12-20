import { withConnection } from '@nkzw/fate/server';
import { maxPageSize, procedure } from './init.ts';

export const createConnectionProcedure = withConnection(procedure, { maxPageSize });

import { fateRoutes } from 'effect-fate/server';
import { HttpRouter } from 'effect/http';
import type { Handler } from 'hono';
import { fateServer } from './server.ts';

// Build one router for the lifetime of the server, including live subscriptions.
const router = HttpRouter.toWebHandler(fateRoutes(fateServer), { disableLogger: true });

export const fateHandler: Handler = ({ req }) => router.handler(req.raw);

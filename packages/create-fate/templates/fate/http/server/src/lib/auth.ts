import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { admin, username } from 'better-auth/plugins';
import db from '../drizzle/db.ts';
import schema from '../drizzle/schema.ts';
import { parseDisplayName } from './displayName.ts';
import { authOrigin, trustedOrigins } from './origins.ts';

const validateName = async (user: { name?: unknown }) => {
  if (user.name === undefined) {
    return;
  }
  const name = parseDisplayName(user.name);
  if (!name) {
    throw new APIError('BAD_REQUEST', { message: 'Name must be between 2 and 50 characters.' });
  }
  return { data: { name } };
};

export const auth = betterAuth({
  advanced: {
    database: {
      generateId: false,
    },
  },
  baseURL: authOrigin,
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema,
  }),
  databaseHooks: {
    user: {
      create: { before: validateName },
      update: { before: validateName },
    },
  },
  emailAndPassword: {
    autoSignIn: true,
    enabled: true,
    maxPasswordLength: 128,
    minPasswordLength: 8,
  },
  plugins: [admin(), username()],
  rateLimit: { enabled: process.env.NODE_ENV === 'production' },
  telemetry: { enabled: false },
  trustedOrigins,
});

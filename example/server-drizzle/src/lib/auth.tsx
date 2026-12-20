import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { admin, username } from 'better-auth/plugins';
import db from '../drizzle/db.ts';
import schema from '../drizzle/schema.ts';
import { authOrigin, trustedOrigins } from './origins.ts';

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

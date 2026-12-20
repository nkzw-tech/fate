import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { admin, username } from 'better-auth/plugins';
import prisma from '../prisma/prisma.tsx';
import { authOrigin, trustedOrigins } from './origins.ts';

export const auth = betterAuth({
  advanced: {
    database: {
      generateId: false,
    },
  },
  baseURL: authOrigin,
  database: prismaAdapter(prisma, {
    provider: 'postgresql',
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

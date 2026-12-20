import { APIError } from 'better-auth/api';
import { admin, username } from 'better-auth/plugins';
import { defineAuth } from 'void/auth';
import { parseDisplayName } from './src/lib/displayName.ts';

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

export default defineAuth(({ defaults }) => ({
  ...defaults,
  databaseHooks: {
    ...defaults.databaseHooks,
    user: {
      ...defaults.databaseHooks?.user,
      create: { before: validateName },
      update: { before: validateName },
    },
  },
  emailAndPassword: {
    ...defaults.emailAndPassword,
    autoSignIn: true,
    enabled: true,
    maxPasswordLength: 128,
    minPasswordLength: 8,
  },
  plugins: [admin(), username()],
  telemetry: { enabled: false },
}));

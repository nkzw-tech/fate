import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { argv } from 'node:process';

export default function createServerEnv(dir) {
  const env = join(dir, '.env');
  const example = join(dir, '.env.example');
  if (!existsSync(example) || existsSync(env)) {
    return;
  }

  const content = readFileSync(example, 'utf8').replace(
    'BETTER_AUTH_SECRET=""',
    `BETTER_AUTH_SECRET="${randomBytes(32).toString('base64')}"`,
  );
  writeFileSync(env, content, { flag: 'wx', mode: 0o600 });
}

if (import.meta.main) {
  for (const dir of argv.slice(2)) {
    createServerEnv(dir);
  }
}

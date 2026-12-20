import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { argv } from 'node:process';

export default function createServerEnv(dir, template) {
  const env = join(dir, '.env');
  const example = join(dir, '.env.example');
  if (existsSync(env) || (template !== 'void' && !existsSync(example))) {
    return;
  }

  const defaults = template === 'void' ? 'FATE_RECEIPT_KEY=""\n' : readFileSync(example, 'utf8');
  const content = defaults.replaceAll(
    /^(BETTER_AUTH_SECRET|FATE_RECEIPT_KEY)=""$/gm,
    (_, key) => `${key}="${randomBytes(32).toString('base64')}"`,
  );
  writeFileSync(env, content, { flag: 'wx', mode: 0o600 });
}

if (import.meta.main) {
  for (const dir of argv.slice(2)) {
    createServerEnv(dir);
  }
}

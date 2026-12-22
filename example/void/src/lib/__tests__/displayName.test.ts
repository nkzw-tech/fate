import { expect, test } from 'vite-plus/test';
import authConfig from '../../../auth.ts';

test('checks names on signup and account updates and leaves unrelated changes alone', async () => {
  const { databaseHooks, emailAndPassword } = authConfig({
    defaults: {},
    dialect: 'sqlite',
    env: {},
    origin: 'http://localhost',
  });
  expect(emailAndPassword.enabled).toBe(true);
  const { create, update } = databaseHooks.user;
  for (const { before } of [create, update]) {
    await expect(before({ name: ' x ' })).rejects.toMatchObject({ status: 'BAD_REQUEST' });
    await expect(before({ name: 'x'.repeat(51) })).rejects.toMatchObject({ status: 'BAD_REQUEST' });
    const name = 'x'.repeat(50);
    await expect(before({ name: ' ' + name + ' ' })).resolves.toEqual({ data: { name } });
  }
  await expect(update.before({})).resolves.toBeUndefined();
});

import { defineEnv, string } from 'void/env';

export default defineEnv({
  FATE_RECEIPT_KEY: string().optional(),
});

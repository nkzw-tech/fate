const database = URL.parse(process.env.DATABASE_URL ?? '');
if (
  (process.env.NODE_ENV && process.env.NODE_ENV !== 'development') ||
  !database ||
  !['postgres:', 'postgresql:'].includes(database.protocol) ||
  !['localhost', '127.0.0.1', '[::1]'].includes(database.hostname) ||
  database.searchParams.has('host') ||
  database.searchParams.has('hostaddr')
) {
  throw new Error('Demo data is only available on a local development database.');
}

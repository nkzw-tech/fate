import env from './env.tsx';

const localDevOriginPattern = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

const isDevelopment = process.env.NODE_ENV === 'development';

export const authOrigin = env('BETTER_AUTH_URL');
export const clientOrigin = env('CLIENT_DOMAIN');

export function checkServerOrigins() {
  if (isDevelopment || process.env.NODE_ENV === 'test') {
    return;
  }
  if (process.env.NODE_ENV !== 'production') {
    throw new Error('Set NODE_ENV to production when deploying the server.');
  }
  for (const origin of [authOrigin, clientOrigin]) {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin || origin.includes('*')) {
      throw new Error('Set BETTER_AUTH_URL and CLIENT_DOMAIN to exact HTTPS origins.');
    }
  }
}

export const trustedOrigins = [
  clientOrigin,
  ...(isDevelopment ? ['http://localhost:*', 'http://127.0.0.1:*'] : []),
];

export const resolveCorsOrigin = (origin: string) => {
  if (origin === clientOrigin || (isDevelopment && localDevOriginPattern.test(origin))) {
    return origin;
  }
};

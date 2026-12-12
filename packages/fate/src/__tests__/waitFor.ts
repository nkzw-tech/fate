import { vi } from 'vite-plus/test';

// These in-memory transports and stores usually settle within a few microtasks.
export default function waitFor<T>(assertion: () => T) {
  return vi.waitFor(assertion, { interval: 2 });
}

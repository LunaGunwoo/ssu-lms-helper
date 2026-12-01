import { beforeEach } from 'vitest';
import { setDebugEnabled } from '../src/logging';

// Existing reporter tests verify their detailed diagnostic contract.
beforeEach(() => setDebugEnabled(true));

// Native Web Locks are absent in the DOM emulators. Keep lock ordering real in tests.
const locks = new Map<string, Promise<unknown>>();
Object.defineProperty(globalThis.navigator ?? (globalThis.navigator = {} as Navigator), 'locks', {configurable:true, value:{
  request: async (name: string, work: () => Promise<unknown>) => {
    const previous = locks.get(name) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work); locks.set(name, next);
    try { return await next; } finally { if (locks.get(name) === next) locks.delete(name); }
  }
}});

let debugEnabled = false;
const prefix = '[ssu-lms-helper]';

export function setDebugEnabled(enabled: boolean) { debugEnabled = enabled; }
export const logger = {
  get debugEnabled() { return debugEnabled; },
  info(...args: unknown[]) { if (debugEnabled) console.info(prefix, ...args); },
  warn(scope: string, code: string, ...details: unknown[]) {
    console.warn(prefix, scope, code, ...(debugEnabled ? details : []));
  },
  table(rows: unknown) { if (debugEnabled) console.table(rows); },
};

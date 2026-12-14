import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/__tests__/**/*.test.ts'],
    fsModuleCache: true,
    // Several tests read the telemetry log, some through a spawned CLI that inherits this
    // environment, so an opt-out set on the developer's machine must not decide them (#498).
    env: { CHARTER_TELEMETRY: '', DO_NOT_TRACK: '' },
  },
});

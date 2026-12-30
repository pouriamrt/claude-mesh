import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    testTimeout: 15_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // cli.ts and prompt.ts need a real process and terminal; scripts/smoke.mjs runs the former.
      exclude: ['src/**/*.test.ts', 'src/cli.ts', 'src/prompt.ts'],
      thresholds: { lines: 80, functions: 80, branches: 75, statements: 80 },
    },
  },
})

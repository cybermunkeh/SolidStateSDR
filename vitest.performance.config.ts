import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['perf/**/*.performance.test.ts'],
    fileParallelism: false,
    maxWorkers: 1
  }
});

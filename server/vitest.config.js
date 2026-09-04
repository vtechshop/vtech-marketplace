import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    setupFiles: ['./tests/setup.js'],
    include: ['tests/**/*.test.js'],
    // Booting an in-memory replica set is slow on first run (it downloads a
    // mongod binary), and integration specs share one database.
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // One fork: the suite shares a single in-memory replica set. Parallel
    // forks would each boot their own mongod and race on the same collections.
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      exclude: ['src/server.js'],
    },
  },
});

import { defineConfig } from 'vitest/config'

/**
 * Separate config for the real-persistence test tier: real SQLite
 * (`better-sqlite3`) plus `tests/integration/client-storage/`, which
 * runs the client queue/cache against `fake-indexeddb` (TESTING_STANDARDS 11).
 *
 * Kept apart from `vitest.config.ts` (which scopes `tests/unit/**` only,
 * per the `tests-tooling` map) because these tests spin up an actual
 * SQLite engine per test file and apply `migrations/*.sql` — slower
 * and heavier than the pure unit tier.
 */
export default defineConfig({
  test: {
    name: 'integration',
    include: ['tests/integration/**/*.test.ts'],
    environment: 'node',
    globals: true,
    clearMocks: true,
    restoreMocks: true,
    // Real SQLite handles are not free — avoid oversubscribing workers.
    pool: 'forks',
  },
})

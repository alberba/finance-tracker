import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'
import { layer } from './vitest.shared.ts'

export default defineConfig({
  test: {
    // Three workers take as long as one per core and half the memory, and leave the machine usable.
    maxWorkers: 3,
    projects: [
      ...layer('unit', { test: { environment: 'node' } }),
      ...layer('component', { plugins: [vue()], test: { environment: 'happy-dom' } }),
      // Real persistence: SQLite (`better-sqlite3`, with `migrations/*.sql` applied) and the client
      // queue over `fake-indexeddb`. Forks, because SQLite is a native module.
      ...layer('integration', { plugins: [vue()], test: { environment: 'node', pool: 'forks' } }),
    ],
  },
})

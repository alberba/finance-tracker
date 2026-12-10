import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { createTestPinia } from '../helpers/pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/scripts/demo-mode', () => ({
  isDemoMode: vi.fn(() => false),
}))

import {
  listAll,
  openStorage,
  putEntity,
  wipeIdbCache,
  wipeOutbox,
} from '../helpers/client-storage'
import {
  resolveEntityId,
  syncCreate,
  syncRemove,
  syncSettingsUpdate,
  syncUpdate,
} from '../../src/lib/client/command-mapping'
import { useSyncStore } from '../../src/stores/sync'

const USER_ID = 'user-command-mapping-test'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only store handle, closed in afterEach
let activeStore: any = null

async function initSyncStore() {
  const store = useSyncStore()
  await store.init(USER_ID)
  // Force the store "offline" so `enqueueCommand`'s fire-and-forget
  // `flush()` never issues a real `fetch('/api/sync')` (there's no server
  // in this unit test, and Node's `fetch` against a relative URL throws,
  // which otherwise sends `flush()` into its retry/backoff loop and leaks
  // timers across tests). Nothing under test here exercises `flush()`.
  store.connection = 'offline'
  activeStore = store
  return store
}

describe('command-mapping (WP7b)', () => {
  beforeEach(async () => {
    setActivePinia(createTestPinia())
    await wipeIdbCache(USER_ID)
    await wipeOutbox(USER_ID)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    if (activeStore) {
      await activeStore.logout({ discardPending: true })
      activeStore = null
    }
    await wipeIdbCache(USER_ID)
    await wipeOutbox(USER_ID)
  })

  describe('authenticated sync', () => {
    it("syncCreate enqueues a create command carrying the entity's own identity", async () => {
      await initSyncStore()
      await syncCreate('account', 'local-acc-1', {
        name: 'Cuenta',
        kind: 'checking',
        currency: 'EUR',
        openingBalance: 10,
      })

      const outboxDb = await openStorage(USER_ID)
      const entries = await listAll(outboxDb)
      expect(entries).toHaveLength(1)
      expect(entries[0]?.command).toMatchObject({
        action: 'create',
        entityType: 'account',
        data: { name: 'Cuenta', id: 'local-acc-1' },
      })
      outboxDb.close()
    })

    it('surfaces an invalid payload as a visible error instead of an unhandled rejection (issue #138)', async () => {
      const store = await initSyncStore()

      // The per-entity intentions are always fired with `void` from the
      // domain stores (no `.catch`), so invalid data must resolve as a failed
      // enqueue instead of rejecting and becoming an unhandled rejection.
      await expect(
        syncCreate('account', 'local-acc-bad', {
          name: 'Cuenta',
          kind: 'checking',
          currency: 'EUR',
          openingBalance: 10,
          // `entityCreateSchemas.account` doesn't declare this field.
          bogusField: 'no destino',
        }),
      ).resolves.toBe(false)

      expect(store.lastError).toBeTruthy()

      const outboxDb = await openStorage(USER_ID)
      expect(await listAll(outboxDb)).toHaveLength(0)
      outboxDb.close()
    })

    it('syncUpdate resolves a cached server entity and enqueues an update with its version', async () => {
      await initSyncStore()
      const cacheDb = await openStorage(USER_ID)
      await putEntity(cacheDb, 'account', {
        id: 'server-acc-1',
        legacyId: 'local-acc-1',
        version: 3,
        name: 'Cuenta',
      })
      cacheDb.close()

      await syncUpdate('account', 'local-acc-1', { name: 'Nueva' })

      const outboxDb = await openStorage(USER_ID)
      const entries = await listAll(outboxDb)
      expect(entries).toHaveLength(1)
      expect(entries[0]?.command).toMatchObject({
        action: 'update',
        entityType: 'account',
        entityId: 'server-acc-1',
        baseVersion: 3,
        patch: { name: 'Nueva' },
      })
      outboxDb.close()
    })

    it("syncUpdate folds into a still-pending create when the entity hasn't synced yet", async () => {
      await initSyncStore()
      await syncCreate('account', 'local-acc-2', {
        name: 'Original',
        kind: 'checking',
        currency: 'EUR',
        openingBalance: 0,
      })
      await syncUpdate('account', 'local-acc-2', { name: 'Editada' })

      const outboxDb = await openStorage(USER_ID)
      const entries = await listAll(outboxDb)
      expect(entries).toHaveLength(1)
      expect(entries[0]?.command).toMatchObject({
        action: 'create',
        data: { name: 'Editada', id: 'local-acc-2' },
      })
      outboxDb.close()
    })

    it('syncUpdate enqueues nothing (and does not throw) when the entity is neither cached nor pending', async () => {
      await initSyncStore()
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await syncUpdate('account', 'unknown-id', { name: 'x' })
      warnSpy.mockRestore()

      const outboxDb = await openStorage(USER_ID)
      expect(await listAll(outboxDb)).toHaveLength(0)
      outboxDb.close()
    })

    it('syncRemove enqueues a remove for a synced entity', async () => {
      await initSyncStore()
      const cacheDb = await openStorage(USER_ID)
      await putEntity(cacheDb, 'account', {
        id: 'server-acc-3',
        legacyId: 'local-acc-3',
        version: 1,
      })
      cacheDb.close()

      await syncRemove('account', 'local-acc-3')

      const outboxDb = await openStorage(USER_ID)
      const entries = await listAll(outboxDb)
      expect(entries[0]?.command).toMatchObject({
        action: 'remove',
        entityId: 'server-acc-3',
        baseVersion: 1,
      })
      outboxDb.close()
    })

    it('syncRemove cancels a still-pending create instead of emitting a remove', async () => {
      await initSyncStore()
      await syncCreate('account', 'local-acc-4', {
        name: 'x',
        kind: 'checking',
        currency: 'EUR',
        openingBalance: 0,
      })

      await syncRemove('account', 'local-acc-4')

      const outboxDb = await openStorage(USER_ID)
      const entries = await listAll(outboxDb)
      expect(entries).toHaveLength(0)
      outboxDb.close()
    })

    it('syncSettingsUpdate enqueues a settingsUpdate command', async () => {
      await initSyncStore()
      await syncSettingsUpdate({ currency: 'USD' })
      const outboxDb = await openStorage(USER_ID)
      const entries = await listAll(outboxDb)
      expect(entries[0]?.command).toMatchObject({
        action: 'settingsUpdate',
        patch: { currency: 'USD' },
      })
      outboxDb.close()
    })

    it('resolveEntityId resolves a known ref and returns null for an unknown one', async () => {
      await initSyncStore()
      expect(await resolveEntityId('recurringRule', 'rule-1')).toBeNull()

      const cacheDb = await openStorage(USER_ID)
      await putEntity(cacheDb, 'recurringRule', {
        id: 'server-rule-1',
        legacyId: 'rule-1',
        version: 2,
      })
      cacheDb.close()

      expect(await resolveEntityId('recurringRule', 'rule-1')).toBe('server-rule-1')
    })

    it("resolves a queued account's own id without changing its create command", async () => {
      await initSyncStore()
      await syncCreate('account', 'pending-account', {
        name: 'Offline account',
        kind: 'checking',
        currency: 'EUR',
        openingBalance: 400,
      })
      const outboxDb = await openStorage(USER_ID)
      try {
        const before = await listAll(outboxDb)

        expect(await resolveEntityId('account', 'pending-account')).toBe('pending-account')
        expect(await listAll(outboxDb)).toEqual(before)
      } finally {
        outboxDb.close()
      }
    })
  })
})

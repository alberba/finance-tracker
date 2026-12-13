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
  syncCreate as syncCreateEffect,
  syncRemove as syncRemoveEffect,
  syncSettingsUpdate as syncSettingsUpdateEffect,
  syncUpdate as syncUpdateEffect,
} from '../../src/lib/client/command-mapping'
import { InvalidCommandError } from '../../src/lib/client/outbox'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'

/**
 * The intentions return effects (#625); these helpers are the store edge
 * the domain-store actions use, so the cases below keep reading as the
 * behavior they pin, not as Effect plumbing.
 */
const syncCreate = (...args: Parameters<typeof syncCreateEffect>) =>
  useSyncStore().runEffect(syncCreateEffect(...args))
const syncUpdate = (...args: Parameters<typeof syncUpdateEffect>) =>
  useSyncStore().runEffect(syncUpdateEffect(...args))
const syncRemove = (...args: Parameters<typeof syncRemoveEffect>) =>
  useSyncStore().runEffect(syncRemoveEffect(...args))
const syncSettingsUpdate = (...args: Parameters<typeof syncSettingsUpdateEffect>) =>
  useSyncStore().runEffect(syncSettingsUpdateEffect(...args))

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

    it('an intention failure arrives typed at the store, which shows it instead of an unhandled rejection (#625, issue #138)', async () => {
      const store = await initSyncStore()
      const badCreate = () =>
        syncCreateEffect('account', 'local-acc-bad', {
          name: 'Cuenta',
          kind: 'checking',
          currency: 'EUR',
          openingBalance: 10,
          // `entityCreateSchemas.account` doesn't declare this field.
          bogusField: 'no destino',
        })

      // The intention effect itself fails with the typed error: nothing is
      // swallowed inside the intention.
      await expect(useSyncStore().runEffect(badCreate())).rejects.toThrow(InvalidCommandError)

      // The per-entity intentions are always fired with `void` from the
      // domain stores (no `.catch`), so the store action that runs them
      // (`runIntention`) resolves as a failed enqueue — and shows the
      // failure — instead of rejecting into an unhandled rejection.
      await expect(useSyncStore().runIntention(badCreate(), false)).resolves.toBe(false)

      expect(store.lastError).toBeTruthy()

      const outboxDb = await openStorage(USER_ID)
      expect(await listAll(outboxDb)).toHaveLength(0)
      outboxDb.close()
    })

    it('syncUpdate enqueues with the version the intention carries, not the cached row’s (#624)', async () => {
      await initSyncStore()
      // The cache may hold a newer version (another tab/device synced first);
      // an edit must still go out with the version the person saw, so the
      // server conflicts and ADR 0003 rebases it with a notice instead of
      // silently overwriting the other change.
      const cacheDb = await openStorage(USER_ID)
      await putEntity(cacheDb, 'account', {
        id: 'server-acc-1',
        version: 99,
        name: 'Cuenta',
      })
      cacheDb.close()

      await syncUpdate('account', 'server-acc-1', { name: 'Nueva' }, 3)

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

    it('syncUpdate with a version addresses the id directly, with no cached row (#624)', async () => {
      await initSyncStore()

      await syncUpdate('account', 'server-acc-9', { name: 'Nueva' }, 7)

      const outboxDb = await openStorage(USER_ID)
      const entries = await listAll(outboxDb)
      expect(entries).toHaveLength(1)
      expect(entries[0]?.command).toMatchObject({
        action: 'update',
        entityType: 'account',
        entityId: 'server-acc-9',
        baseVersion: 7,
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

    it('syncUpdate without a captured version does not re-read the version the State carries now (#624)', async () => {
      await initSyncStore()
      // The State may carry a fresh version by the time the intention runs;
      // an edit that captured none must not silently send that one (it
      // would overwrite the other device's change without a conflict).
      useFinancialStateStore().commitState((draft) => {
        draft.accounts = [
          {
            id: 'server-acc-state',
            name: 'Cuenta',
            kind: 'cash',
            openingBalance: 0,
            version: 99,
          },
        ]
      })
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await syncUpdate('account', 'server-acc-state', { name: 'Nueva' })
      warnSpy.mockRestore()

      const outboxDb = await openStorage(USER_ID)
      try {
        expect(await listAll(outboxDb)).toHaveLength(0)
      } finally {
        outboxDb.close()
      }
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

    it('syncRemove enqueues a remove with the version the intention carries, not the cached row’s (#624)', async () => {
      await initSyncStore()
      const cacheDb = await openStorage(USER_ID)
      await putEntity(cacheDb, 'account', {
        id: 'server-acc-3',
        version: 99,
      })
      cacheDb.close()

      await syncRemove('account', 'server-acc-3', 1)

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

    it("syncCreate does not enqueue a second create for a queued account's own id", async () => {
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

        await syncCreate('account', 'pending-account', {
          name: 'Offline account',
          kind: 'checking',
          currency: 'EUR',
          openingBalance: 400,
        })
        expect(await listAll(outboxDb)).toEqual(before)
      } finally {
        outboxDb.close()
      }
    })
  })
})

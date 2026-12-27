import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { recallBenchmark, rememberBenchmark } from '../../src/lib/client/market-memory'
import { emptyReadModel } from '../../src/lib/client/sync-read-model'
import { memoryStorage } from '../helpers/memory-storage'
import {
  count,
  enqueue,
  loadCachedReadModel,
  openStorage,
  saveReadModel,
  wipeAllClientData,
} from '../helpers/client-storage'

const USER_ID = 'user-wipe-test'

/** The key database an older build may have left on the device. */
const createKeyDb = (userId: string) =>
  new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(`finance-tracker-keys:${userId}`)
    request.onsuccess = () => resolve(request.result.close())
    request.onerror = () => reject(request.error)
  })

async function databasesOf(userId: string): Promise<string[]> {
  const names = (await indexedDB.databases()).map((database) => database.name ?? '')
  return names.filter((name) => name.endsWith(`:${userId}`)).sort()
}

describe('wipeAllClientData', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
  })

  afterEach(() => vi.unstubAllGlobals())

  it('deletes the cache, outbox and key databases together', async () => {
    const cacheDb = await openStorage(USER_ID)
    await saveReadModel(cacheDb, emptyReadModel())
    cacheDb.close()

    const outboxDb = await openStorage(USER_ID)
    await enqueue(outboxDb, { action: 'noop' })
    outboxDb.close()

    await createKeyDb(USER_ID)

    await wipeAllClientData(USER_ID)

    const reopenedCache = await openStorage(USER_ID)
    expect(await loadCachedReadModel(reopenedCache)).toBeNull()
    reopenedCache.close()

    const reopenedOutbox = await openStorage(USER_ID)
    expect(await count(reopenedOutbox)).toBe(0)
    reopenedOutbox.close()
  })

  it('borra las tres bases aunque otra pestaña siga abierta', async () => {
    const userId = 'user-other-tab'
    const otherTab = await openStorage(userId)
    await createKeyDb(userId)
    expect(await databasesOf(userId)).toHaveLength(3)

    try {
      await wipeAllClientData(userId)
      expect(await databasesOf(userId)).toEqual([])
    } finally {
      otherTab.close()
    }
  })

  it('una base bloqueada no deja sin borrar las demás, y el fallo se conoce', async () => {
    const userId = 'user-blocked-cache'
    ;(await openStorage(userId)).close()
    await createKeyDb(userId)
    // A tab with an older build: it does not give up its connection.
    const blocker = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`finance-tracker-cache:${userId}`)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })

    try {
      await expect(wipeAllClientData(userId)).rejects.toThrow('Otra pestaña mantiene abierta')
      expect(await databasesOf(userId)).toEqual([`finance-tracker-cache:${userId}`])
    } finally {
      blocker.close()
    }
  })

  it('forgets the prices of the user who leaves and only theirs, also one that arrives late', async () => {
    const userId = 'user-with-prices'
    const index = { closes: [100, 110], daily: [100, 101] }
    rememberBenchmark(userId, 'msci-world:2026', 'EUR', index)
    rememberBenchmark('someone-else', 'msci-world:2026', 'EUR', index)

    await wipeAllClientData(userId)
    expect(recallBenchmark(userId, 'msci-world:2026', 'EUR')).toBeNull()

    rememberBenchmark(userId, 'msci-world:2026', 'EUR', index)
    expect(recallBenchmark(userId, 'msci-world:2026', 'EUR')).toBeNull()
    expect(recallBenchmark('someone-else', 'msci-world:2026', 'EUR')).toEqual(index)
  })
})

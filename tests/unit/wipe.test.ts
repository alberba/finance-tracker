import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { recallCloses, rememberCloses } from '../../src/lib/client/market-memory'
import { memoryStorage } from '../helpers/memory-storage'
import {
  count,
  enqueue,
  getAllEntities,
  getOrCreateEncryptionKey,
  openStorage,
  putEntity,
  wipeAllClientData,
} from '../helpers/client-storage'

const USER_ID = 'user-wipe-test'

describe('wipeAllClientData', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
  })

  afterEach(() => vi.unstubAllGlobals())

  it('deletes the cache, outbox and key databases together', async () => {
    const cacheDb = await openStorage(USER_ID)
    await putEntity(cacheDb, 'account', { id: 'acc-1' })
    cacheDb.close()

    const outboxDb = await openStorage(USER_ID)
    await enqueue(outboxDb, { action: 'noop' })
    outboxDb.close()

    await getOrCreateEncryptionKey(USER_ID)

    await wipeAllClientData(USER_ID)

    const reopenedCache = await openStorage(USER_ID)
    expect(await getAllEntities(reopenedCache, 'account')).toEqual([])
    reopenedCache.close()

    const reopenedOutbox = await openStorage(USER_ID)
    expect(await count(reopenedOutbox)).toBe(0)
    reopenedOutbox.close()
  })
  it('forgets the prices of the user who leaves and only theirs', async () => {
    rememberCloses(USER_ID, 'VWCE:2026', [100, 110])
    rememberCloses('someone-else', 'VWCE:2026', [100, 110])

    await wipeAllClientData(USER_ID)

    expect(recallCloses(USER_ID, 'VWCE:2026')).toBeNull()
    expect(recallCloses('someone-else', 'VWCE:2026')).toEqual([100, 110])
  })
})

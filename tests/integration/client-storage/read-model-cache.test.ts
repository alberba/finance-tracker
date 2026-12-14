import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'

import { emptyReadModel, parseSyncBootstrap } from '../../../src/lib/client/sync-read-model'
import type { SyncBootstrap } from '../../../src/lib/client/state-projection'
import {
  enqueue,
  getAllEntities,
  listAll,
  loadCachedReadModel,
  openStorage,
  saveReadModel,
  wipeIdbCache,
  wipeOutbox,
} from '../../helpers/client-storage'

const USER_ID = 'user-row-decoding-test'

const ACCOUNT_ROW = {
  id: 'account-1',
  name: 'Cuenta',
  kind: 'cash',
  currency: 'EUR',
  openingBalance: 250,
  isArchived: 1,
  version: 2,
}

function bootstrapWith(accounts: unknown[]): unknown {
  return { ...emptyReadModel(), revision: 3, accounts }
}

describe('caché con forma guardada (#620)', () => {
  beforeEach(async () => {
    await wipeIdbCache(USER_ID)
    await wipeOutbox(USER_ID)
  })

  async function seedCache(model: SyncBootstrap) {
    const storage = await openStorage(USER_ID)
    await saveReadModel(storage, model)
    await enqueue(storage, {
      commandId: 'queued-rename',
      action: 'update',
      entityType: 'account',
      entityId: 'account-1',
      baseVersion: 2,
      patch: { name: 'Renombrada' },
    })
    return storage
  }

  function tamperMeta(
    storage: Awaited<ReturnType<typeof openStorage>>,
    key: string,
    value: unknown,
  ) {
    return new Promise<void>((resolve, reject) => {
      const tx = storage.cache.transaction('__meta', 'readwrite')
      tx.objectStore('__meta').put({ key, value })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('tamper failed'))
    })
  }

  it('descarta el bootstrap guardado con forma antigua y conserva la cola de comandos', async () => {
    const model = parseSyncBootstrap(bootstrapWith([ACCOUNT_ROW])) as SyncBootstrap
    const storage = await seedCache(model)
    // La forma guardada en disco es de otra versión: como si la hubiera
    // escrito una build anterior a la decodificación (#620).
    await tamperMeta(storage, 'readModelShapeVersion', 0)

    const loaded = await loadCachedReadModel(storage)

    expect(loaded).toBeNull()
    expect(await getAllEntities(storage, 'account')).toEqual([])
    const queued = await listAll(storage)
    expect(queued).toHaveLength(1)
    expect(queued[0].command.commandId).toBe('queued-rename')
    storage.close()
  })

  it('descarta una caché guardada con un dato inválido en vez de pintarlo como cero', async () => {
    const model = parseSyncBootstrap(bootstrapWith([ACCOUNT_ROW])) as SyncBootstrap
    const storage = await seedCache(model)
    await tamperMeta(storage, 'bootstrap', {
      ...model,
      accounts: [{ ...model.accounts[0], openingBalance: 'mil' }],
    })

    const loaded = await loadCachedReadModel(storage)

    expect(loaded).toBeNull()
    expect(await getAllEntities(storage, 'account')).toEqual([])
    expect(await listAll(storage)).toHaveLength(1)
    storage.close()
  })
})

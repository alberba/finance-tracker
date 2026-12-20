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

  it('guarda y recarga las colecciones de solo lectura de integraciones (#659)', async () => {
    const payload = {
      ...emptyReadModel(),
      revision: 3,
      integrationConnections: [
        {
          id: 'connection-1',
          provider: 'broker-x',
          accountId: null,
          cursor: 'cursor-1',
          lastAttemptAt: null,
          lastAttemptStatus: null,
          lastError: null,
          lastSuccessAt: null,
          lastCounts: null,
          needsAttention: false,
          version: 1,
        },
      ],
      providerOperations: [
        {
          id: 'operation-1',
          connectionId: 'connection-1',
          provider: 'broker-x',
          externalId: 'ext-1',
          executedAt: '2026-06-14T09:30:00.000Z',
          timeZone: 'Europe/Madrid',
          side: 'buy',
          instrumentId: null,
          symbol: 'ABC',
          quantity: '2.5',
          unitPrice: '12.34',
          fee: '0.5',
          amount: '31.35',
          currency: 'EUR',
          compatibility: 'compatible',
          compatibilityReason: null,
          version: 1,
        },
      ],
      movementLinks: [
        {
          id: 'link-1',
          provider: 'broker-x',
          connectionId: 'connection-1',
          providerOperationId: 'operation-1',
          transactionId: 'tx-1',
          role: 'origin',
          reason: null,
          confidence: null,
          linkedAt: '2026-06-14T10:00:00.000Z',
          version: 1,
        },
      ],
    }
    const model = parseSyncBootstrap(payload) as SyncBootstrap
    const storage = await seedCache(model)

    const loaded = await loadCachedReadModel(storage)

    expect(loaded?.integrationConnections).toEqual(model.integrationConnections)
    expect(loaded?.providerOperations).toEqual(model.providerOperations)
    expect(loaded?.movementLinks).toEqual(model.movementLinks)
    expect(await getAllEntities(storage, 'providerOperation')).toHaveLength(1)
    storage.close()
  })
})

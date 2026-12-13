import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  applyRemoteChanges,
  emptyReadModel,
  parseSyncBootstrap,
} from '../../src/lib/client/sync-read-model'
import type { SyncBootstrap } from '../../src/lib/client/state-projection'
import {
  enqueue,
  getAllEntities,
  listAll,
  loadCachedReadModel,
  openStorage,
  saveReadModel,
  wipeIdbCache,
  wipeOutbox,
} from '../helpers/client-storage'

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

describe('decoding de filas del servidor (#620)', () => {
  it('decodifica los flags 0/1 y el nombre del State al entrar, no en la proyección', () => {
    const parsed = parseSyncBootstrap({
      ...emptyReadModel(),
      revision: 3,
      accounts: [ACCOUNT_ROW],
      subscriptions: [
        {
          id: 'sub-1',
          name: 'Streaming',
          amount: 10,
          accountId: 'account-1',
          categoryId: null,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-01-01',
          nextChargeDate: '2026-02-01',
          isActive: 0,
          version: 1,
        },
      ],
    })

    expect(parsed.accounts[0]).toEqual(
      expect.objectContaining({ id: 'account-1', openingBalance: 250, archived: true }),
    )
    expect(parsed.accounts[0]).not.toHaveProperty('isArchived')
    expect(parsed.subscriptions[0]).toEqual(expect.objectContaining({ id: 'sub-1', active: false }))
    expect(parsed.subscriptions[0]).not.toHaveProperty('isActive')
  })

  it('decodifica el instrumento del catálogo a su forma del State al entrar (#620)', () => {
    const parsed = parseSyncBootstrap({
      ...emptyReadModel(),
      revision: 3,
      instruments: [
        {
          id: 'catalog-1',
          symbol: 'VWCE',
          normalizedSymbol: 'VWCE',
          assetClass: 'etf',
          currency: 'EUR',
          provider: 'yahoo',
          quoteSymbol: 'VWCE.DE',
          userInstrument: { id: 'tracking-1', instrumentId: 'catalog-1' },
          quotes: [{ price: 120, currency: 'EUR', quotedAt: '2026-01-01T00:00:00.000Z' }],
        },
      ],
    })

    expect(parsed.instruments?.[0]).toEqual(
      expect.objectContaining({
        id: 'catalog-1',
        symbol: 'VWCE',
        type: 'etf',
        market: '',
        currency: 'EUR',
        provider: 'yahoo',
        quoteSymbol: 'VWCE.DE',
      }),
    )
    expect(parsed.instruments?.[0]).not.toHaveProperty('assetClass')
  })

  it('rechaza un instrumento del catálogo con un tipo fuera del dominio en vez de proyectarlo a mano', () => {
    expect(() =>
      parseSyncBootstrap({
        ...emptyReadModel(),
        revision: 3,
        instruments: [
          {
            id: 'catalog-1',
            symbol: 'VWCE',
            assetClass: 'bond',
            currency: 'EUR',
            userInstrument: { id: 'tracking-1' },
          },
        ],
      }),
    ).toThrow('El bootstrap recibido no es válido.')
  })

  it('rechaza un bootstrap de red con un campo del tipo equivocado en vez de proyectarlo como 0', () => {
    expect(() =>
      parseSyncBootstrap(bootstrapWith([{ ...ACCOUNT_ROW, openingBalance: '250' }])),
    ).toThrow('El bootstrap recibido no es válido.')
  })

  it('rechaza un cambio remoto cuyo payload no decodifica a la forma de su entidad', () => {
    expect(() =>
      applyRemoteChanges(
        emptyReadModel(),
        [
          {
            entityType: 'account',
            entityId: 'account-1',
            changeType: 'update',
            payload: JSON.stringify({ ...ACCOUNT_ROW, openingBalance: 'mil' }),
          },
        ],
        1,
      ),
    ).toThrow('Entidad remota inválida.')
  })
})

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

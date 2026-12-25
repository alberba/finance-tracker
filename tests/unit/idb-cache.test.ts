import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  advanceReadModel,
  getAllEntities,
  getRevision,
  loadCachedReadModel,
  openStorage,
  putEntity,
  saveReadModel,
  setRevision,
  wipeIdbCache,
} from '../helpers/client-storage'
import { emptyReadModel } from '../../src/lib/client/sync-read-model'

const USER_ID = 'user-idb-cache-test'

describe('idb-cache', () => {
  beforeEach(async () => {
    await wipeIdbCache(USER_ID)
  })

  it('persists the sync revision cursor', async () => {
    const db = await openStorage(USER_ID)
    await setRevision(db, 42)
    expect(await getRevision(db)).toBe(42)
    db.close()
  })

  it('avanzar el cursor de otra pestaña no deja su copia sin lo que solo tiene esta', async () => {
    const [mine, theirs] = [await openStorage(USER_ID), await openStorage(USER_ID)]
    const account = { id: 'acc-1', name: 'Nómina', kind: 'cash', openingBalance: 0, version: 1 }
    const model = { ...emptyReadModel(), accounts: [account] } as ReturnType<typeof emptyReadModel>
    await saveReadModel(mine, model)
    // Otra pestaña, que aún no ha recibido la cuenta, guarda su copia encima.
    await saveReadModel(theirs, emptyReadModel())

    await advanceReadModel(mine, model, 1)

    expect(await loadCachedReadModel(mine)).toMatchObject({
      revision: 1,
      accounts: [{ id: 'acc-1' }],
    })
    mine.close()
    theirs.close()
  })

  it('una copia atrasada no pisa a la que solo avanzó el cursor', async () => {
    const db = await openStorage(USER_ID)
    const model = emptyReadModel()
    await saveReadModel(db, model)
    await advanceReadModel(db, model, 5)

    expect((await saveReadModel(db, { ...emptyReadModel(), revision: 3 })).revision).toBe(5)
    db.close()
  })

  it('scopes storage per user id', async () => {
    const dbA = await openStorage(USER_ID)
    const dbB = await openStorage(`${USER_ID}-other`)
    await putEntity(dbA, 'account', { id: 'acc-1' })
    expect(await getAllEntities(dbB, 'account')).toEqual([])
    dbA.close()
    dbB.close()
    await wipeIdbCache(`${USER_ID}-other`)
  })
})

// @vitest-environment happy-dom
/** Lo que el servidor rechaza se dice una vez, con cuántos cambios son y cuáles. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as accounts from '../../../../src/db/repositories/accounts'
import * as transactions from '../../../../src/db/repositories/transactions'
import { runWithDb } from '../../../../src/db/database'
import type { SyncEntityType } from '../../../../src/lib/server/sync/command-schemas'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useMovementsStore } from '../../../../src/stores/movements'
import { startRoundTrip, type RoundTrip } from './harness'

describe('round trip: cambios que el servidor rechaza', () => {
  let trip: RoundTrip

  beforeEach(async () => {
    trip = await startRoundTrip(async (db, userId) => {
      const currency = 'EUR'
      for (const id of ['banco', 'hucha']) {
        await runWithDb(
          db,
          accounts.create(userId, { id, name: id, kind: 'cash', currency, openingBalance: 100 }),
        )
      }
      await runWithDb(
        db,
        accounts.createCategory(userId, { id: 'casa', name: 'Casa', kind: 'expense' }),
      )
      await runWithDb(
        db,
        transactions.create(userId, {
          id: 'gasto',
          accountId: 'banco',
          categoryId: 'casa',
          type: 'expense',
          date: '2026-06-01',
          description: 'Super',
          amount: 50,
          currency,
        }),
      )
    })
  })

  afterEach(() => trip.cleanup())

  const removedElsewhere = (entityType: SyncEntityType, entityId: string) =>
    trip.asOtherDevice([
      { commandId: `otro-${entityId}`, action: 'remove', entityType, entityId, baseVersion: 1 },
    ])

  function spend(description: string): void {
    useMovementsStore().addTransaction({
      date: '2026-06-10',
      month: 6,
      type: 'expense',
      description,
      accountId: 'hucha',
      categoryId: 'casa',
      amount: 10,
    })
  }

  /** Makes changes without a connection and sends them once it is back. */
  async function sendLater(change: () => void, queued: number): Promise<void> {
    trip.setOffline(true)
    change()
    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(queued))
    trip.setOffline(false)
    await trip.syncStore.syncNow()
    expect(await trip.pending()).toEqual([])
  }

  it.each([
    [
      ['uno'],
      'No se ha guardado un movimiento: uno (la cuenta indicada no existe o no pertenece al usuario).',
    ],
    [['uno', 'dos', 'tres'], 'No se han guardado 3 movimientos: uno, dos y tres.'],
    // More than fit in one batch: the second one adds to the notice of the first.
    [
      ['uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete'],
      'No se han guardado 7 movimientos: uno, dos, tres y 4 más.',
    ],
    [['uno', ''], 'No se han guardado 2 movimientos: uno y Casa.'],
  ])(
    'dice cuáles de los gastos %j no se guardaron en una cuenta ya borrada',
    async (names, notice) => {
      await removedElsewhere('account', 'hucha')

      await sendLater(() => names.forEach(spend), names.length)

      expect(trip.syncStore.unsavedNotice).toBe(notice)
      expect(useFinancialStateStore().transactions.map((row) => row.id)).toEqual(['gasto'])
    },
  )

  it('junta lo que no se pudo crear con lo que no se pudo cambiar, y se olvida al cerrarlo', async () => {
    await removedElsewhere('account', 'hucha')
    await removedElsewhere('transaction', 'gasto')

    await sendLater(() => {
      const [movement] = useFinancialStateStore().transactions
      spend('uno')
      useMovementsStore().saveEdit('gasto', { ...movement, amount: '75' })
    }, 2)
    expect(trip.syncStore.unsavedNotice).toBe('No se han guardado 2 cambios: uno y Super.')

    trip.syncStore.dismissUnsaved()
    expect(trip.syncStore.unsavedNotice).toBe('')
  })

  it('no avisa al borrar aquí lo que otro dispositivo ya había borrado', async () => {
    await removedElsewhere('transaction', 'gasto')

    await sendLater(() => useMovementsStore().deleteTransaction('gasto'), 1)

    expect(trip.syncStore.unsavedNotice).toBe('')
    expect(useFinancialStateStore().transactions).toEqual([])
  })
})

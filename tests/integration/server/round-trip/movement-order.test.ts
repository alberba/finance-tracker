import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runWithDb } from '../../../../src/db/database'
import * as accounts from '../../../../src/db/repositories/accounts'
import type { Transaction } from '../../../../src/scripts/types'
import { useMovementsStore } from '../../../../src/stores/movements'
import { useUiStore } from '../../../../src/stores/ui'
import { startRoundTrip, type RoundTrip } from './harness'

let trip: RoundTrip

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 5, 15, 10) })
  // Ids start with random letters: these make the order by id the opposite of the one written.
  let draw = 0.9
  vi.spyOn(Math, 'random').mockImplementation(() => (draw -= 0.01))
  trip = await startRoundTrip(async (db, userId) => {
    await runWithDb(
      db,
      accounts.create(userId, {
        id: 'banco',
        name: 'Banco',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
  })
})

afterEach(() => {
  trip.cleanup()
  vi.useRealTimers()
})

function write(description: string): Promise<boolean> {
  vi.setSystemTime(Date.now() + 60_000)
  return useMovementsStore().addTransaction({
    date: '2026-06-15',
    month: 6,
    type: 'expense',
    accountId: 'banco',
    categoryId: null,
    description,
    amount: 10,
  })
}

/** The registry on June 2026: a client that just started shows the year of its clock. */
function rows(): Transaction[] {
  Object.assign(useUiStore().ui, { txYear: 2026, txFilterMonth: 6 })
  return useMovementsStore().monthGroups.flatMap((group) => group.rows)
}

function listed(): string[] {
  return rows().map((tx) => tx.description)
}

it('los gastos de un mismo día salen del último apuntado al primero, antes y después de enviarse', async () => {
  await write('pan')
  await trip.reload()
  await write('café')
  await trip.reload()
  trip.setOffline(true)
  await write('cine')
  await write('taxi')

  const written = ['taxi', 'cine', 'café', 'pan']
  expect(listed()).toEqual(written)
  await trip.reloadOffline()
  expect(listed()).toEqual(written)

  trip.setOffline(false)
  // The server creates each one at its own time.
  vi.useRealTimers()
  await trip.reload()
  await trip.reboot()
  expect(listed()).toEqual(written)
})

it('no saltan mientras la cola se envía a trozos ni al deshacer un borrado', async () => {
  await write('pan')
  await trip.reload()
  trip.setOffline(true)
  const names = ['uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete']
  for (const name of names) await write(name)
  const written = [...names.toReversed(), 'pan']

  const rest = trip.holdSync((commands) => JSON.stringify(commands).includes('seis'))
  trip.setOffline(false)
  vi.useRealTimers()
  void trip.syncStore.syncNow()
  await rest.entered
  expect(listed()).toEqual(written)
  rest.release()
  await trip.reload()

  const movements = useMovementsStore()
  const bread = rows().find((tx) => tx.description === 'pan')!
  await movements.deleteTransaction(bread.id)
  await movements.restoreTransaction(bread)
  const restored = ['pan', ...names.toReversed()]
  expect(listed()).toEqual(restored)
  await trip.reload()
  expect(listed()).toEqual(restored)
})

it('los apuntados sin conexión conservan su orden aunque el servidor los guarde en el mismo milisegundo', async () => {
  trip.setOffline(true)
  const names = ['uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete']
  for (const name of names) await write(name)

  // The clock stands still from here on: the server creates them all at the same instant.
  trip.setOffline(false)
  await trip.reload()
  await trip.reboot()
  expect(listed()).toEqual(names.toReversed())
})

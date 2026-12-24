/**
 * Un cargo de suscripción se identifica por su suscripción y su fecha: aunque
 * dos clientes lo apunten, o uno se cierre a medias, el servidor guarda un solo
 * movimiento y todos los clientes acaban enseñando ese.
 */

import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithDb } from '../../../../src/db/database'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as subscriptionsRepository from '../../../../src/db/repositories/subscriptions'
import * as transactionsRepository from '../../../../src/db/repositories/transactions'
import { applySyncBatch } from '../../../../src/lib/server/sync/apply-command'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useMovementsStore } from '../../../../src/stores/movements'
import { useSyncStore } from '../../../../src/stores/sync'
import { createTestPinia } from '../../../helpers/pinia'
import { startRoundTrip, type RoundTrip } from './harness'

const DUE = '2026-09-14'

describe('round trip: cargos de suscripción', () => {
  let trip: RoundTrip

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-09-13T10:00:00Z')
    trip = await startRoundTrip(async (db, userId) => {
      await runWithDb(
        db,
        accountsRepository.create(userId, {
          id: 'revolut',
          name: 'Revolut',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      await runWithDb(
        db,
        subscriptionsRepository.create(userId, {
          id: 'netflix',
          name: 'Netflix',
          accountId: 'revolut',
          amount: 15,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: DUE,
          nextChargeDate: DUE,
        }),
      )
    })
    vi.setSystemTime('2026-09-14T10:00:00Z')
  })

  afterEach(() => {
    trip.cleanup()
    vi.useRealTimers()
  })

  const storedCharges = () =>
    runWithDb(trip.testDb.db, transactionsRepository.listByUser(trip.userId))
  const storedSubscription = async () =>
    (await runWithDb(trip.testDb.db, subscriptionsRepository.listByUser(trip.userId)))[0]

  const charge = (id: string, extra: Record<string, unknown> = {}) => ({
    commandId: `charge-${id}`,
    action: 'create' as const,
    entityType: 'transaction' as const,
    data: {
      id,
      accountId: 'revolut',
      type: 'expense',
      date: DUE,
      description: 'Netflix',
      amount: 15,
      currency: 'EUR',
      subscriptionId: 'netflix',
      subscriptionChargeDate: DUE,
      ...extra,
    },
  })
  const send = async (command: ReturnType<typeof charge>) =>
    (await runWithDb(trip.testDb.db, applySyncBatch(trip.userId, [command as never]))).results[0]

  /** Abre una pestaña nueva; `write` decide qué pasa con cada escritura de sus cargos. */
  function openTab(
    write: (publish: () => Promise<unknown>, count: number) => Promise<unknown> = (publish) =>
      publish(),
  ) {
    const pinia = createTestPinia()
    setActivePinia(pinia)
    const sync = useSyncStore(pinia)
    const publish = sync.runIntention
    let count = 0
    sync.runIntention = ((...args: Parameters<typeof publish>) =>
      write(() => publish(...args), ++count)) as typeof publish
    return { pinia, sync, state: useFinancialStateStore(pinia), started: sync.init(trip.userId) }
  }

  it('dos pestañas que arrancan a la vez dejan un solo cargo, el mismo en las dos', async () => {
    await trip.syncStore.dispose()
    // La primera ya ha decidido cobrar, y no ha escrito, cuando la segunda cobra.
    let resume = () => {}
    const paused = new Promise<void>((resolve) => (resume = resolve))
    const first = openTab((publish) => paused.then(publish))
    await vi.waitFor(() => expect(first.state.transactions).toHaveLength(1))
    const second = openTab()
    await second.started
    setActivePinia(first.pinia)
    resume()
    await first.started

    const tabs = [first, second]
    await vi.waitFor(async () => {
      for (const { sync } of tabs) await sync.syncNow()
      expect(await trip.pending()).toEqual([])
    })
    const stored = await storedCharges()
    expect(stored.map(({ date }) => date)).toEqual([DUE])
    expect((await storedSubscription()).nextChargeDate).toBe('2026-10-14')
    for (const { sync, state } of tabs) {
      expect(state.transactions.map(({ id }) => id)).toEqual([stored[0].id])
      await sync.dispose()
    }
  })

  it('cerrar la página entre el cargo y la nueva fecha no lo cobra otra vez al volver', async () => {
    await trip.syncStore.dispose()
    // La página se cierra tras la primera escritura: la segunda no llega nunca.
    const closing = openTab((publish, count) => (count === 1 ? publish() : new Promise(() => {})))
    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(1))
    await closing.sync.dispose()
    expect((await storedSubscription()).nextChargeDate).toBe(DUE)

    await trip.reboot()
    const reopened = await trip.reload()

    expect(await storedCharges()).toHaveLength(1)
    expect(reopened.transactions).toHaveLength(1)
    expect((await storedSubscription()).nextChargeDate).toBe('2026-10-14')

    // Borrado por el usuario, tampoco vuelve.
    useMovementsStore().deleteTransaction(reopened.transactions[0].id)
    await trip.reload()
    expect((await trip.reload()).transactions).toEqual([])
    expect(await storedCharges()).toEqual([])
  })

  /** Arranca una pestaña cuyo cargo sale cuando otro dispositivo ya ha guardado el suyo. */
  async function chargeAfterOtherDevice(date = DUE) {
    const gate = trip.holdSync()
    const starting = trip.reboot()
    await gate.entered
    const other = charge('otro', { date, subscriptionChargeDate: date })
    expect((await send(other)).status).toBe('applied')
    return {
      id: useFinancialStateStore().transactions.find((item) => item.date === date)!.id,
      finish: async () => {
        gate.release()
        await starting
        return trip.reload()
      },
    }
  }

  it('borrar el cargo propio mientras se envía borra el que guardó el otro dispositivo', async () => {
    const { id, finish } = await chargeAfterOtherDevice()
    useMovementsStore().deleteTransaction(id)

    expect((await finish()).transactions).toEqual([])
    expect(await storedCharges()).toEqual([])
  })

  it('editar el cargo propio cuya respuesta se perdió edita el que guardó el otro dispositivo', async () => {
    const { id, finish } = await chargeAfterOtherDevice()
    trip.loseNextResponse()
    useMovementsStore().saveEdit(id, {
      date: DUE,
      accountId: 'revolut',
      type: 'expense',
      categoryId: null,
      description: 'Netflix Premium',
      amount: '20',
    })

    expect((await finish()).transactions).toMatchObject([
      { id: 'otro', description: 'Netflix Premium', amount: 20 },
    ])
  })

  it.each(['edita', 'borra'])(
    'lo que el usuario %s antes de que su cargo salga se aplica al que guardó el otro dispositivo',
    async (action) => {
      // Siete cargos vencidos: el último no cabe en el primer envío, que está retenido.
      vi.setSystemTime('2027-03-14T10:00:00Z')
      const { id, finish } = await chargeAfterOtherDevice('2027-03-14')
      const movements = useMovementsStore()
      if (action === 'borra') movements.deleteTransaction(id)
      else {
        movements.saveEdit(id, {
          date: '2027-03-14',
          accountId: 'revolut',
          type: 'expense',
          categoryId: null,
          description: 'Netflix Premium',
          amount: '20',
        })
      }
      await vi.waitFor(async () => {
        const published = await trip.syncStore.readMovementPublications([id])
        expect(published.get(id)?.generation).toBe(2)
      })
      expect(trip.commandBatches().flat()).toHaveLength(5)

      const last = (await finish()).transactions.filter(({ date }) => date === '2027-03-14')
      expect(last).toMatchObject(
        action === 'borra' ? [] : [{ id: 'otro', description: 'Netflix Premium', amount: 20 }],
      )
      expect(await storedCharges()).toHaveLength(action === 'borra' ? 6 : 7)
    },
  )

  it('un cargo editado, o cuya suscripción se borró, sigue siendo ese cargo', async () => {
    const [{ id }] = (await trip.reload()).transactions
    const movements = useMovementsStore()
    movements.saveEdit(id, {
      date: '2026-09-20',
      accountId: 'revolut',
      type: 'expense',
      categoryId: null,
      description: 'Netflix',
      amount: '12',
    })
    movements.deleteSubscription('netflix')
    const state = await trip.reload()
    expect(state.subscriptions).toEqual([])
    expect(state.transactions).toMatchObject([{ id, date: '2026-09-20', amount: 12 }])

    const late = await send(charge('tarde'))
    expect(late).toMatchObject({ status: 'noop', entityId: id, entity: { id, amount: 12 } })
    expect(await storedCharges()).toHaveLength(1)
  })

  it('deshacer el borrado de un cargo lo devuelve como ese mismo cargo', async () => {
    const [movement] = (await trip.reload()).transactions
    const movements = useMovementsStore()
    movements.deleteTransaction(movement.id)
    const restoredId = movements.restoreTransaction(movement)
    expect((await trip.reload()).transactions.map(({ id }) => id)).toEqual([restoredId])

    expect(await send(charge('tarde'))).toMatchObject({ status: 'noop', entityId: restoredId })
  })

  it('los cargos sin clave de un cliente anterior se guardan sin chocar entre sí', async () => {
    for (const id of ['viejo-1', 'viejo-2']) {
      const sent = await send(
        charge(id, { subscriptionId: undefined, subscriptionChargeDate: undefined }),
      )
      expect(sent).toMatchObject({ status: 'applied', entity: { subscriptionId: null } })
    }
  })
})

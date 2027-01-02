// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runWithDb } from '../../../../src/db/database'
import * as transactionsRepository from '../../../../src/db/repositories/transactions'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useMovementsStore } from '../../../../src/stores/movements'
import { useRecurringStore } from '../../../../src/stores/recurring'
import { confirmInTwoSteps } from '../../../helpers/two-step-confirmation'
import { seedRentPending, startRoundTrip, type RoundTrip } from './harness'

const CASH = 'one-command-cash'
const RENT = 'pending-rent'

type Sent = { commandId: string; action: string; entityType?: string; data?: { id?: string } }

let trip: RoundTrip

beforeEach(async () => {
  Object.assign(window, { __FINANCE_TODAY__: '2026-02-02' })
  trip = await startRoundTrip(async (db, userId) => {
    await seedRentPending(db, userId, CASH)
  })
  await trip.reload()
  trip.setOffline(true)
})

afterEach(() => {
  trip.cleanup()
  delete (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
})

const queued = async () => (await trip.pending()) as Array<{ command: Sent }>
const sent = () => trip.commandBatches().flat() as Sent[]
const stored = () =>
  runWithDb(trip.testDb.db, transactionsRepository.listByUser(trip.userId)).then((rows) =>
    rows.map(({ id, amount, description }) => ({ id, amount, description })),
  )
const rent = () => useRecurringStore().pendingMovements.find(({ id }) => id === RENT)

async function confirm(edit?: { amount?: number; description?: string }): Promise<string> {
  const outcome = await useRecurringStore().confirmPending(RENT, edit)
  if (!outcome.accepted) throw new Error(`No se aceptó: ${outcome.reason}`)
  return outcome.transactionId
}

/** Changes the amount of a movement as the person would, from its sheet. */
async function editAmount(id: string, amount: string): Promise<void> {
  const movement = useFinancialStateStore().transactions.find((item) => item.id === id)!
  expect(await useMovementsStore().saveEdit(id, { ...movement, amount })).toBe(true)
}

async function reconnect() {
  trip.setOffline(false)
  return trip.reload()
}

const skipElsewhere = () =>
  trip.asOtherDevice([
    {
      commandId: 'otro-salta',
      action: 'update',
      entityType: 'pendingMovement',
      entityId: RENT,
      baseVersion: 1,
      patch: { status: 'skipped' },
    },
  ])

const confirmElsewhere = () =>
  trip.asOtherDevice([
    {
      commandId: 'otro-confirma',
      action: 'confirmOccurrence',
      occurrenceId: RENT,
      recurringRuleId: 'rule-rent',
      dueDate: '2026-02-01',
      occurrence: {},
      transaction: {
        id: 'otro-tx',
        accountId: CASH,
        categoryId: useRecurringStore().rules[0].categoryId,
        type: 'expense',
        date: '2026-02-01',
        description: 'Alquiler',
        amount: 900,
        currency: 'EUR',
      },
    },
  ])

describe('confirmar un vencimiento en un solo comando', () => {
  it('si otro dispositivo lo saltó, no guarda nada y lo dice una sola vez', async () => {
    await confirm()
    await skipElsewhere()

    trip.setOffline(false)
    await vi.waitFor(async () => {
      await trip.syncStore.syncNow()
      expect(await trip.intents()).toEqual([])
    })

    expect(trip.syncStore.unsavedNotice).toBe(
      'No se ha guardado un movimiento: Alquiler (el vencimiento ya se había omitido o cancelado).',
    )
    expect(rent()?.status).toBe('skipped')
    expect(useFinancialStateStore().transactions).toEqual([])
    await trip.reload()
    expect(trip.syncStore.unsavedNotice).toBe('')
    expect(await stored()).toEqual([])
  })

  it('editar su movimiento antes de enviarlo también llega al servidor', async () => {
    const id = await confirm({ amount: 925 })
    await editAmount(id, '940')

    expect((await trip.reloadOffline()).transactions).toMatchObject([{ id, amount: 940 }])
    await reconnect()

    expect(await stored()).toMatchObject([{ id, amount: 940 }])
    expect(rent()).toMatchObject({ status: 'confirmed', transactionId: id })
    expect(trip.syncStore.unsavedNotice).toBe('')
  })

  it('si otro dispositivo lo confirmó antes, lo que se editó aquí va a su movimiento', async () => {
    const id = await confirm()
    await editAmount(id, '940')
    await confirmElsewhere()
    const held = trip.holdSync()
    trip.setOffline(false)
    void trip.syncStore.syncNow()
    await held.entered
    // Already downloaded and still unanswered: paid once, with the other device's movement.
    const shown = useFinancialStateStore().transactions.map((movement) => movement.id)
    held.release()
    await trip.reload()

    expect(shown).toEqual(['otro-tx'])

    expect(await stored()).toMatchObject([{ id: 'otro-tx', amount: 940 }])
    expect(trip.syncStore.unsavedNotice).toBe('')
  })

  it('en cuanto el servidor contesta se ve con su movimiento, aunque falle la descarga', async () => {
    const id = await confirm({ amount: 925 })
    trip.failChangesAfterNextSync()
    trip.setOffline(false)
    await vi.waitFor(async () => {
      await trip.syncStore.syncNow()
      expect(await trip.pending()).toEqual([])
    })

    expect(rent()).toMatchObject({ status: 'confirmed', transactionId: id })
    expect(useFinancialStateStore().transactions).toMatchObject([{ id, amount: 925 }])
  })

  it('si el vencimiento no llegó al servidor, reintentar espera a que llegue y entonces la guarda', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-03-02' })
    await useRecurringStore().refreshPending()
    const march = useRecurringStore().pendingMovements.find(
      ({ occurrenceDate }) => occurrenceDate === '2026-03-01',
    )!
    const outcome = await useRecurringStore().confirmPending(march.id)
    const occurrence = (await queued()).find(
      ({ command }) => command.action === 'create' && command.entityType === 'pendingMovement',
    )!
    trip.rejectSyncCommand(occurrence.command.commandId, 'Rechazada.')
    trip.setOffline(false)
    await trip.syncStore.syncNow()
    await trip.syncStore.syncNow()
    const before = sent().filter(({ action }) => action === 'confirmOccurrence').length

    expect(before).toBe(1)
    await useRecurringStore().retryConfirmation(march.id)
    await trip.syncStore.syncNow()
    expect(sent().filter(({ action }) => action === 'confirmOccurrence')).toHaveLength(before)
    expect(await stored()).toEqual([])

    await useRecurringStore().retryRuleWrite('rule-rent')
    await trip.reload()
    await trip.reload()
    expect(await stored()).toMatchObject([
      { id: outcome.accepted && outcome.transactionId, amount: 900 },
    ])
  })

  it('borrar su movimiento antes de enviarlo lo deja por confirmar, y se puede confirmar otra vez', async () => {
    const id = await confirm({ amount: 925 })
    expect(await useMovementsStore().deleteTransaction(id)).toBe(true)
    expect((await trip.reloadOffline()).transactions).toEqual([])

    const undone = await reconnect()
    expect(undone.transactions).toEqual([])
    expect(rent()?.status).toBe('pending')

    const again = await confirm({ amount: 950 })
    await trip.reload()
    expect(await stored()).toMatchObject([{ id: again, amount: 950 }])
    expect(rent()).toMatchObject({ status: 'confirmed', transactionId: again })
  })

  it('tras un rechazo, confirmar con otro importe guarda el nuevo y no el rechazado', async () => {
    await confirm({ amount: 925 })
    const [{ command }] = await queued()
    trip.rejectSyncCommand(command.commandId, 'Rechazada.')
    trip.setOffline(false)
    await trip.syncStore.syncNow()
    await trip.reload()
    expect(trip.syncStore.failedIntentCount).toBe(1)

    await confirm({ amount: 950 })
    await trip.reload()

    expect(await stored()).toMatchObject([{ amount: 950 }])
    expect(trip.syncStore.failedIntentCount).toBe(0)
  })
})

describe('confirmaciones que dejó una versión anterior', () => {
  it('sin enviar, sale en un solo comando con lo que se editó después', async () => {
    const id = await confirmInTwoSteps(trip.userId, RENT, { amount: 925 }, { sent: false })
    await editAmount(id, '940')
    await trip.reloadOffline()

    expect((await queued()).map(({ command }) => command.action)).toEqual(['confirmOccurrence'])
    await reconnect()

    expect(sent().some(({ entityType }) => entityType === 'transaction')).toBe(false)
    expect(await stored()).toMatchObject([{ id, amount: 940 }])
    expect(rent()).toMatchObject({ status: 'confirmed', transactionId: id })
    expect(await trip.intents()).toEqual([])
  })

  it('sin enviar y saltado en otro dispositivo, tampoco guarda el movimiento', async () => {
    await confirmInTwoSteps(trip.userId, RENT, undefined, { sent: false })
    await skipElsewhere()

    await reconnect()

    expect(await stored()).toEqual([])
    expect(rent()?.status).toBe('skipped')
  })

  it.each([
    ['en camino al cerrar la app', true],
    ['a la espera de reintentarlo', 'waiting'],
  ] as const)(
    'enviado sin saber si llegó, %s, repite el mismo comando',
    async (_case, sentState) => {
      const id = await confirmInTwoSteps(trip.userId, RENT, { amount: 925 }, { sent: sentState })
      const [{ command }] = await queued()
      await trip.reloadOffline()
      expect((await queued())[0].command.commandId).toBe(command.commandId)

      await reconnect()

      expect(sent().filter(({ data }) => data?.id === id)).toMatchObject([
        { commandId: command.commandId, action: 'create' },
      ])
      expect(sent().some(({ action }) => action === 'confirmOccurrence')).toBe(false)
      expect(await stored()).toMatchObject([{ id, amount: 925 }])
      expect(rent()).toMatchObject({ status: 'confirmed', transactionId: id })
    },
  )

  it('con el movimiento ya guardado y borrado en otro dispositivo, no lo vuelve a crear', async () => {
    const id = await confirmInTwoSteps(trip.userId, RENT, { amount: 925 })
    const link = trip.holdSync((commands) =>
      (commands as Sent[]).some(({ entityType }) => entityType === 'pendingMovement'),
    )
    trip.setOffline(false)
    void trip.syncStore.syncNow()
    await link.entered
    await trip.asOtherDevice([
      {
        commandId: 'otro-borra',
        action: 'remove',
        entityType: 'transaction',
        entityId: id,
        baseVersion: 1,
      },
    ])
    link.release()

    await trip.reload()
    const state = await trip.reload()

    expect(await stored()).toEqual([])
    expect(state.transactions).toEqual([])
    expect(rent()?.status).toBe('pending')
    expect(trip.syncStore.failedIntentCount).toBe(0)
  })
})

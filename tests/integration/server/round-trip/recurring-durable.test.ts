// @vitest-environment happy-dom
import { getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as accounts from '../../../../src/db/repositories/accounts'
import * as integrations from '../../../../src/db/repositories/integrations'
import * as pendingRepository from '../../../../src/db/repositories/pending-movements'
import * as rules from '../../../../src/db/repositories/recurring-rules'
import * as transactionsRepository from '../../../../src/db/repositories/transactions'
import * as market from '../../../../src/db/repositories/market'
import { runWithDb } from '../../../../src/db/database'
import { resolveOccurrence } from '../../../../src/lib/server/recurring/resolve-occurrence'
import { createTestPinia } from '../../../helpers/pinia'
import { confirmInTwoSteps } from '../../../helpers/two-step-confirmation'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useRecurringStore } from '../../../../src/stores/recurring'
import { useSyncStore } from '../../../../src/stores/sync'
import { seedRentPending, startRoundTrip, type RoundTrip } from './harness'

const ACCOUNT_ID = 'confirm-checking'
const SAVINGS_ID = 'confirm-savings'
const BROKER_ID = 'confirm-broker'

interface Seeded {
  accountId: string
  savingsId: string
  ruleId: string
  pendingId: string
  savingPendingId: string
}

let trip: RoundTrip
let seeded: Seeded
let seededAccountId = ''
let secondTab: ReturnType<typeof useSyncStore> | null = null

function pendingConfirmationIntent(views: Awaited<ReturnType<RoundTrip['intents']>>) {
  return views.find((view) => view.intent.state !== undefined)
}

async function waitForIntent(
  predicate: (view: Awaited<ReturnType<RoundTrip['intents']>>[number]) => boolean,
) {
  return vi.waitFor(
    async () => {
      const views = await trip.intents()
      const view = pendingConfirmationIntent(views)
      expect(view).toBeDefined()
      expect(predicate(view!)).toBe(true)
      return view!
    },
    { timeout: 5000, interval: 20 },
  )
}

async function waitForQueuedCommands(count: number) {
  return vi.waitFor(
    async () => {
      const queued = await trip.pending()
      expect(queued).toHaveLength(count)
      return queued as Array<{
        seq: number
        command: { commandId: string; action: string }
        intent?: { intentId: string; step: string }
      }>
    },
    { timeout: 5000, interval: 20 },
  )
}

/** The `commandId` of every confirmation sent, in order. */
function sentConfirmations(): string[] {
  return (trip.commandBatches().flat() as Array<{ commandId: string; action: string }>).flatMap(
    ({ action, commandId }) => (action === 'confirmOccurrence' ? [commandId] : []),
  )
}

function confirmFirstPending(edit?: Record<string, unknown>) {
  const recurring = useRecurringStore()
  const pending = recurring.openPendingMovements.find((item) => item.type !== 'saving')
  if (!pending) throw new Error('No hay pendiente que confirmar')
  return recurring.confirmPending(pending.id, edit as never)
}

type SeedDb = Parameters<NonNullable<Parameters<typeof startRoundTrip>[0]>>[0]

/** The savings and broker accounts, plus the monthly saving rule and its open occurrence. */
async function seedSavingPending(db: SeedDb, userId: string, accountId: string) {
  const savings = await runWithDb(
    db,
    accounts.create(userId, {
      id: SAVINGS_ID,
      name: 'Ahorro',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  await runWithDb(
    db,
    accounts.create(userId, {
      // The broker's own id (#624): the investment scenario references it by
      // id, and a reference is only an id — an invented one is rejected.
      id: BROKER_ID,
      name: 'Broker',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 500,
    }),
  )
  await runWithDb(db, accounts.createCategory(userId, { name: 'Cripto', kind: 'investment' }))
  const btc = await runWithDb(
    db,
    market.createInstrument({
      symbol: 'BTC',
      market: 'cripto',
      type: 'crypto',
      currency: 'EUR',
    }),
  )
  await runWithDb(db, market.createUserInstrument(userId, { instrumentId: btc.id }))
  const savingCategory = await runWithDb(
    db,
    accounts.createCategory(userId, { name: 'Fondo de emergencia', kind: 'saving' }),
  )
  const savingRule = await runWithDb(
    db,
    rules.create(userId, {
      id: 'rule-saving',
      name: 'Ahorro mensual',
      type: 'saving',
      accountId,
      destinationAccountId: savings.id,
      categoryId: savingCategory.id,
      amount: 200,
      currency: 'EUR',
      frequency: 'monthly',
      startDate: '2026-01-01',
      lastExecutionDate: '2026-01-01',
      nextRunDate: '2026-02-01',
    }),
  )
  await runWithDb(
    db,
    pendingRepository.create(userId, {
      id: 'pending-saving',
      recurringRuleId: savingRule.id,
      accountId,
      destinationAccountId: savings.id,
      categoryId: savingCategory.id,
      amount: 200,
      currency: 'EUR',
      dueDate: '2026-02-01',
      type: 'saving',
      description: 'Ahorro mensual',
      status: 'pending',
    }),
  )
  return savings.id
}

/**
 * Boots the client over the shared rent pending; `withSavings` adds what only
 * the destination-account and investment scenarios use.
 */
async function bootConfirmationTrip(withSavings: boolean): Promise<void> {
  secondTab = null
  let savingsId = SAVINGS_ID
  trip = await startRoundTrip(async (db, userId) => {
    const rent = await seedRentPending(db, userId, ACCOUNT_ID)
    if (withSavings) savingsId = await seedSavingPending(db, userId, rent.accountId)
    seededAccountId = rent.accountId
  })
  await trip.reload()
  const recurring = useRecurringStore()
  seeded = {
    accountId: seededAccountId,
    savingsId,
    ruleId: recurring.rules.find((item) => item.type === 'expense')!.id,
    pendingId: recurring.openPendingMovements.find((item) => item.type === 'expense')!.id,
    savingPendingId:
      recurring.openPendingMovements.find((item) => item.type === 'saving')?.id ?? '',
  }
}

afterEach(async () => {
  await secondTab?.dispose()
  secondTab = null
  trip.cleanup()
})

describe('confirmación recurrente durable (#492)', () => {
  beforeEach(() => bootConfirmationTrip(false))

  it('acepta sin conexión, conserva la edición al recargar y confirma una sola vez', async () => {
    trip.setOffline(true)
    const outcome = await confirmFirstPending({ amount: 925, description: 'Alquiler ajustado' })
    expect(outcome.accepted).toBe(true)
    if (!outcome.accepted) throw new Error('No se aceptó')
    const transactionId = outcome.transactionId

    const queued = await waitForQueuedCommands(1)
    expect(queued[0].command).toMatchObject({
      action: 'confirmOccurrence',
      occurrenceId: seeded.pendingId,
      transaction: { id: transactionId },
    })
    const { commandId } = queued[0].command

    // A reload while offline keeps the accepted edit, the movement identity
    // and the queue; it must not decide the confirmation again.
    const offlineState = await trip.reloadOffline()
    expect(offlineState.transactions).toHaveLength(1)
    expect(offlineState.transactions[0]).toMatchObject({
      id: transactionId,
      amount: 925,
      description: 'Alquiler ajustado',
      date: '2026-02-01',
    })
    expect(offlineState.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      transactionId,
      amount: 925,
      description: 'Alquiler ajustado',
    })
    const afterReload = await waitForQueuedCommands(1)
    expect(afterReload[0].command.commandId).toBe(commandId)

    // A stale button or a second render repeats the confirmation.
    const repeated = await useRecurringStore().confirmPending(seeded.pendingId, { amount: 1 })
    expect(repeated).toEqual({ accepted: true, transactionId })
    expect(useFinancialStateStore().transactions).toHaveLength(1)

    trip.setOffline(false)
    const synced = await trip.reload()
    expect(synced.transactions).toHaveLength(1)
    expect(synced.transactions[0]).toMatchObject({ id: transactionId, amount: 925 })
    expect(synced.pendingMovements[0]).toMatchObject({ status: 'confirmed', transactionId })
    expect(await trip.pending()).toHaveLength(0)
    expect(sentConfirmations()).toEqual([commandId])
    expect(await trip.intents()).toEqual([])
  })

  it('cerrada la aplicación con la confirmación de camino, la reenvía con el mismo comando', async () => {
    trip.setOffline(true)
    const outcome = await confirmFirstPending({ amount: 925 })
    expect(outcome.accepted).toBe(true)
    if (!outcome.accepted) throw new Error('No se aceptó')

    const [{ command }] = await waitForQueuedCommands(1)
    const held = trip.holdSync()
    trip.setOffline(false)
    void trip.syncStore.syncNow()
    await held.entered
    trip.setOffline(true)
    await trip.syncStore.dispose()
    held.release()
    const offlineState = await trip.reloadOffline()
    expect(offlineState.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      transactionId: outcome.transactionId,
    })
    const afterReload = (await trip.pending()) as Array<{ command: { commandId: string } }>
    expect(afterReload).toHaveLength(1)
    expect(afterReload[0].command.commandId).toBe(command.commandId)

    const synced = await trip.reload()
    expect(synced.transactions).toHaveLength(1)
    expect(synced.transactions[0].id).toBe(outcome.transactionId)
    expect(synced.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      transactionId: outcome.transactionId,
    })
  })

  it('una respuesta perdida reenvía el mismo commandId y no duplica el movimiento', async () => {
    trip.setOffline(true)
    const outcome = await confirmFirstPending({ amount: 925 })
    expect(outcome.accepted).toBe(true)
    if (!outcome.accepted) throw new Error('No se aceptó')
    const queued = await waitForQueuedCommands(1)
    const { commandId } = queued[0].command

    // The server applies it, then the response is lost: the client
    // must resend the same command instead of publishing a new attempt.
    trip.loseNextResponse()
    trip.setOffline(false)
    await trip.syncStore.syncNow()

    const state = await trip.reload()
    expect(state.transactions).toHaveLength(1)
    expect(state.transactions[0].id).toBe(outcome.transactionId)
    expect(state.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      transactionId: outcome.transactionId,
    })
    expect(sentConfirmations()).toEqual([commandId, commandId])
    expect(await trip.pending()).toHaveLength(0)
  })

  it('un rechazo definitivo queda visible y el reintento usa otro comando con el mismo movimiento', async () => {
    trip.setOffline(true)
    const outcome = await confirmFirstPending({ amount: 925 })
    expect(outcome.accepted).toBe(true)
    if (!outcome.accepted) throw new Error('No se aceptó')
    const [refused] = await waitForQueuedCommands(1)
    trip.rejectSyncCommand(refused.command.commandId, 'La cuenta ya no existe.')

    trip.setOffline(false)
    await trip.syncStore.syncNow()
    const failed = await waitForIntent((intent) => intent.intent.state === 'failed')
    expect(failed.intent.failure).toContain('ya no existe')
    expect(await trip.pending()).toHaveLength(0)
    const offlineState = await trip.reload()
    // The rejected movement is not presented as a real transaction: the
    // pending stays open with the failure visible, and the reservation keeps
    // the accepted values for the explicit retry.
    expect(offlineState.pendingMovements[0].status).toBe('pending')
    expect(offlineState.transactions).toHaveLength(0)

    // Explicit retry: another command attempt, same reserved movement id.
    const retried = await useRecurringStore().retryConfirmation(seeded.pendingId)
    expect(retried).toEqual({ accepted: true, transactionId: outcome.transactionId })
    const requeued = await waitForQueuedCommands(1)
    expect(requeued[0].command).toMatchObject({
      action: 'confirmOccurrence',
      transaction: { id: outcome.transactionId },
    })
    expect(requeued[0].command.commandId).not.toBe(refused.command.commandId)

    const synced = await trip.reload()
    expect(synced.transactions).toHaveLength(1)
    expect(synced.transactions[0].id).toBe(outcome.transactionId)
    expect(synced.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      transactionId: outcome.transactionId,
    })
  })

  it('de una versión anterior: descartar tras guardarse el movimiento ni lo revierte ni crea otro', async () => {
    trip.setOffline(true)
    const transactionId = await confirmInTwoSteps(trip.userId, seeded.pendingId, { amount: 925 })

    // Hold the pending update so only that command can be rejected: the
    // movement create is applied for real and must survive the discard.
    const held = trip.holdSync((commands) =>
      (commands as Array<{ entityType?: string }>).some(
        (command) => command.entityType === 'pendingMovement',
      ),
    )
    trip.setOffline(false)
    void trip.syncStore.syncNow()
    await held.entered
    const queued = (await trip.pending()) as Array<{
      command: { commandId: string; entityType: string }
    }>
    const pendingCommand = queued.find((entry) => entry.command.entityType === 'pendingMovement')!
    trip.rejectSyncCommand(pendingCommand.command.commandId, 'El pendiente ya no existe.')
    held.release()

    const partial = await waitForIntent((intent) => intent.intent.state === 'partial')
    expect(partial.intent.failure).toContain('ya no existe')
    const confirmedState = await trip.reload()
    expect(confirmedState.transactions).toHaveLength(1)
    expect(confirmedState.transactions[0].id).toBe(transactionId)

    const discard = await useRecurringStore().discardConfirmation(seeded.pendingId)
    expect(discard).toMatchObject({ discarded: true, keptMovement: true })
    expect(discard.message).toContain('movimiento')

    const afterDiscard = await trip.reloadOffline()
    expect(afterDiscard.transactions).toHaveLength(1)
    expect(afterDiscard.transactions[0].id).toBe(transactionId)
    // The confirmed movement keeps its pending link after the reload, even
    // though the server still shows the pending open (its update was the
    // rejected step): reopening it would offer a second confirmation.
    expect(afterDiscard.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      transactionId,
    })
    const view = await waitForIntent((intent) => intent.intent.state === 'partial')
    expect(view.intent.failure).toContain('movimiento')

    // A repeat is an explicit retry of the same reservation: it can reconcile
    // the pending link but never creates a second movement.
    const repeated = await useRecurringStore().confirmPending(seeded.pendingId)
    expect(repeated).toEqual({ accepted: true, transactionId })
    trip.setOffline(false)
    const reconciled = await trip.reload()
    expect(reconciled.transactions).toHaveLength(1)
    expect(reconciled.transactions[0].id).toBe(transactionId)
    expect(reconciled.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      transactionId,
    })
  })

  it('dos pestañas confirman el mismo pendiente con un único movimiento', async () => {
    trip.setOffline(true)
    const tabAPinia = getActivePinia()
    const tabARecurring = useRecurringStore()

    // A second tab: another Pinia and sync runtime over the same per-user DBs.
    // Both tabs already see the same open pending before either confirms.
    setActivePinia(createTestPinia())
    const tabBPinia = getActivePinia()!
    secondTab = useSyncStore()
    await secondTab.init(trip.userId)
    secondTab.connection = 'offline'
    const tabBRecurring = useRecurringStore()
    expect(tabBRecurring.openPendingMovements.some((item) => item.id === seeded.pendingId)).toBe(
      true,
    )

    // Tab A confirms first; tab B then repeats the same pending from its own
    // store, which still shows it open (its projection predates the first
    // confirmation). The durable reservation is read, not decided again.
    setActivePinia(tabAPinia!)
    const first = await tabARecurring.confirmPending(seeded.pendingId, { amount: 925 })
    expect(first.accepted).toBe(true)
    if (!first.accepted) throw new Error('No se aceptó')
    setActivePinia(tabBPinia)
    const second = await tabBRecurring.confirmPending(seeded.pendingId, { amount: 1 })
    expect(second).toEqual({ accepted: true, transactionId: first.transactionId })

    const queued = await waitForQueuedCommands(1)
    expect(queued[0].command).toMatchObject({
      action: 'confirmOccurrence',
      transaction: { id: first.transactionId },
    })

    trip.setOffline(false)
    const synced = await trip.reload()
    expect(synced.transactions).toHaveLength(1)
    expect(synced.transactions[0].id).toBe(first.transactionId)
    expect(synced.pendingMovements.find((item) => item.id === seeded.pendingId)).toMatchObject({
      status: 'confirmed',
      transactionId: first.transactionId,
    })
  })

  it.each([
    ['con la respuesta del servidor', false],
    ['tras perderse la respuesta', true],
  ])('adopta el movimiento canónico sin perder la edición local, %s', async (_case, lost) => {
    trip.setOffline(true)
    const confirmed = await confirmFirstPending({ amount: 925, description: 'Alquiler local' })
    expect(confirmed.accepted).toBe(true)
    if (!confirmed.accepted) throw new Error('No se aceptó')

    // Another device confirms the occurrence while this confirmation is on its way.
    const held = trip.holdSync()
    trip.setOffline(false)
    void trip.syncStore.syncNow()
    await held.entered

    const categoryId = useFinancialStateStore().state.categories.find(
      (category) => category.name === 'Vivienda',
    )!.id
    await trip.asOtherDevice([
      {
        commandId: 'other-device-create-movement',
        action: 'create',
        entityType: 'transaction',
        data: {
          id: 'other-device-tx',
          accountId: seeded.accountId,
          categoryId,
          type: 'expense',
          date: '2026-02-01',
          description: 'Alquiler otro dispositivo',
          amount: -900,
          currency: 'EUR',
        },
      },
      {
        commandId: 'other-device-confirm-occurrence',
        action: 'update',
        entityType: 'pendingMovement',
        entityId: seeded.pendingId,
        baseVersion: 1,
        patch: { status: 'confirmed', transactionId: 'other-device-tx' },
      },
    ])

    // Without the response, the same commandId retries and the client still
    // adopts the canonical link.
    if (lost) trip.loseNextResponse()
    held.release()
    const synced = await trip.reload()
    expect(synced.transactions).toHaveLength(1)
    expect(synced.transactions[0]).toMatchObject({
      id: 'other-device-tx',
      amount: 925,
      description: 'Alquiler local',
    })
    expect(synced.pendingMovements).toHaveLength(1)
    expect(synced.pendingMovements[0]).toMatchObject({
      id: seeded.pendingId,
      status: 'confirmed',
      transactionId: 'other-device-tx',
      amount: 925,
      description: 'Alquiler local',
    })
    expect(await trip.pending()).toHaveLength(0)
    expect(
      (await runWithDb(trip.testDb.db, transactionsRepository.listByUser(trip.userId))).map(
        (row) => row.id,
      ),
    ).toEqual(['other-device-tx'])
    await vi.waitFor(
      async () => {
        const views = await trip.intents()
        expect(views.filter((view) => view.intent.state !== 'confirmed')).toEqual([])
      },
      { timeout: 5000, interval: 20 },
    )
  })
})

describe('confirmación recurrente durable con ahorro e inversión (#492)', () => {
  beforeEach(() => bootConfirmationTrip(true))

  it('conserva la operación de inversión', async () => {
    trip.setOffline(true)
    const btcId = useFinancialStateStore().state.instruments.find(
      (instrument) => instrument.symbol === 'BTC',
    )!.id
    const investment = await useRecurringStore().confirmPending(seeded.pendingId, {
      type: 'investment',
      accountId: BROKER_ID,
      destinationAccountId: BROKER_ID,
      categoryId: useFinancialStateStore().state.categories.find((c) => c.name === 'Cripto')!.id,
      description: 'Compra BTC',
      amount: 1,
      instrumentId: btcId,
      side: 'buy',
      units: 0.5,
      unitPrice: 20000,
      fee: 10,
      time: '10:30',
    })
    expect(investment.accepted).toBe(true)
    if (!investment.accepted) throw new Error('No se aceptó la inversión')

    const state = await trip.reloadOffline()
    const movement = state.transactions.find((item) => item.id === investment.transactionId)
    expect(movement).toMatchObject({
      type: 'investment',
      instrumentId: btcId,
      symbol: 'BTC',
      side: 'buy',
      units: 0.5,
      unitPrice: 20000,
      fee: 10,
      time: '10:30',
      amount: 10010,
      description: 'Compra BTC',
    })

    trip.setOffline(false)
    const synced = await trip.reload()
    expect(synced.transactions.find((item) => item.id === investment.transactionId)).toMatchObject({
      instrumentId: btcId,
      symbol: 'BTC',
      side: 'buy',
      units: 0.5,
      unitPrice: 20000,
      fee: 10,
      time: '10:30',
      amount: 10010,
    })
  })
})

describe('adopción de una resolución canónica del proveedor (#658)', () => {
  it('adopta el enlace canónico antes de publicar y conserva la edición local permitida', async () => {
    const ids = {
      cashId: '',
      brokerId: '',
      localCategoryId: '',
      instrumentId: '',
      operationId: 'provider-op-adopt',
      providerTxId: '',
    }
    trip = await startRoundTrip(async (db, userId) => {
      const cash = await runWithDb(
        db,
        accounts.create(userId, {
          id: 'adopt-cash',
          name: 'Cuenta',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 1000,
        }),
      )
      const broker = await runWithDb(
        db,
        accounts.create(userId, {
          id: 'adopt-broker',
          name: 'Broker',
          kind: 'investment',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      const category = await runWithDb(
        db,
        accounts.createCategory(userId, { name: 'Cripto', kind: 'investment' }),
      )
      const localCategory = await runWithDb(
        db,
        accounts.createCategory(userId, { name: 'Inversión local', kind: 'investment' }),
      )
      const instrument = await runWithDb(
        db,
        market.createInstrument({
          symbol: 'BTC',
          market: 'cripto',
          type: 'crypto',
          currency: 'EUR',
        }),
      )
      await runWithDb(db, market.createUserInstrument(userId, { instrumentId: instrument.id }))
      const rule = await runWithDb(
        db,
        rules.create(userId, {
          id: 'adopt-rule',
          name: 'Compra recurrente',
          type: 'investment',
          accountId: cash.id,
          destinationAccountId: broker.id,
          categoryId: category.id,
          amount: 201,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-01-01',
          lastExecutionDate: '2026-01-01',
          nextRunDate: '2026-02-01',
          instrumentId: instrument.id,
          side: 'buy',
          units: 2,
          unitPrice: 100,
          fee: 1,
          time: '09:00',
        }),
      )
      const connection = await runWithDb(
        db,
        integrations.createConnection(userId, {
          provider: 'broker-x',
          accountId: cash.id,
          cursor: 'cursor-1',
        }),
      )
      await runWithDb(
        db,
        integrations.createProviderOperation(userId, {
          id: ids.operationId,
          connectionId: connection.id,
          provider: connection.provider,
          externalId: 'ext-buy-adopt',
          executedAt: '2026-02-01T09:30:00.000Z',
          timeZone: 'Europe/Madrid',
          side: 'buy',
          instrumentId: instrument.id,
          symbol: 'BTC',
          quantity: '2',
          unitPrice: '100',
          fee: '1',
          amount: '201',
          currency: 'EUR',
          compatibility: 'compatible',
        }),
      )
      await runWithDb(
        db,
        pendingRepository.create(userId, {
          id: 'adopt-occ',
          recurringRuleId: rule.id,
          accountId: cash.id,
          destinationAccountId: broker.id,
          categoryId: category.id,
          amount: 201,
          currency: 'EUR',
          dueDate: '2026-02-01',
          type: 'investment',
          description: 'Compra recurrente',
          instrumentId: instrument.id,
          side: 'buy',
          units: 2,
          unitPrice: 100,
          fee: 1,
          time: '09:00',
          status: 'pending',
        }),
      )
      ids.cashId = cash.id
      ids.brokerId = broker.id
      ids.localCategoryId = localCategory.id
      ids.instrumentId = instrument.id
    })
    await trip.reload()

    trip.setOffline(true)
    const outcome = await useRecurringStore().confirmPending('adopt-occ', {
      description: 'Compra ajustada',
      categoryId: ids.localCategoryId,
      units: 3,
      unitPrice: 100,
      fee: 1,
    })
    expect(outcome.accepted).toBe(true)
    if (!outcome.accepted) throw new Error('No se aceptó')
    const localTxId = outcome.transactionId
    expect(await trip.pending()).toHaveLength(1)

    const resolved = await runWithDb(
      trip.testDb.db,
      resolveOccurrence(trip.userId, {
        occurrenceId: 'adopt-occ',
        externalRecord: {
          providerOperationId: ids.operationId,
          role: 'origin',
          reason: 'Coincidencia única',
          confidence: 'high',
          linkedAt: '2026-02-01T12:00:00.000Z',
        },
      }),
    )
    expect(resolved.status).toBe('applied')
    ids.providerTxId = resolved.transactionId!
    expect(ids.providerTxId).not.toBe(localTxId)

    trip.setOffline(false)
    const synced = await trip.reload()
    expect(synced.transactions).toHaveLength(1)
    expect(synced.transactions[0]).toMatchObject({
      id: ids.providerTxId,
      type: 'investment',
      amount: 201,
      units: 2,
      unitPrice: 100,
      fee: 1,
      description: 'Compra ajustada',
      categoryId: ids.localCategoryId,
    })
    expect(synced.pendingMovements).toHaveLength(1)
    expect(synced.pendingMovements[0]).toMatchObject({
      id: 'adopt-occ',
      status: 'confirmed',
      transactionId: ids.providerTxId,
      description: 'Compra ajustada',
      categoryId: ids.localCategoryId,
      amount: 201,
    })
    expect(await trip.pending()).toHaveLength(0)
    expect(
      (await runWithDb(trip.testDb.db, transactionsRepository.listByUser(trip.userId))).map(
        (row) => row.id,
      ),
    ).toEqual([ids.providerTxId])
    await vi.waitFor(
      async () => {
        const views = await trip.intents()
        expect(views.filter((view) => view.intent.state !== 'confirmed')).toEqual([])
      },
      { timeout: 5000, interval: 20 },
    )
  })
})

describe('adopción del id canónico de una ocurrencia materializada por el servidor (#658)', () => {
  afterEach(() => {
    delete (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
  })

  it('converge la reserva y la cola al id canónico y retira la ocurrencia fantasma', async () => {
    let accountId = ''
    let categoryId = ''
    trip = await startRoundTrip(async (db, userId) => {
      const account = await runWithDb(
        db,
        accounts.create(userId, {
          id: 'alias-cash',
          name: 'Cuenta',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 1000,
        }),
      )
      const category = await runWithDb(
        db,
        accounts.createCategory(userId, { id: 'alias-cat', name: 'Vivienda', kind: 'expense' }),
      )
      await runWithDb(
        db,
        rules.create(userId, {
          id: 'alias-rule',
          name: 'Alquiler',
          type: 'expense',
          accountId: account.id,
          categoryId: category.id,
          amount: 900,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-01-01',
          lastExecutionDate: '2026-01-01',
          nextRunDate: '2026-02-01',
        }),
      )
      accountId = account.id
      categoryId = category.id
    })
    await trip.reload()
    trip.setOffline(true)
    ;(window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__ = '2026-02-15'
    expect(await useRecurringStore().refreshPending()).toBe(1)
    const localPending = useRecurringStore().openPendingMovements[0]
    expect(localPending).toMatchObject({ occurrenceDate: '2026-02-01' })

    const outcome = await useRecurringStore().confirmPending(localPending.id, {
      amount: 925,
      description: 'Alquiler local',
    })
    expect(outcome.accepted).toBe(true)
    if (!outcome.accepted) throw new Error('No se aceptó')

    const resolved = await runWithDb(
      trip.testDb.db,
      resolveOccurrence(trip.userId, {
        recurringRuleId: 'alias-rule',
        dueDate: '2026-02-01',
        transaction: {
          id: 'remote-canonical-tx',
          accountId,
          categoryId,
          type: 'expense',
          date: '2026-02-01',
          description: 'Alquiler remoto',
          amount: -900,
          currency: 'EUR',
        },
      }),
    )
    expect(resolved.status).toBe('applied')
    expect(resolved.occurrenceId).toBeDefined()
    expect(resolved.occurrenceId).not.toBe(localPending.id)

    trip.setOffline(false)
    const synced = await trip.reload()
    expect(synced.transactions).toHaveLength(1)
    expect(synced.transactions[0]).toMatchObject({
      id: 'remote-canonical-tx',
      amount: 925,
      description: 'Alquiler local',
    })
    expect(synced.pendingMovements).toHaveLength(1)
    expect(synced.pendingMovements[0]).toMatchObject({
      id: resolved.occurrenceId,
      status: 'confirmed',
      transactionId: 'remote-canonical-tx',
      amount: 925,
      description: 'Alquiler local',
    })
    expect(await trip.pending()).toHaveLength(0)
    expect(await runWithDb(trip.testDb.db, pendingRepository.listByUser(trip.userId))).toHaveLength(
      1,
    )
    expect(
      (await runWithDb(trip.testDb.db, transactionsRepository.listByUser(trip.userId))).map(
        (row) => row.id,
      ),
    ).toEqual(['remote-canonical-tx'])
    await vi.waitFor(
      async () => {
        const views = await trip.intents()
        expect(views.filter((view) => view.intent.state !== 'confirmed')).toEqual([])
      },
      { timeout: 5000, interval: 20 },
    )
  })
})

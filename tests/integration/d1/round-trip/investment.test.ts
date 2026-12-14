// @vitest-environment happy-dom
/**
 * Round trip for inversión — audit §4.3 (a movement is stored as a bare
 * amount: symbol, units, unit price, fee and buy/sell have nowhere to go)
 * and §3.2 (bug (b) of issue #134: a recurring investment rule cannot be
 * represented, and editing one emits nothing at all).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  IntentCommandInput,
  PublishIntentCommandsResult,
} from '../../../../src/lib/client/durable-intents'
import { accountsOfKind } from '../../../../src/lib/accounts'
import { startRoundTrip, type RoundTrip } from './harness'

// Intent publication now lives in `intent-execution`; the publish-failure
// cases below hook that module's publication instead of patching the store.
const executionPublishHook = vi.hoisted(
  () =>
    ({
      current: null as
        | ((intentId: string, commands: IntentCommandInput[]) => Promise<unknown>)
        | null,
      actual: null as ((
        intentId: string,
        commands: IntentCommandInput[],
      ) => Promise<PublishIntentCommandsResult | null>) | null,
    }) as {
      current: ((intentId: string, commands: IntentCommandInput[]) => Promise<unknown>) | null
      actual: ((intentId: string, commands: IntentCommandInput[]) => Promise<unknown>) | null
    },
)
vi.mock('../../../../src/lib/client/intent-execution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/lib/client/intent-execution')>()
  executionPublishHook.actual = actual.publishIntentCommands
  return {
    ...actual,
    publishIntentCommands: (intentId: string, commands: IntentCommandInput[]) =>
      executionPublishHook.current
        ? executionPublishHook.current(intentId, commands)
        : actual.publishIntentCommands(intentId, commands),
  }
})

async function seedAccountAndCategory(trip: RoundTrip) {
  const { useSettingsStore } = await import('../../../../src/stores/settings')
  const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
  const financialState = useFinancialStateStore()
  const accionesId = useSettingsStore().addCategory('investment', 'Acciones')!.id
  const ocioId = useSettingsStore().addCategory('expense', 'Ocio')!.id
  useSettingsStore().addEntity('cash', 'MyInvestor', '0')
  // The account's own identity, read from the state instead of assumed from
  // its name: a new entity carries the id the client minted (ADR 0001).
  const accountId = financialState.accounts[0].id
  await trip.reload()
  return { accountId, accionesId, ocioId }
}

describe('round trip: inversión', () => {
  let trip: RoundTrip
  let accountId: string
  let accionesId: string
  let ocioId: string

  beforeEach(async () => {
    trip = await startRoundTrip()
    ;({ accountId, accionesId, ocioId } = await seedAccountAndCategory(trip))
  })

  afterEach(() => {
    trip.cleanup()
    delete (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
  })

  it('keeps symbol, units, unit price, side and declared flag of a movement (§4.3)', async () => {
    const { useInvestmentStore } = await import('../../../../src/stores/investment')
    expect(
      useInvestmentStore().addMovement({
        date: '2026-09-12',
        time: '10:30',
        side: 'buy',
        symbol: 'VWCE',
        categoryId: accionesId,
        unitPrice: '120.50',
        units: '10',
        fee: '1.20',
        movementCurrency: 'EUR',
        accountId,
        declared: true,
      }),
    ).toBe(true)

    const reloaded = await trip.reload()

    const movement = reloaded.transactions.find((tx) => tx.type === 'investment')
    expect(movement).toMatchObject({
      declared: true,
      symbol: 'VWCE',
      side: 'buy',
      units: 10,
      unitPrice: 120.5,
      fee: 1.2,
    })
  })

  it('keeps every field of a recurring investment rule (§3.2b)', async () => {
    const { useRecurringStore } = await import('../../../../src/stores/recurring')
    expect(
      await useRecurringStore().addRule({
        type: 'investment',
        accountId,
        categoryId: accionesId,
        description: 'Aportación mensual VWCE',
        amount: 200,
        symbol: 'VWCE',
        side: 'buy',
        units: 1.5,
        unitPrice: 133.33,
        fee: 0,
        time: '09:00',
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-09-01',
      }),
    ).toBe(true)

    const reloaded = await trip.reload()

    expect(reloaded.recurringRules).toHaveLength(1)
    expect(reloaded.recurringRules[0]).toMatchObject({
      type: 'investment',
      symbol: 'VWCE',
      side: 'buy',
      units: 1.5,
      unitPrice: 133.33,
      interval: 1,
      startDate: '2026-09-01',
    })
  })

  it('recovers a rule and its first occurrences after an offline restart', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-10-01' })
    trip.setOffline(true)

    const { useRecurringStore } = await import('../../../../src/stores/recurring')
    expect(
      await useRecurringStore().addRule({
        type: 'expense',
        accountId,
        categoryId: ocioId,
        description: 'Cuota mensual',
        amount: 25,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-09-01',
      }),
    ).toBe(true)

    const offline = await trip.reloadOffline()
    expect(offline.recurringRules).toHaveLength(1)
    expect(offline.pendingMovements).toHaveLength(2)

    trip.setOffline(false)
    const reloaded = await trip.reload()
    expect(reloaded.recurringRules).toHaveLength(1)
    expect(reloaded.pendingMovements).toHaveLength(2)
    expect(reloaded.pendingMovements.map((pending) => pending.occurrenceDate).sort()).toEqual([
      '2026-09-01',
      '2026-10-01',
    ])
    expect(
      reloaded.pendingMovements.every(
        (pending) => pending.ruleId === reloaded.recurringRules[0].id,
      ),
    ).toBe(true)
    expect(await trip.pending()).toEqual([])
  })

  it('retries creating a rule and its pending movements after a local publish failure', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-10-01' })
    trip.setOffline(true)
    const { useRecurringStore } = await import('../../../../src/stores/recurring')
    const recurring = useRecurringStore()
    // The acceptance transaction owns the rule command; the occurrences are
    // published right after. Interrupting that publication leaves the accepted
    // rule in the durable intent, not just in memory.
    const realPublish = executionPublishHook.actual!
    let rejectPendings = true
    executionPublishHook.current = async (intentId, commands) => {
      if (rejectPendings && commands.some((entry) => entry.step.startsWith('pending:'))) {
        rejectPendings = false
        return null
      }
      return realPublish(intentId, commands)
    }

    expect(
      await recurring.addRule({
        type: 'expense',
        accountId,
        categoryId: ocioId,
        description: 'Cuota recuperable',
        amount: 25,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-09-01',
      }),
    ).toBe(true)
    const acceptedIds = useRecurringStore()
      .openPendingMovements.map((pending) => pending.id)
      .sort()
    expect(acceptedIds).toHaveLength(2)
    executionPublishHook.current = null

    // A restart resumes the publication from the intent: the same occurrence
    // ids come back instead of a regenerated set.
    const offline = await trip.reloadOffline()
    expect(offline.recurringRules).toHaveLength(1)
    expect(offline.pendingMovements.map((pending) => pending.id).sort()).toEqual(acceptedIds)
    expect(
      offline.pendingMovements.every((pending) => pending.ruleId === offline.recurringRules[0].id),
    ).toBe(true)

    trip.setOffline(false)
    const reloaded = await trip.reload()
    expect(reloaded.recurringRules).toHaveLength(1)
    expect(reloaded.pendingMovements).toHaveLength(2)
    expect(
      reloaded.pendingMovements.every(
        (pending) => pending.ruleId === reloaded.recurringRules[0].id,
      ),
    ).toBe(true)
    expect(await trip.pending()).toEqual([])
  })

  it('recovers missing occurrences after a pendings publish fails and the client restarts', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-10-01' })
    trip.setOffline(true)
    const { useRecurringStore } = await import('../../../../src/stores/recurring')
    const realPublish = executionPublishHook.actual!
    let rejectPendings = true
    executionPublishHook.current = async (intentId, commands) => {
      if (rejectPendings && commands.some((entry) => entry.step.startsWith('pending:'))) {
        rejectPendings = false
        return null
      }
      return realPublish(intentId, commands)
    }
    await useRecurringStore().addRule({
      type: 'expense',
      accountId,
      categoryId: ocioId,
      description: 'Cuota con fallo local',
      amount: 25,
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-09-01',
    })
    // Only the rule command is queued when the publication is interrupted.
    expect(
      (await trip.pending()).some(
        (entry) =>
          (entry as { command: { entityType: string } }).command.entityType === 'pendingMovement',
      ),
    ).toBe(false)
    executionPublishHook.current = null

    // The restart resumes the accepted intent; the refreshed calendar must
    // not regenerate or duplicate what the intent already decided.
    await trip.reloadOffline()
    await useRecurringStore().refreshPending()
    await trip.reloadOffline()
    trip.setOffline(false)
    const reloaded = await trip.reload()
    expect(reloaded.recurringRules).toHaveLength(1)
    expect(reloaded.pendingMovements.map((item) => item.occurrenceDate).sort()).toEqual([
      '2026-09-01',
      '2026-10-01',
    ])
    // One create per occurrence reached the server, never two.
    const creates = trip
      .commandBatches()
      .flat()
      .filter(
        (command) =>
          (command as { action?: string; entityType?: string }).action === 'create' &&
          (command as { entityType?: string }).entityType === 'pendingMovement',
      )
    expect(creates).toHaveLength(2)
    expect(await trip.pending()).toEqual([])
  })

  it('keeps concurrent rule creation and shared category references after reload', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-10-01' })
    trip.setOffline(true)
    const { useRecurringStore } = await import('../../../../src/stores/recurring')
    const recurring = useRecurringStore()
    for (const description of ['Primera cuota', 'Segunda cuota']) {
      expect(
        await recurring.addRule({
          type: 'expense',
          accountId,
          categoryId: ocioId,
          description,
          amount: 25,
          frequency: 'monthly',
          interval: 1,
          startDate: '2026-09-01',
        }),
      ).toBe(true)
    }

    await trip.reloadOffline()
    trip.setOffline(false)
    const reloaded = await trip.reload()

    expect(reloaded.recurringRules.map((rule) => rule.description).sort()).toEqual([
      'Primera cuota',
      'Segunda cuota',
    ])
    expect(reloaded.pendingMovements).toHaveLength(4)
    for (const rule of reloaded.recurringRules) {
      expect(
        reloaded.pendingMovements.filter((pending) => pending.ruleId === rule.id),
      ).toHaveLength(2)
    }
    expect(await trip.pending()).toEqual([])
  })

  it("keeps a pending movement's type instead of calling it a gasto (§3.2c)", async () => {
    const { useRecurringStore } = await import('../../../../src/stores/recurring')
    await useRecurringStore().addRule({
      type: 'investment',
      accountId,
      categoryId: accionesId,
      description: 'Aportación mensual VWCE',
      amount: 200,
      symbol: 'VWCE',
      side: 'buy',
      units: 1.5,
      unitPrice: 133.33,
      fee: 0,
      time: '09:00',
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-09-01',
    })

    const reloaded = await trip.reload()

    expect(reloaded.pendingMovements.length).toBeGreaterThan(0)
    expect(reloaded.pendingMovements[0]).toMatchObject({
      type: 'investment',
      description: 'Aportación mensual VWCE',
    })
  })

  it('syncs edited pending movement without losing investment operation fields', async () => {
    const { useRecurringStore } = await import('../../../../src/stores/recurring')
    const recurring = useRecurringStore()
    await recurring.addRule({
      type: 'expense',
      accountId,
      categoryId: ocioId,
      description: 'Gasto original',
      amount: 100,
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-09-01',
    })

    let reloaded = await trip.reload()
    expect(reloaded.pendingMovements.length).toBeGreaterThan(0)
    const pmId = reloaded.pendingMovements[0].id

    // Edit and reclassify to investment
    const ok = await useRecurringStore().editPending(pmId, {
      type: 'investment',
      date: '2026-09-02',
      accountId,
      categoryId: accionesId,
      description: 'Reclasificado a Inversión',
      amount: 250,
      symbol: 'VWCE',
      side: 'buy',
      units: 2,
      unitPrice: 125,
      fee: 1,
      time: '15:00',
    })
    expect(ok).toBe(true)

    // Reload from server after sync flush
    reloaded = await trip.reload()
    expect(reloaded.pendingMovements[0]).toMatchObject({
      type: 'investment',
      description: 'Reclasificado a Inversión',
      categoryId: accionesId,
      symbol: 'VWCE',
      side: 'buy',
      units: 2,
      unitPrice: 125,
      fee: 1,
      time: '15:00',
    })
  })
})

describe('round trip: cuenta de inversión destino', () => {
  let trip: RoundTrip
  let ids: { cash: string; crypto: string; bitvavo: string }

  beforeEach(async () => {
    trip = await startRoundTrip()
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const financialState = useFinancialStateStore()
    const settings = useSettingsStore()
    settings.addEntity('cash', 'Corriente', '0')
    settings.addEntity('investment', 'Crypto', '0')
    settings.addEntity('investment', 'Bitvavo', '0')
    const [crypto, bitvavo] = financialState.investmentAccounts.map((asset) => asset.id)
    ids = { cash: financialState.accounts[0].id, crypto, bitvavo }
    await trip.reload()
  })

  afterEach(() => trip.cleanup())

  async function buy(destinationAccountId?: string) {
    const { useInvestmentStore } = await import('../../../../src/stores/investment')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const cryptoCategoryId = useFinancialStateStore().state.categories.find(
      (category) => category.kind === 'investment' && category.name === 'Crypto',
    )!.id
    return useInvestmentStore().addMovement({
      date: '2026-09-12',
      time: '10:30',
      side: 'buy',
      symbol: 'ETH',
      categoryId: cryptoCategoryId,
      unitPrice: '100',
      units: '2',
      fee: '0',
      movementCurrency: 'EUR',
      accountId: ids.cash,
      declared: false,
      ...(destinationAccountId ? { destinationAccountId } : {}),
    })
  }

  it('keeps the investment account a purchase lands in after reload', async () => {
    expect(await buy(ids.bitvavo)).toBe(true)

    const reloaded = await trip.reload()

    expect(reloaded.transactions.find((tx) => tx.type === 'investment')).toMatchObject({
      accountId: ids.cash,
      destinationAccountId: ids.bitvavo,
    })
  })

  it('keeps the investment destination along a recurring rule, its pending and the confirmed movement', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-10-01' })
    const { useRecurringStore } = await import('../../../../src/stores/recurring')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const cryptoCategoryId = useFinancialStateStore().state.categories.find(
      (category) => category.kind === 'investment' && category.name === 'Crypto',
    )!.id
    expect(
      await useRecurringStore().addRule({
        type: 'investment',
        accountId: ids.cash,
        destinationAccountId: ids.bitvavo,
        categoryId: cryptoCategoryId,
        description: 'Compra mensual ETH',
        amount: 200,
        symbol: 'ETH',
        side: 'buy',
        units: 2,
        unitPrice: 100,
        fee: 0,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-10-01',
      }),
    ).toBe(true)

    const withPending = await trip.reload()
    expect(withPending.recurringRules[0]).toMatchObject({
      type: 'investment',
      destinationAccountId: ids.bitvavo,
    })
    expect(withPending.pendingMovements[0]).toMatchObject({
      type: 'investment',
      destinationAccountId: ids.bitvavo,
    })

    expect(
      (await useRecurringStore().confirmPending(withPending.pendingMovements[0].id)).accepted,
    ).toBe(true)
    const confirmed = await trip.reload()
    expect(confirmed.transactions.find((tx) => tx.type === 'investment')).toMatchObject({
      accountId: ids.cash,
      destinationAccountId: ids.bitvavo,
    })
    delete (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
  })

  it('keeps the investment account when the movement is edited', async () => {
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    await buy(ids.bitvavo)
    const first = await trip.reload()
    const movement = first.transactions.find((tx) => tx.type === 'investment')!

    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    useMovementsStore().saveEdit(movement.id, {
      date: '2026-09-13',
      accountId: ids.cash,
      type: 'investment',
      categoryId: useFinancialStateStore().state.categories.find(
        (category) => category.kind === 'investment' && category.name === 'Crypto',
      )!.id,
      description: 'Compra editada',
      amount: '200',
    })

    const reloaded = await trip.reload()
    expect(reloaded.transactions.find((tx) => tx.type === 'investment')).toMatchObject({
      date: '2026-09-13',
      destinationAccountId: ids.bitvavo,
    })
  })

  it('blocks deleting an investment account that a purchase lands in', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    await buy(ids.bitvavo)
    await trip.reload()

    useSettingsStore().removeEntity(ids.bitvavo)

    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    expect(useFinancialStateStore().investmentAccounts.map((asset) => asset.id)).toContain(
      ids.bitvavo,
    )
    const reloaded = await trip.reload()
    expect(accountsOfKind(reloaded.accounts, 'investment').map((asset) => asset.id)).toContain(
      ids.bitvavo,
    )
    expect(reloaded.transactions.find((tx) => tx.type === 'investment')).toMatchObject({
      destinationAccountId: ids.bitvavo,
    })
  })

  it('refuses on the server a destination that is not an investment account', async () => {
    const { runWithDb } = await import('../../../../src/db/database')
    const transactionsRepository = await import('../../../../src/db/repositories/transactions')

    await expect(
      runWithDb(
        trip.testDb.db as never,
        transactionsRepository.create(trip.userId, {
          accountId: ids.cash,
          destinationAccountId: ids.cash,
          type: 'investment',
          date: '2026-09-12',
          amount: 100,
          currency: 'EUR',
        }),
      ),
    ).rejects.toThrow(/cuenta de inversión/)
  })

  it('does not store a destination on a type that has none', async () => {
    const { runWithDb } = await import('../../../../src/db/database')
    const transactionsRepository = await import('../../../../src/db/repositories/transactions')

    const row = await runWithDb(
      trip.testDb.db as never,
      transactionsRepository.create(trip.userId, {
        accountId: ids.cash,
        destinationAccountId: ids.bitvavo,
        type: 'expense',
        date: '2026-09-12',
        amount: 100,
        currency: 'EUR',
      }),
    )

    expect(row.destinationAccountId).toBeNull()
  })
})

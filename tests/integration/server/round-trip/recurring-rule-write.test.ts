// @vitest-environment happy-dom
import { getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as accounts from '../../../../src/db/repositories/accounts'
import * as market from '../../../../src/db/repositories/market'
import { runWithDb } from '../../../../src/db/database'
import { removeRecurringRule } from '../../../../src/lib/client/recurring-rule-write'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useRecurringStore } from '../../../../src/stores/recurring'
import { useSyncStore } from '../../../../src/stores/sync'
import { createTestPinia } from '../../../helpers/pinia'
import { startRoundTrip, type RoundTrip } from './harness'

const ACCOUNT_ID = 'rule-write-checking'

interface Seeded {
  accountId: string
  savingsId: string
  brokerId: string
  viviendaId: string
  criptoId: string
  fondoId: string
  instrumentId: string
}

let trip: RoundTrip
let seeded: Seeded
let secondTab: ReturnType<typeof useSyncStore> | null = null

function setToday(value: string): void {
  ;(window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__ = value
}

async function seedRows(
  db: Parameters<NonNullable<Parameters<typeof startRoundTrip>[0]>>[0],
  userId: string,
): Promise<Seeded> {
  const account = await runWithDb(
    db,
    accounts.create(userId, {
      id: ACCOUNT_ID,
      name: 'Cuenta',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 1000,
    }),
  )
  const savings = await runWithDb(
    db,
    accounts.create(userId, {
      name: 'Ahorro',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const broker = await runWithDb(
    db,
    accounts.create(userId, {
      id: 'rule-write-broker',
      name: 'Broker',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 500,
    }),
  )
  const vivienda = await runWithDb(
    db,
    accounts.createCategory(userId, { name: 'Vivienda', kind: 'expense' }),
  )
  await runWithDb(db, accounts.createCategory(userId, { name: 'Ocio', kind: 'expense' }))
  const cripto = await runWithDb(
    db,
    accounts.createCategory(userId, { name: 'Cripto', kind: 'investment' }),
  )
  const fondo = await runWithDb(
    db,
    accounts.createCategory(userId, { name: 'Fondo de emergencia', kind: 'saving' }),
  )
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
  return {
    accountId: account.id,
    savingsId: savings.id,
    brokerId: broker.id,
    viviendaId: vivienda.id,
    criptoId: cripto.id,
    fondoId: fondo.id,
    instrumentId: btc.id,
  }
}

function queueView(entries: Awaited<ReturnType<RoundTrip['pending']>>) {
  return (
    entries as Array<{
      seq: number
      command: {
        action: string
        entityType: string
        commandId: string
        data?: { id?: string; lastExecutionDate?: string | null; nextRunDate?: string | null }
        patch?: Record<string, unknown>
      }
    }>
  ).sort((left, right) => left.seq - right.seq)
}

describe('regla recurrente durable (#493)', () => {
  beforeEach(async () => {
    setToday('2026-03-15')
    trip = await startRoundTrip(async (db, userId) => {
      await seedRows(db, userId)
    })
    await trip.reload()
    // Resolve account ids from the loaded state, by name, after the reload.
    const financial = useFinancialStateStore()
    const byName = (name: string) => financial.accounts.find((account) => account.name === name)!.id
    seeded = {
      accountId: byName('Cuenta'),
      savingsId: byName('Ahorro'),
      brokerId: byName('Broker'),
      viviendaId: financial.state.categories.find((c) => c.name === 'Vivienda')!.id,
      criptoId: financial.state.categories.find((c) => c.name === 'Cripto')!.id,
      fondoId: financial.state.categories.find((c) => c.name === 'Fondo de emergencia')!.id,
      instrumentId: financial.state.instruments.find((item) => item.symbol === 'BTC')!.id,
    }
  })

  afterEach(async () => {
    await secondTab?.dispose()
    secondTab = null
    trip.cleanup()
    delete (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
  })

  it('crea una regla sin conexión y tras recargar conserva regla, pendiente y calendario una sola vez', async () => {
    trip.setOffline(true)
    const recurring = useRecurringStore()
    const accepted = await recurring.addRule({
      type: 'expense',
      accountId: seeded.accountId,
      categoryId: seeded.viviendaId,
      description: 'Alquiler',
      amount: 900,
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-03-01',
    })
    expect(accepted).toBe(true)

    const rule = useRecurringStore().rules.find((item) => item.description === 'Alquiler')
    expect(rule).toBeDefined()
    const pending = useRecurringStore().openPendingMovements.filter(
      (item) => item.ruleId === rule!.id,
    )
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({
      occurrenceDate: '2026-03-01',
      amount: 900,
      status: 'pending',
    })

    // The durable order is rule, then the pendings it references, then the
    // calendar: an occurrence can never exist before its rule, and the rule's
    // calendar only advances once every occurrence is queued.
    const queued = queueView(await trip.pending())
    expect(queued.map((entry) => `${entry.command.entityType}:${entry.command.action}`)).toEqual([
      'recurringRule:create',
      'pendingMovement:create',
      'recurringRule:update',
    ])
    expect(queued[0].command.data?.id).toBe(rule!.id)
    const pendingCommand = queued[1].command as unknown as {
      data: { id: string; recurringRuleId: string; dueDate: string }
    }
    expect(pendingCommand.data.id).toBe(pending[0].id)
    expect(pendingCommand.data.recurringRuleId).toBe(rule!.id)
    expect(pendingCommand.data.dueDate).toBe('2026-03-01')

    // The calendar is durable only after the pendings: it is a later rule
    // update queued behind the occurrence, never part of the rule create.
    expect(queued[2].command.patch).toMatchObject({
      lastExecutionDate: '2026-03-01',
      nextRunDate: '2026-04-01',
    })
    expect(queued[0].command.data).toMatchObject({
      lastExecutionDate: null,
      nextRunDate: '2026-03-01',
    })

    // A reload while still offline reuses the durable records: the same rule
    // and occurrence ids, one of each, and the accepted values.
    const offlineState = await trip.reloadOffline()
    const reloadedRule = offlineState.recurringRules.find((item) => item.id === rule!.id)
    expect(reloadedRule).toMatchObject({
      description: 'Alquiler',
      amount: 900,
      lastExecutionDate: '2026-03-01',
      nextOccurrenceDate: '2026-04-01',
    })
    const reloadedPending = offlineState.pendingMovements.filter((item) => item.ruleId === rule!.id)
    expect(reloadedPending).toHaveLength(1)
    expect(reloadedPending[0].id).toBe(pending[0].id)
    expect(await trip.pending()).toHaveLength(3)

    // Reconnecting sends each queued command once; nothing is duplicated.
    trip.setOffline(false)
    const synced = await trip.reload()
    expect(synced.recurringRules).toHaveLength(1)
    expect(synced.recurringRules[0]).toMatchObject({
      id: rule!.id,
      amount: 900,
      lastExecutionDate: '2026-03-01',
      nextOccurrenceDate: '2026-04-01',
    })
    expect(synced.pendingMovements).toHaveLength(1)
    expect(synced.pendingMovements[0]).toMatchObject({
      id: pending[0].id,
      ruleId: rule!.id,
      status: 'pending',
    })
    expect(await trip.pending()).toEqual([])
  })

  it('dos pausas sin conexión de una regla ya sincronizada no crean sus vencimientos al recargar', async () => {
    const dates = () =>
      useRecurringStore()
        .pendingMovements.map((item) => item.occurrenceDate)
        .toSorted()
    const at = async (today: string, active?: boolean) => {
      setToday(today)
      vi.setSystemTime(new Date(`${today}T10:00:00Z`))
      await trip.reboot()
      await useRecurringStore().refreshPending()
      if (active === undefined) return
      await useRecurringStore().toggleRule(useRecurringStore().rules[0].id, active)
    }
    vi.useFakeTimers({ now: new Date('2026-06-05T10:00:00Z'), toFake: ['Date'] })
    try {
      setToday('2026-06-05')
      await useRecurringStore().addRule({
        type: 'expense',
        accountId: seeded.accountId,
        categoryId: seeded.viviendaId,
        description: 'Limpieza',
        amount: 40,
        frequency: 'weekly',
        interval: 1,
        startDate: '2026-06-05',
      })
      await trip.reload()

      trip.setOffline(true)
      await at('2026-06-13', false)
      await at('2026-06-27', true)
      await at('2026-06-27')
      expect(dates()).toEqual(['2026-06-05', '2026-06-12'])

      await at('2026-07-04', false)
      await at('2026-07-25', true)
      await at('2026-07-25')
      expect(dates()).toEqual(['2026-06-05', '2026-06-12', '2026-07-03'])

      trip.setOffline(false)
      const synced = await trip.reload()
      expect(synced.recurringRules[0]).toMatchObject({
        active: true,
        nextOccurrenceDate: '2026-07-31',
      })
      expect(dates()).toEqual(['2026-06-05', '2026-06-12', '2026-07-03'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('pausa, reactiva y refresca sin conexión: conserva las que había, salta las de la pausa y sigue desde hoy', async () => {
    setToday('2026-04-15')
    const recurring = useRecurringStore()
    expect(
      await recurring.addRule({
        type: 'expense',
        accountId: seeded.accountId,
        categoryId: seeded.viviendaId,
        description: 'Alquiler',
        amount: 900,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-03-01',
      }),
    ).toBe(true)
    const ruleId = useRecurringStore().rules[0].id
    const generated = useRecurringStore()
      .openPendingMovements.map((item) => item.id)
      .sort()
    expect(generated).toHaveLength(2)

    trip.setOffline(true)
    await useRecurringStore().toggleRule(ruleId, false)
    expect(useRecurringStore().rules[0]).toMatchObject({ active: false })

    // May and June fall due during the pause; July, on the day it is resumed.
    setToday('2026-07-01')
    await useRecurringStore().refreshPending()
    expect(useRecurringStore().openPendingMovements).toHaveLength(2)
    await useRecurringStore().toggleRule(ruleId, true)
    await useRecurringStore().refreshPending()
    expect(useRecurringStore().openPendingMovements).toHaveLength(3)

    const offline = await trip.reloadOffline()
    expect(offline.recurringRules).toHaveLength(1)
    expect(offline.recurringRules[0]).toMatchObject({
      id: ruleId,
      active: true,
    })
    expect(offline.pendingMovements).toHaveLength(3)
    expect(offline.pendingMovements.map((item) => item.occurrenceDate).sort()).toEqual([
      '2026-03-01',
      '2026-04-01',
      '2026-07-01',
    ])
    expect(generated.every((id) => offline.pendingMovements.some((item) => item.id === id))).toBe(
      true,
    )

    trip.setOffline(false)
    const synced = await trip.reload()
    expect(synced.recurringRules).toHaveLength(1)
    expect(synced.recurringRules[0]).toMatchObject({
      active: true,
      nextOccurrenceDate: '2026-08-01',
    })
    expect(synced.pendingMovements).toHaveLength(3)
    expect(await trip.pending()).toEqual([])
  })

  it.each([
    {
      kind: 'inversión',
      rule: (ids: Seeded) => ({
        type: 'investment' as const,
        accountId: ids.brokerId,
        destinationAccountId: ids.brokerId,
        categoryId: seeded.criptoId,
        description: 'Compra BTC',
        amount: 10010,
        instrumentId: ids.instrumentId,
        side: 'buy' as const,
        units: 0.5,
        unitPrice: 20000,
        fee: 10,
        time: '10:30',
      }),
      transaction: (ids: Seeded) => ({
        type: 'investment',
        destinationAccountId: ids.brokerId,
        instrumentId: ids.instrumentId,
        symbol: 'BTC',
        side: 'buy',
        units: 0.5,
        unitPrice: 20000,
        fee: 10,
        time: '10:30',
        amount: 10010,
      }),
    },
    {
      kind: 'ahorro con su cuenta destino',
      rule: (ids: Seeded) => ({
        type: 'saving' as const,
        accountId: ids.accountId,
        destinationAccountId: ids.savingsId,
        categoryId: seeded.fondoId,
        description: 'Ahorro mensual',
        amount: 200,
      }),
      transaction: (ids: Seeded) => ({
        type: 'saving',
        accountId: ids.accountId,
        destinationAccountId: ids.savingsId,
        amount: 200,
      }),
    },
  ])(
    'confirma el pendiente de una regla de $kind recién creada antes de su primer envío',
    async ({ rule: buildRule, transaction }) => {
      trip.setOffline(true)
      // The rule and its occurrence are accepted offline; neither has ever
      // reached the server when the pending is confirmed.
      expect(
        await useRecurringStore().addRule({
          ...buildRule(seeded),
          frequency: 'monthly',
          interval: 1,
          startDate: '2026-03-01',
        }),
      ).toBe(true)
      const rule = useRecurringStore().rules[0]
      const pending = useRecurringStore().openPendingMovements.find(
        (item) => item.ruleId === rule.id,
      )!
      const confirmed = await useRecurringStore().confirmPending(pending.id)
      expect(confirmed.accepted).toBe(true)
      if (!confirmed.accepted) throw new Error('No se aceptó la confirmación')

      trip.setOffline(false)
      const synced = await trip.reload()
      expect(synced.transactions).toHaveLength(1)
      expect(synced.transactions[0]).toMatchObject({
        id: confirmed.transactionId,
        ...transaction(seeded),
      })
      expect(synced.recurringRules).toHaveLength(1)
      expect(synced.pendingMovements.find((item) => item.id === pending.id)).toMatchObject({
        status: 'confirmed',
        transactionId: confirmed.transactionId,
        ruleId: rule.id,
      })
      // The confirmed pending references the rule created in the same queue:
      // the rule create reaches the server before the pending's.
      const created = trip
        .commandBatches()
        .flat()
        .filter((command) => (command as { action?: string }).action === 'create')
        .map((command) => (command as { entityType?: string }).entityType)
      expect(created.indexOf('recurringRule')).toBeGreaterThanOrEqual(0)
      expect(created.indexOf('recurringRule')).toBeLessThan(created.indexOf('pendingMovement'))
    },
  )

  it('un rechazo definitivo de la regla se reintenta con las mismas identidades', async () => {
    trip.setOffline(true)
    expect(
      await useRecurringStore().addRule({
        type: 'expense',
        accountId: seeded.accountId,
        categoryId: seeded.viviendaId,
        description: 'Cuota rechazada',
        amount: 50,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-03-01',
      }),
    ).toBe(true)
    const ruleId = useRecurringStore().rules[0].id
    const pendingId = useRecurringStore().openPendingMovements[0].id
    const queued = (await trip.pending()) as Array<{
      command: { commandId: string; entityType: string; action: string }
    }>
    const ruleCreate = queued.find(
      (entry) => entry.command.entityType === 'recurringRule' && entry.command.action === 'create',
    )!
    trip.rejectSyncCommand(ruleCreate.command.commandId, 'La cuenta ya no existe.')

    trip.setOffline(false)
    await trip.syncStore.syncNow()
    // The definitive failure is visible and the reservation keeps both works.
    await vi.waitFor(
      async () => {
        const views = await useRecurringStore().ruleWriteStatus(ruleId)
        expect(views.some((view) => view.failure !== null)).toBe(true)
      },
      { timeout: 5000, interval: 20 },
    )

    // Explicit retry: new command attempts, same rule/pending identities.
    const retried = await useRecurringStore().retryRuleWrite(ruleId)
    expect(retried.accepted).toBe(true)
    const synced = await trip.reload()
    expect(synced.recurringRules).toHaveLength(1)
    expect(synced.recurringRules[0].id).toBe(ruleId)
    expect(synced.pendingMovements).toHaveLength(1)
    expect(synced.pendingMovements[0]).toMatchObject({ id: pendingId, ruleId, status: 'pending' })
    expect(await trip.pending()).toEqual([])
  })

  it('descarta un guardado de regla antes de enviarlo sin dejar rastro', async () => {
    trip.setOffline(true)
    expect(
      await useRecurringStore().addRule({
        type: 'expense',
        accountId: seeded.accountId,
        categoryId: seeded.viviendaId,
        description: 'Cuota descartada',
        amount: 50,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-03-01',
      }),
    ).toBe(true)
    const ruleId = useRecurringStore().rules[0].id
    const outcome = await useRecurringStore().discardRuleWrite(ruleId)
    expect(outcome.discarded).toBe(true)
    expect(outcome.kept).toBe(0)
    expect(await trip.pending()).toEqual([])

    const offline = await trip.reloadOffline()
    expect(offline.recurringRules).toHaveLength(0)
    expect(offline.pendingMovements).toHaveLength(0)

    trip.setOffline(false)
    const synced = await trip.reload()
    expect(synced.recurringRules).toHaveLength(0)
    expect(synced.pendingMovements).toHaveLength(0)
  })

  it('dos pestañas refrescan la misma regla con una sola ocurrencia y categoría', async () => {
    expect(
      await useRecurringStore().addRule({
        type: 'expense',
        accountId: seeded.accountId,
        categoryId: seeded.viviendaId,
        description: 'Alquiler',
        amount: 900,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-03-01',
      }),
    ).toBe(true)
    await trip.reload()

    // A second tab: another Pinia and sync runtime over the same per-user
    // databases (the outbox is shared, the in-memory projections are not).
    const tabAPinia = getActivePinia()
    const tabARecurring = useRecurringStore()
    setActivePinia(createTestPinia())
    const tabBPinia = getActivePinia()!
    secondTab = useSyncStore()
    await secondTab.init(trip.userId)
    const tabBRecurring = useRecurringStore()
    expect(tabBRecurring.rules).toHaveLength(1)

    trip.setOffline(true)
    setToday('2026-04-15')
    trip.syncStore.connection = 'offline'
    secondTab.connection = 'offline'

    setActivePinia(tabAPinia!)
    await tabARecurring.refreshPending()
    const tabAIds = tabARecurring.openPendingMovements.map((item) => item.id)
    expect(tabARecurring.openPendingMovements).toHaveLength(2)

    // The second tab's projection has not seen the first tab's occurrence,
    // so it generates its own. The module recognises the queued occurrence
    // for the same rule+dueDate and does not publish a second one.
    setActivePinia(tabBPinia)
    await tabBRecurring.refreshPending()
    setActivePinia(tabAPinia!)

    const queued = await trip.pending()
    const pendingCreates = queued.filter(
      (entry) =>
        (entry as { command: { action: string; entityType: string } }).command.action ===
          'create' &&
        (entry as { command: { action: string; entityType: string } }).command.entityType ===
          'pendingMovement',
    )
    expect(pendingCreates).toHaveLength(1)

    await secondTab.dispose()
    secondTab = null
    trip.setOffline(false)
    trip.syncStore.connection = 'online'
    const synced = await trip.reload()
    expect(synced.recurringRules).toHaveLength(1)
    expect(synced.pendingMovements.map((item) => item.occurrenceDate).sort()).toEqual([
      '2026-03-01',
      '2026-04-01',
    ])
    // One occurrence per due date: the first tab's identity wins.
    expect(synced.pendingMovements.map((item) => item.id).sort()).toEqual(tabAIds.sort())
    // The category already existed, so no tab minted a duplicate one.
    const categoryCreates = trip
      .commandBatches()
      .flat()
      .filter(
        (command) =>
          (command as { action?: string; entityType?: string }).action === 'create' &&
          (command as { entityType?: string }).entityType === 'category',
      )
    expect(categoryCreates).toEqual([])
    expect(await trip.pending()).toEqual([])
  })

  it.each([
    ['pausa', false],
    ['elimina', true],
  ])(
    '%s una regla que otro dispositivo cambió antes: se reaplica sobre su versión, sin reenviar en bucle',
    async (_, removes) => {
      await useRecurringStore().addRule({
        type: 'expense',
        accountId: seeded.accountId,
        categoryId: seeded.viviendaId,
        description: 'Alquiler',
        amount: 900,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-03-01',
      })
      await trip.reload()
      const [rule] = useRecurringStore().rules
      trip.setOffline(true)
      await trip.asOtherDevice([
        {
          commandId: 'other-device-edit',
          action: 'update',
          entityType: 'recurringRule',
          entityId: rule.id,
          baseVersion: rule.version,
          patch: { nextRunDate: '2026-05-01' },
        },
      ])
      if (removes) await useRecurringStore().removeRule(rule.id)
      else await useRecurringStore().toggleRule(rule.id, false)

      trip.setOffline(false)
      const batchesBefore = trip.commandBatches().length
      const synced = await trip.reload()

      if (removes) expect(synced.recurringRules).toEqual([])
      else expect(synced.recurringRules).toMatchObject([{ id: rule.id, active: false }])
      expect(await trip.pending()).toEqual([])
      // At most the stale attempt and the one rebuilt over the server's version.
      expect(trip.commandBatches().length - batchesBefore).toBeLessThanOrEqual(2)
    },
  )

  it.each([
    ['pausada', [false]],
    ['pausada y reanudada', [false, true]],
  ])(
    '%s sin conexión conserva el importe y las fechas que puso otro dispositivo',
    async (_, toggles) => {
      setToday('2026-07-15')
      await useRecurringStore().addRule({
        type: 'expense',
        accountId: seeded.accountId,
        categoryId: seeded.viviendaId,
        description: 'Gimnasio',
        amount: 50,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-08-01',
      })
      await trip.reload()
      const [rule] = useRecurringStore().rules
      trip.setOffline(true)
      await trip.asOtherDevice([
        {
          commandId: 'other-device-edit',
          action: 'update',
          entityType: 'recurringRule',
          entityId: rule.id,
          baseVersion: rule.version,
          patch: { amount: 77, lastExecutionDate: '2026-08-01', nextRunDate: '2026-09-01' },
        },
      ])
      setToday('2026-08-20')
      for (const active of toggles) await useRecurringStore().toggleRule(rule.id, active)

      const expected = {
        active: toggles.at(-1),
        amount: 77,
        lastExecutionDate: '2026-08-01',
        nextOccurrenceDate: '2026-09-01',
      }
      // What the screen shows each time something is sent, with the other device's change pulled.
      const shown: unknown[] = []
      trip.holdSync(() => {
        shown.push({ ...useRecurringStore().rules[0] })
        return false
      })
      trip.setOffline(false)
      await vi.waitFor(async () => {
        await trip.syncStore.syncNow()
        expect(await trip.pending()).toEqual([])
      })
      expect(useRecurringStore().rules).toMatchObject([expected])
      const synced = await trip.reload()
      expect(synced.recurringRules).toMatchObject([expected])
      expect(shown.length).toBeGreaterThan(0)
      expect(shown).toMatchObject(shown.map(() => expected))
      expect(await trip.pending()).toEqual([])
    },
  )

  it('una regla en pausa que se reanuda y se vuelve a pausar no crea vencimientos aunque otro dispositivo la edite', async () => {
    setToday('2026-06-05')
    await useRecurringStore().addRule({
      type: 'expense',
      accountId: seeded.accountId,
      categoryId: seeded.viviendaId,
      description: 'Limpieza',
      amount: 40,
      frequency: 'weekly',
      interval: 1,
      startDate: '2026-06-05',
    })
    await useRecurringStore().toggleRule(useRecurringStore().rules[0].id, false)
    await trip.reload()
    const [rule] = useRecurringStore().rules
    trip.setOffline(true)
    await useRecurringStore().toggleRule(rule.id, true)
    await trip.asOtherDevice([
      {
        commandId: 'other-device-edit',
        action: 'update',
        entityType: 'recurringRule',
        entityId: rule.id,
        baseVersion: rule.version,
        patch: { amount: 41 },
      },
    ])
    await useRecurringStore().toggleRule(rule.id, false)

    trip.setOffline(false)
    await vi.waitFor(async () => {
      await trip.syncStore.syncNow()
      expect(await trip.pending()).toEqual([])
    })
    expect(useRecurringStore().rules).toMatchObject([{ active: false, amount: 41 }])
    setToday('2026-06-13')
    await useRecurringStore().refreshPending()
    const synced = await trip.reload()
    expect(synced.pendingMovements.map((item) => item.occurrenceDate)).toEqual(['2026-06-05'])
  })

  it('elimina una regla sin conexión sin encolar pendientes condenados por la cascada', async () => {
    const recurring = useRecurringStore()
    const created = await recurring.addRule({
      type: 'expense',
      accountId: seeded.accountId,
      categoryId: seeded.viviendaId,
      description: 'Alquiler',
      amount: 900,
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-03-01',
    })
    expect(created).toBe(true)
    await trip.reload()
    const rule = useRecurringStore().rules.find((item) => item.description === 'Alquiler')!

    trip.setOffline(true)
    await useRecurringStore().removeRule(rule.id)
    expect(await trip.pending()).toHaveLength(1)
    const [remove] = queueView(await trip.pending())
    expect(remove.command).toMatchObject({ entityType: 'recurringRule', action: 'remove' })

    // The server deletes the rule's pendings through the cascade: no doomed
    // pending update is queued behind the remove.
    trip.setOffline(false)
    // `reload()` restarts the client (a fresh sync store) and its drain keeps
    // syncing until a clean cycle clears `lastError`, so the error a rejected
    // command leaves can only be read from the live client right after the
    // one cycle that sends the removal.
    await trip.syncStore.syncNow()
    expect(trip.syncStore.lastError).toBeNull()
    const synced = await trip.reload()
    expect(synced.recurringRules).toHaveLength(0)
    expect(synced.pendingMovements).toHaveLength(0)
    const pendingCommands = trip
      .commandBatches()
      .flat()
      .filter(
        (command) =>
          (command as { entityType?: string }).entityType === 'pendingMovement' &&
          (command as { action?: string }).action !== 'create',
      )
    expect(pendingCommands).toEqual([])
  })

  it('borra en el servidor una regla recién creada aunque la red caiga antes de avanzar su calendario', async () => {
    const sending = trip.holdSync()
    await useRecurringStore().addRule({
      type: 'expense',
      accountId: seeded.accountId,
      categoryId: seeded.viviendaId,
      description: 'Alquiler',
      amount: 900,
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-03-01',
    })
    await sending.entered
    // The row on screen while its create is on its way: it has no version yet.
    const [shown] = useRecurringStore().rules
    expect(shown.version).toBeUndefined()
    // The batch in flight lands; whatever follows it finds no network.
    trip.setOffline(true)
    sending.release()
    await vi.waitFor(async () => {
      const [view] = await trip.intents()
      const unconfirmed = view.steps.filter((step) => step.state !== 'confirmed')
      expect(unconfirmed.map((step) => step.step)).toEqual(['calendar'])
    })

    await trip.syncStore.runIntention(removeRecurringRule(shown), null)
    expect(useRecurringStore().rules).toEqual([])

    trip.setOffline(false)
    const synced = await trip.reload()
    expect(synced.recurringRules).toEqual([])
    expect(synced.pendingMovements).toEqual([])
  })
})

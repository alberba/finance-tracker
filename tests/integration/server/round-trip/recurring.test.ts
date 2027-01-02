// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useMovementsStore } from '../../../../src/stores/movements'
import { useRecurringStore } from '../../../../src/stores/recurring'
import { confirmFieldsFromPending } from '../../../../src/domain/recurring/pending'
import { assertBackupRestorable } from '../../../../src/lib/server/data-backup'
import type { TestDatabase } from '../setup'
import { startRoundTrip, type RoundTrip } from './harness'
import { confirmInTwoSteps } from '../../../helpers/two-step-confirmation'
import { enqueueCommand } from '../../../helpers/sync-store'
import { pendingMovements as pendingRows } from '../../../../src/db/schema'
import { runWithDb } from '../../../../src/db/database'
import * as pendingMovements from '../../../../src/db/repositories/pending-movements'
import * as rules from '../../../../src/db/repositories/recurring-rules'
import type { State } from '../../../../src/domain/model'
import { seedRentPending } from './harness'
import { materializeDueOccurrences } from '../../../../src/lib/server/recurring/occurrences'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('../../../../src/scripts/toast', () => ({ showToast }))

/** A monthly purchase and its due occurrence, which lacks `missing` as the oldest ones may. */
async function seedIncompletePurchase(
  db: TestDatabase['db'],
  userId: string,
  missing: 'destinationAccountId' | 'instrumentId' | 'categoryId',
): Promise<void> {
  const accounts = await import('../../../../src/db/repositories/accounts')
  const market = await import('../../../../src/db/repositories/market')
  const broker = await runWithDb(
    db,
    accounts.create(userId, {
      name: 'Bróker',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const link = await runWithDb(
    db,
    market.createUserInstrument(userId, { symbol: 'VWCE', type: 'etf', currency: 'EUR' }),
  )
  const category = await runWithDb(
    db,
    accounts.createCategory(userId, { name: 'Fondos', kind: 'investment' }),
  )
  const purchase = {
    type: 'investment',
    categoryId: category.id,
    accountId: broker.id,
    destinationAccountId: broker.id,
    instrumentId: link.instrumentId,
    amount: 100,
    currency: 'EUR',
    side: 'buy',
    units: 1,
    unitPrice: 100,
  }
  const rule = await runWithDb(
    db,
    rules.create(userId, { ...purchase, name: 'Compra VWCE', frequency: 'monthly' }),
  )
  await runWithDb(
    db,
    pendingMovements.create(userId, {
      ...purchase,
      recurringRuleId: rule.id,
      dueDate: '2026-02-01',
      description: 'Compra VWCE',
    }),
  )
  await db.update(pendingRows).set({ [missing]: null })
}

describe('round trip: recurring rules and pending movements', () => {
  let trip: RoundTrip | undefined
  let seededRuleId = ''
  let seededPendingId = ''

  afterEach(() => {
    trip?.cleanup()
    showToast.mockClear()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    delete (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
  })

  it.each(['destinationAccountId', 'instrumentId'] as const)(
    'saltar una compra pendiente sin %s la cierra y deja empezar de cero',
    async (missing) => {
      trip = await startRoundTrip((db, userId) => seedIncompletePurchase(db, userId, missing))
      const restorable = () => assertBackupRestorable(trip!.testDb.db, trip!.userId)
      await expect(restorable()).rejects.toThrow(
        'Faltaría: movimientos por confirmar (1). Confírmalos o sáltalos antes.',
      )
      const [pending] = useFinancialStateStore().state.pendingMovements

      await useRecurringStore().skipPending(pending.id)

      expect((await trip.reload()).pendingMovements).toMatchObject([{ status: 'skipped' }])
      expect(await trip.pending()).toEqual([])
      await expect(restorable()).resolves.toBeUndefined()
    },
  )

  it('saltar un pendiente sin categoría lo cierra', async () => {
    trip = await startRoundTrip((db, userId) => seedIncompletePurchase(db, userId, 'categoryId'))
    const [pending] = useFinancialStateStore().state.pendingMovements

    await useRecurringStore().skipPending(pending.id)

    expect((await trip.reload()).pendingMovements).toMatchObject([
      { status: 'skipped', categoryId: null },
    ])
    expect(await trip.pending()).toEqual([])
  })

  it('refreshes hydrated migrated rows without recreating them', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-10-01' })
    trip = await startRoundTrip(async (db, userId) => {
      const accounts = await import('../../../../src/db/repositories/accounts')
      const rules = await import('../../../../src/db/repositories/recurring-rules')
      const pending = await import('../../../../src/db/repositories/pending-movements')
      const account = await runWithDb(
        db,
        accounts.create(userId, {
          name: 'Cuenta',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
          id: 'old-account',
        }),
      )
      const category = await runWithDb(
        db,
        accounts.createCategory(userId, {
          name: 'Cuotas',
          kind: 'expense',
        }),
      )
      const rule = await runWithDb(
        db,
        rules.create(userId, {
          name: 'Cuota',
          type: 'expense',
          accountId: account.id,
          categoryId: category.id,
          amount: 25,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-09-01',
          lastExecutionDate: '2026-09-01',
          nextRunDate: '2026-10-01',
          id: 'old-rule',
        }),
      )
      seededRuleId = rule.id
      const seededPending = await runWithDb(
        db,
        pending.create(userId, {
          recurringRuleId: rule.id,
          accountId: account.id,
          categoryId: category.id,
          amount: 25,
          currency: 'EUR',
          dueDate: '2026-09-01',
          type: 'expense',
          description: 'Cuota',
          id: 'old-pending',
        }),
      )
      seededPendingId = seededPending.id
      // The app constructs the recurring store before sync.init hydrates its state.
      useRecurringStore()
    })
    const recurring = useRecurringStore()
    expect(await recurring.refreshPending()).toBe(1)
    expect(await recurring.refreshPending()).toBe(0)
    const reloaded = await trip.reload()
    // A migrated rule and pending are addressed by their server ids (#613),
    // and the generated occurrence hangs off the rule's server id.
    expect(reloaded.recurringRules).toEqual([expect.objectContaining({ id: seededRuleId })])
    expect(reloaded.pendingMovements).toHaveLength(2)
    expect(reloaded.pendingMovements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: seededPendingId,
          ruleId: seededRuleId,
          occurrenceKey: `${seededRuleId}:2026-09-01`,
        }),
        expect.objectContaining({
          ruleId: seededRuleId,
          occurrenceKey: `${seededRuleId}:2026-10-01`,
        }),
      ]),
    )
    expect(await trip.pending()).toEqual([])
  })

  it('lo que vence hoy sale pasada la medianoche del usuario y el servidor, aún en ayer, no lo duplica', async () => {
    vi.stubEnv('TZ', 'Europe/Madrid')
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-02-28T23:30:00Z') })
    trip = await startRoundTrip(async (db, userId) => {
      await seedRentPending(db, userId, 'cash-rent')
    })
    const dueDates = (state: { pendingMovements: { occurrenceDate: string }[] }) =>
      state.pendingMovements.map((item) => item.occurrenceDate).toSorted()

    expect(await useRecurringStore().refreshPending()).toBe(1)
    expect(dueDates(await trip.reload())).toEqual(['2026-02-01', '2026-03-01'])

    await runWithDb(trip.testDb.db, materializeDueOccurrences(trip.userId))
    vi.setSystemTime(new Date('2026-03-01T10:00:00Z'))
    await runWithDb(trip.testDb.db, materializeDueOccurrences(trip.userId))
    const reloaded = await trip.reload()
    expect(dueDates(reloaded)).toEqual(['2026-02-01', '2026-03-01'])
    expect(reloaded.recurringRules[0].nextOccurrenceDate).toBe('2026-04-01')
  })

  describe('con la app abierta al llegar el día', () => {
    const april = (state: State) =>
      state.pendingMovements.filter((item) => item.occurrenceDate === '2026-04-01')

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-31T10:00:00Z') })
      trip = await startRoundTrip(async (db, userId) => {
        await seedRentPending(db, userId, 'cash-rent')
      })
      await useRecurringStore().refreshPending()
      await trip.reload()
      expect(april(useFinancialStateStore().state)).toEqual([])
      vi.setSystemTime(new Date('2026-04-01T10:00:00Z'))
    })

    it('la regla que vence crea su pendiente sin recargar, una sola vez', async () => {
      await trip!.syncStore.syncNow()
      expect(april(useFinancialStateStore().state)).toMatchObject([{ status: 'pending' }])
      await trip!.syncStore.syncNow()
      expect(april(await trip!.reload())).toHaveLength(1)
    })

    it('si el servidor falla al abrir, la siguiente sincronización crea una sola vez lo que vence', async () => {
      await trip!.asOtherDevice([
        {
          commandId: 'otro-crea-regla',
          action: 'create',
          entityType: 'recurringRule',
          data: {
            id: 'rule-gym',
            name: 'Gimnasio',
            type: 'expense',
            accountId: 'cash-rent',
            categoryId: useRecurringStore().rules[0].categoryId,
            amount: 30,
            currency: 'EUR',
            frequency: 'monthly',
            startDate: '2026-04-01',
            nextRunDate: '2026-04-01',
          },
        },
      ])
      const gym = (state: State) => april(state).filter((item) => item.ruleId === 'rule-gym')
      trip!.setOffline(true)
      await trip!.reboot()
      await useRecurringStore().refreshPending()
      trip!.setOffline(false)

      await trip!.syncStore.syncNow()

      expect(gym(useFinancialStateStore().state)).toHaveLength(1)
      await trip!.syncStore.syncNow()
      expect(gym(await trip!.reload())).toHaveLength(1)
    })

    it('no repite el que otro dispositivo ya creó y saltó', async () => {
      await runWithDb(trip!.testDb.db, materializeDueOccurrences(trip!.userId))
      const created = (
        await runWithDb(trip!.testDb.db, pendingMovements.listByUser(trip!.userId))
      ).find((row) => row.dueDate === '2026-04-01')!
      await trip!.asOtherDevice([
        {
          commandId: 'otro-salta',
          action: 'update',
          entityType: 'pendingMovement',
          entityId: created.id,
          baseVersion: created.version,
          patch: { status: 'skipped' },
        },
      ])

      const sent = trip!.commandBatches().length
      await trip!.syncStore.syncNow()
      expect(april(await trip!.reload())).toMatchObject([{ id: created.id, status: 'skipped' }])
      expect(trip!.commandBatches()).toHaveLength(sent)
    })

    it('la que otro dispositivo pausó no crea nada', async () => {
      const [rule] = useFinancialStateStore().state.recurringRules
      await trip!.asOtherDevice([
        {
          commandId: 'otro-pausa',
          action: 'update',
          entityType: 'recurringRule',
          entityId: rule.id,
          baseVersion: rule.version,
          patch: { status: 'paused' },
        },
      ])

      await trip!.syncStore.syncNow()
      expect(april(await trip!.reload())).toEqual([])
    })
  })

  it.each([
    ['editar', /^No se ha guardado un cambio: Alquiler/],
    ['saltar', /^$/],
    ['editar y saltar', /^$/],
    [
      'editar y confirmar',
      /^No se ha guardado un movimiento: Alquiler \(el vencimiento ya no existe\)\.$/,
    ],
    ['editar y borrar la regla de', /^$/],
  ])(
    'al %s un pendiente cuya regla borró otro dispositivo, avisa solo si se pierde algo',
    async (action, notice) => {
      trip = await startRoundTrip(async (db, userId) => {
        await seedRentPending(db, userId, 'cash-rent')
      })
      await trip.asOtherDevice([
        {
          commandId: 'otro-borra-regla',
          action: 'remove',
          entityType: 'recurringRule',
          entityId: 'rule-rent',
          baseVersion: 1,
        },
      ])

      trip.setOffline(true)
      if (action.startsWith('editar')) {
        const [pending] = useFinancialStateStore().state.pendingMovements
        const edit = { ...confirmFieldsFromPending(pending)!, date: '2026-02-01', amount: 950 }
        expect(await useRecurringStore().editPending('pending-rent', edit)).toBe(true)
      }
      if (action.endsWith('saltar')) await useRecurringStore().skipPending('pending-rent')
      if (action.endsWith('confirmar')) await useRecurringStore().confirmPending('pending-rent')
      if (action.endsWith('regla de')) await useRecurringStore().removeRule('rule-rent')
      trip.setOffline(false)
      await vi.waitFor(async () => {
        await trip!.syncStore.syncNow()
        expect(await trip!.pending()).toEqual([])
      })

      expect(trip.syncStore.unsavedNotice).toMatch(notice)
      expect(useFinancialStateStore().state.pendingMovements).toEqual([])
    },
  )

  it.each([
    ['no tocar', /^$/],
    ['editar', /^No se ha guardado .*: Alquiler/],
    ['saltar', /^$/],
  ])(
    'al %s un pendiente generado sin conexión cuya regla borró otro dispositivo, avisa solo si se pierde algo',
    async (action, notice) => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-02-10T10:00:00Z') })
      trip = await startRoundTrip(async (db, userId) => {
        await seedRentPending(db, userId, 'cash-rent')
      })
      await useRecurringStore().refreshPending()
      await trip.reload()
      trip.setOffline(true)
      vi.setSystemTime(new Date('2026-03-01T10:00:00Z'))
      await useRecurringStore().refreshPending()
      const generated = useFinancialStateStore().state.pendingMovements.find(
        (item) => item.occurrenceDate === '2026-03-01',
      )!
      if (action === 'editar') {
        const edit = { ...confirmFieldsFromPending(generated)!, date: '2026-03-01', amount: 950 }
        expect(await useRecurringStore().editPending(generated.id, edit)).toBe(true)
      }
      if (action === 'saltar') await useRecurringStore().skipPending(generated.id)
      const { version } = (await runWithDb(trip.testDb.db, rules.get(trip.userId, 'rule-rent')))!
      await trip.asOtherDevice([
        {
          commandId: 'otro-borra-regla',
          action: 'remove',
          entityType: 'recurringRule',
          entityId: 'rule-rent',
          baseVersion: version,
        },
      ])
      trip.setOffline(false)
      await vi.waitFor(async () => {
        await trip!.syncStore.syncNow()
        expect(await trip!.pending()).toEqual([])
      })

      expect(trip.syncStore.unsavedNotice).toMatch(notice)
      await trip.syncStore.syncNow()
      expect(trip.syncStore.failedIntentCount).toBe(0)
      expect(useFinancialStateStore().state.pendingMovements).toEqual([])
    },
  )

  it('keeps a pending accounting month through sync and into the confirmed movement (#573)', async () => {
    trip = await startRoundTrip(async (db, userId) => {
      await seedRentPending(db, userId, 'cash-rent')
    })
    const recurring = useRecurringStore()
    expect(
      await recurring.editPending('pending-rent', {
        date: '2026-02-01',
        accountingMonth: 3,
        accountId: 'cash-rent',
        categoryId: useFinancialStateStore().state.categories.find((c) => c.name === 'Vivienda')!
          .id,
        description: 'Alquiler',
        amount: 900,
      }),
    ).toBe(true)

    const reloaded = await trip.reload()
    expect(reloaded.pendingMovements).toHaveLength(1)
    expect(reloaded.pendingMovements[0]).toMatchObject({
      occurrenceDate: '2026-02-01',
      accountingMonth: 3,
    })

    // Confirmar tras recargar crea el movimiento en el mes contable elegido.
    const recurringAfterReload = useRecurringStore()
    expect((await recurringAfterReload.confirmPending('pending-rent')).accepted).toBe(true)
    const confirmed = await trip.reload()
    expect(confirmed.transactions).toHaveLength(1)
    expect(confirmed.transactions[0]).toMatchObject({ date: '2026-02-01', month: 3 })
  })

  it.each(['este dispositivo', 'otro dispositivo'])(
    'borrar en %s el movimiento de una ocurrencia la vuelve a dejar pendiente, sin recargar',
    async (device) => {
      trip = await startRoundTrip(async (db, userId) => {
        await seedRentPending(db, userId, 'cash-rent')
      })
      expect((await useRecurringStore().confirmPending('pending-rent')).accepted).toBe(true)
      const confirmed = await trip.reload()
      expect(confirmed.pendingMovements[0].status).toBe('confirmed')
      const movement = confirmed.transactions[0]

      if (device === 'este dispositivo') {
        expect(await useMovementsStore().deleteTransaction(movement.id)).toBe(true)
        await vi.waitFor(async () => {
          await trip!.syncStore.syncNow()
          expect(await trip!.pending()).toEqual([])
        })
      } else {
        await trip.asOtherDevice([
          {
            commandId: 'other-device-remove',
            action: 'remove',
            entityType: 'transaction',
            entityId: movement.id,
            baseVersion: movement.version,
          },
        ])
      }
      await trip.syncStore.syncNow()

      const { state } = useFinancialStateStore()
      expect(state.transactions).toEqual([])
      expect(state.pendingMovements).toHaveLength(1)
      expect(state.pendingMovements[0]).toMatchObject({
        id: 'pending-rent',
        status: 'pending',
        transactionId: null,
        version: 3,
      })
    },
  )

  it('dos dispositivos crean la misma ocurrencia y convergen en la canónica sin duplicar (#656)', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-10-01' })
    trip = await startRoundTrip(async (db, userId) => {
      const accounts = await import('../../../../src/db/repositories/accounts')
      const rules = await import('../../../../src/db/repositories/recurring-rules')
      const account = await runWithDb(
        db,
        accounts.create(userId, {
          name: 'Cuenta',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      const category = await runWithDb(
        db,
        accounts.createCategory(userId, { name: 'Vivienda', kind: 'expense' }),
      )
      await runWithDb(
        db,
        rules.create(userId, {
          name: 'Alquiler',
          type: 'expense',
          accountId: account.id,
          categoryId: category.id,
          amount: 900,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-09-01',
          lastExecutionDate: '2026-09-01',
          nextRunDate: '2026-10-01',
        }),
      )
    })
    await trip.reload()
    const rule = useRecurringStore().rules[0]
    // Otro dispositivo crea la ocurrencia de octubre y llega al servidor
    // antes de que este cliente abra la app / refresque el calendario.
    await trip.asOtherDevice([
      {
        commandId: 'other-device-october-occurrence',
        action: 'create',
        entityType: 'pendingMovement',
        data: {
          id: 'other-device-pending',
          recurringRuleId: rule.id,
          accountId: rule.accountId,
          categoryId: rule.categoryId,
          amount: rule.amount,
          currency: 'EUR',
          dueDate: '2026-10-01',
          type: 'expense',
          description: rule.description,
          status: 'pending',
        },
      },
    ])

    expect(await useRecurringStore().refreshPending()).toBe(1)
    const pendingRepo = await import('../../../../src/db/repositories/pending-movements')
    expect(await runWithDb(trip.testDb.db, pendingRepo.listByUser(trip.userId))).toHaveLength(1)

    const synced = await trip.reload()
    expect(synced.pendingMovements).toHaveLength(1)
    expect(synced.pendingMovements[0]).toMatchObject({
      id: 'other-device-pending',
      ruleId: rule.id,
      occurrenceDate: '2026-10-01',
      status: 'pending',
    })
    expect(await trip.pending()).toEqual([])
    expect(await runWithDb(trip.testDb.db, pendingRepo.listByUser(trip.userId))).toHaveLength(1)
  })

  it('reconoce como noop un create duplicado de una ocurrencia ya cumplida con sus ids canónicos (#657)', async () => {
    trip = await startRoundTrip(async (db, userId) => {
      const accounts = await import('../../../../src/db/repositories/accounts')
      const rules = await import('../../../../src/db/repositories/recurring-rules')
      const pending = await import('../../../../src/db/repositories/pending-movements')
      const transactions = await import('../../../../src/db/repositories/transactions')
      const account = await runWithDb(
        db,
        accounts.create(userId, {
          id: 'dup-cash',
          name: 'Cuenta',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      const category = await runWithDb(
        db,
        accounts.createCategory(userId, { id: 'dup-cat', name: 'Vivienda', kind: 'expense' }),
      )
      const rule = await runWithDb(
        db,
        rules.create(userId, {
          id: 'dup-rule',
          name: 'Alquiler',
          type: 'expense',
          accountId: account.id,
          categoryId: category.id,
          amount: 900,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-09-01',
          lastExecutionDate: '2026-09-01',
          nextRunDate: '2026-10-01',
        }),
      )
      const movement = await runWithDb(
        db,
        transactions.create(userId, {
          id: 'dup-transaction',
          accountId: account.id,
          categoryId: category.id,
          type: 'expense',
          date: '2026-10-01',
          description: 'Alquiler',
          amount: -900,
          currency: 'EUR',
        }),
      )
      await runWithDb(
        db,
        pending.create(userId, {
          id: 'canonical-occurrence',
          recurringRuleId: rule.id,
          accountId: account.id,
          categoryId: category.id,
          amount: 900,
          currency: 'EUR',
          dueDate: '2026-10-01',
          type: 'expense',
          description: 'Alquiler',
          transactionId: movement.id,
          status: 'confirmed',
        }),
      )
    })
    await trip.reload()
    const syncStore = trip.syncStore
    const rule = useRecurringStore().rules[0]
    const account = useFinancialStateStore().state.accounts[0]
    const category = useFinancialStateStore().state.categories[0]
    await enqueueCommand(syncStore, {
      action: 'create',
      entityType: 'pendingMovement',
      data: {
        id: 'local-duplicate',
        recurringRuleId: rule.id,
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        dueDate: '2026-10-01',
        type: 'expense',
        description: 'Alquiler',
        status: 'pending',
      },
    })
    const reloaded = await trip.reload()
    expect(syncStore.lastError).toBeNull()
    expect(await trip.pending()).toEqual([])
    expect(reloaded.pendingMovements).toHaveLength(1)
    expect(reloaded.pendingMovements[0]).toMatchObject({
      id: 'canonical-occurrence',
      status: 'confirmed',
      transactionId: 'dup-transaction',
    })
  })

  describe('confirmar un pendiente con otra fecha', () => {
    /** A confirmation's patch as earlier versions sent it, or an occurrence to create. */
    const rentOn = (dueDate: string, extra: Record<string, unknown> = {}) => ({
      accountId: 'cash-rent',
      categoryId: useRecurringStore().rules[0].categoryId,
      amount: 900,
      currency: 'EUR',
      dueDate,
      type: 'expense',
      description: 'Alquiler',
      status: 'pending',
      ...extra,
    })
    const occurrences = (state: State) =>
      state.pendingMovements
        .map((item) => [item.occurrenceDate, item.status])
        .toSorted((left, right) => left[0].localeCompare(right[0]))
    const movementDates = (state: State) => state.transactions.map((item) => item.date)

    /** The rent rule with its 2026-02-01 occurrence open; the calendar is at `today`. */
    async function openRent(today: string): Promise<RoundTrip> {
      Object.assign(window, { __FINANCE_TODAY__: today })
      return startRoundTrip(async (db, userId) => {
        await seedRentPending(db, userId, 'cash-rent')
        await runWithDb(
          db,
          rules.update(userId, 'rule-rent', {
            lastExecutionDate: '2026-02-01',
            nextRunDate: '2026-03-01',
          }),
        )
      })
    }

    /**
     * The confirmation of February, dated in March, as earlier versions left it stored: its
     * movement saved and its link refused, or discarded over that. The movement's id is `stuck`.
     */
    async function leaveStuck({ discarded = false } = {}): Promise<RoundTrip & { stuck: string }> {
      const stuckTrip = (trip = await openRent('2026-03-02'))
      await useRecurringStore().refreshPending()
      await stuckTrip.reload()
      const held = stuckTrip.holdSync((commands) =>
        (commands as Array<{ entityType?: string }>).some(
          (command) => command.entityType === 'pendingMovement',
        ),
      )
      await confirmInTwoSteps(stuckTrip.userId, 'pending-rent', { date: '2026-03-01' })
      void stuckTrip.syncStore.syncNow()
      await held.entered
      const [queued] = (await stuckTrip.pending()) as Array<{ command: { commandId: string } }>
      stuckTrip.rejectSyncCommand(queued.command.commandId, 'Rechazada.')
      held.release()
      await vi.waitFor(() => expect(stuckTrip.syncStore.failedIntentCount).toBe(1))
      const { intent } = (await stuckTrip.intents()).find(
        (view) => view.intent.kind === 'pendingConfirmation',
      )!
      if (discarded) await useRecurringStore().discardConfirmation('pending-rent')
      else {
        await stuckTrip.syncStore.runEffect(
          stuckTrip.syncStore.failIntentEffect(
            intent.id,
            'Ya existe una ocurrencia para esa regla y fecha.',
          ),
        )
      }
      return Object.assign(stuckTrip, { stuck: String(intent.payload.transactionId) })
    }

    it('con la de otro abierto cumple el suyo, no el otro, y borrar el gasto lo reabre', async () => {
      trip = await openRent('2026-03-02')
      await useRecurringStore().refreshPending()
      await trip.reload()

      await useRecurringStore().confirmPending('pending-rent', { date: '2026-03-01' })
      const confirmed = await trip.reload()
      const rows = await runWithDb(trip.testDb.db, pendingMovements.listByUser(trip.userId))
      expect(rows.map((row) => [row.dueDate, row.status]).toSorted()).toEqual([
        ['2026-02-01', 'confirmed'],
        ['2026-03-01', 'pending'],
      ])
      expect(movementDates(confirmed)).toEqual(['2026-03-01'])
      expect(trip.syncStore.failedIntentCount).toBe(0)

      expect(await useMovementsStore().deleteTransaction(confirmed.transactions[0].id)).toBe(true)
      expect(occurrences(await trip.reload())).toEqual([
        ['2026-02-01', 'pending'],
        ['2026-03-01', 'pending'],
      ])
    })

    it.each(['sin tocarla', 'tras pulsar «Descartar»'])(
      'una confirmación que ya se quedó atascada se completa sola al abrir la aplicación, %s',
      async (state) => {
        const trip = await leaveStuck({ discarded: state === 'tras pulsar «Descartar»' })
        await trip.reboot()
        const recovered = await trip.reload()
        expect(trip.syncStore.failedIntentCount).toBe(0)
        expect(occurrences(recovered)).toEqual([
          ['2026-02-01', 'confirmed'],
          ['2026-03-01', 'pending'],
        ])
        expect(movementDates(recovered)).toEqual(['2026-03-01'])
        const row = await runWithDb(
          trip.testDb.db,
          pendingMovements.get(trip.userId, 'pending-rent'),
        )
        expect(row).toMatchObject({
          status: 'confirmed',
          transactionId: recovered.transactions[0].id,
        })
      },
    )

    /** Another device confirms the same February with its own corrected movement. */
    async function confirmElsewhere(trip: RoundTrip): Promise<void> {
      const { categoryId } = useRecurringStore().rules[0]
      await trip.asOtherDevice([
        {
          commandId: 'corrected-movement',
          action: 'create',
          entityType: 'transaction',
          data: {
            id: 'corrected-tx',
            accountId: 'cash-rent',
            categoryId,
            type: 'expense',
            date: '2026-02-03',
            description: 'Alquiler corregido',
            amount: 945,
            currency: 'EUR',
          },
        },
        {
          commandId: 'corrected-confirmation',
          action: 'update',
          entityType: 'pendingMovement',
          entityId: 'pending-rent',
          baseVersion: 1,
          patch: {
            status: 'confirmed',
            transactionId: 'corrected-tx',
            amount: 945,
            description: 'Alquiler corregido',
          },
        },
      ])
    }

    /** The recovery of a stuck confirmation that is still good: its own movement, linked once. */
    async function expectRecovered(trip: RoundTrip & { stuck: string }): Promise<void> {
      const state = await trip.reload()
      expect(trip.syncStore.failedIntentCount).toBe(0)
      expect(state.transactions.map((item) => item.id)).toEqual([trip.stuck])
      expect(state.pendingMovements.find((item) => item.id === 'pending-rent')).toMatchObject({
        status: 'confirmed',
        transactionId: trip.stuck,
      })
    }

    /** Its movement is saved and its link is still to do. */
    async function expectHalfDone(trip: RoundTrip): Promise<void> {
      const { steps } = (await trip.intents()).find(
        (view) => view.intent.kind === 'pendingConfirmation',
      )!
      expect(steps.map(({ step, state }) => [step, state === 'confirmed'])).toEqual([
        ['movement', true],
        ['pending', false],
      ])
    }

    async function serverVersion(trip: RoundTrip): Promise<number> {
      const row = await runWithDb(trip.testDb.db, pendingMovements.get(trip.userId, 'pending-rent'))
      return row!.version
    }

    it('una atascada que otro dispositivo ya confirmó con otro importe retira su gasto y deja el del otro', async () => {
      const trip = await leaveStuck()
      await confirmElsewhere(trip)

      await trip.reboot()
      const synced = await trip.reload()
      expect(trip.syncStore.failedIntentCount).toBe(0)
      expect(synced.transactions).toHaveLength(1)
      expect(synced.transactions[0]).toMatchObject({
        id: 'corrected-tx',
        date: '2026-02-03',
        amount: 945,
        description: 'Alquiler corregido',
      })
      expect(synced.pendingMovements.find((item) => item.id === 'pending-rent')).toMatchObject({
        transactionId: 'corrected-tx',
        amount: 945,
      })
      // Its edit was not kept, so the notice must not say so.
      expect(showToast).not.toHaveBeenCalledWith(
        expect.stringContaining('se conservaron tus cambios'),
      )
    })

    it('una atascada no se resuelve con la copia guardada: si el otro dispositivo borró su gasto, queda el de este', async () => {
      const trip = await leaveStuck()
      const { intent } = (await trip.intents()).find(
        (view) => view.intent.kind === 'pendingConfirmation',
      )!
      // This device sees the other's confirmation while its own is refused for something else.
      await trip.syncStore.runEffect(trip.syncStore.failIntentEffect(intent.id, 'Otro motivo.'))
      await confirmElsewhere(trip)
      await trip.reload()
      await trip.syncStore.runEffect(
        trip.syncStore.failIntentEffect(
          intent.id,
          'Ya existe una ocurrencia para esa regla y fecha.',
        ),
      )
      await trip.asOtherDevice([
        {
          commandId: 'corrected-removed',
          action: 'remove',
          entityType: 'transaction',
          entityId: 'corrected-tx',
          baseVersion: 1,
        },
      ])

      await trip.reboot()
      await expectRecovered(trip)
    })

    it('una atascada sin copia guardada no se toma por deshecha', async () => {
      const trip = await leaveStuck()
      await trip.syncStore.dispose()
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(`finance-tracker-cache:${trip.userId}`)
        request.onsuccess = () => resolve()
        request.onerror = () => reject(request.error)
      })

      await trip.reboot()
      await expectRecovered(trip)
    })

    it('una atascada que otro dispositivo confirmó y deshizo se enlaza sobre la versión del servidor', async () => {
      const trip = await leaveStuck()
      await confirmElsewhere(trip)
      await trip.asOtherDevice([
        {
          commandId: 'corrected-removed',
          action: 'remove',
          entityType: 'transaction',
          entityId: 'corrected-tx',
          baseVersion: 1,
        },
      ])
      const sent = trip.commandBatches().length

      await trip.reboot()
      await expectRecovered(trip)
      expect(trip.commandBatches()).toHaveLength(sent + 1)
    })

    it('si el servidor rechaza siempre la versión, deja de reenviar y «Reintentar» la completa cuando la admite', async () => {
      const opened = (trip = await openRent('2026-03-02'))
      await opened.reload()
      // As after restoring a backup: the server goes back behind the version this device holds.
      const seen = await serverVersion(opened)
      await opened.testDb.db.update(pendingRows).set({ version: seen - 1 })
      const links = () =>
        (opened.commandBatches().flat() as Array<{ entityType?: string }>).filter(
          (command) => command.entityType === 'pendingMovement',
        )

      await confirmInTwoSteps(opened.userId, 'pending-rent')
      await vi.waitFor(async () => {
        await opened.syncStore.syncNow()
        expect(opened.syncStore.failedIntentCount).toBe(1)
      })
      expect(links()).toHaveLength(5)

      // Opening the application again brings the server's copy, and its version.
      await opened.reboot()
      expect(opened.syncStore.failedIntentCount).toBe(1)
      await useRecurringStore().retryConfirmation('pending-rent')
      const completed = await opened.reload()
      expect(opened.syncStore.failedIntentCount).toBe(0)
      expect(links()).toHaveLength(6)
      expect(completed.transactions).toHaveLength(1)
      expect(occurrences(completed)).toContainEqual(['2026-02-01', 'confirmed'])
    })

    it('una a medias cuyo pendiente aún no llegó al servidor no se cierra: se podría confirmar dos veces', async () => {
      const opened = (trip = await openRent('2026-03-02'))
      await opened.reload()
      opened.setOffline(true)
      await useRecurringStore().refreshPending()
      const march = useRecurringStore().pendingMovements.find(
        (item) => item.occurrenceDate === '2026-03-01',
      )!
      await confirmInTwoSteps(opened.userId, march.id)
      const created = (
        (await opened.pending()) as Array<{
          command: { commandId: string; action: string; entityType: string }
        }>
      ).find(
        ({ command }) => command.action === 'create' && command.entityType === 'pendingMovement',
      )!
      opened.rejectSyncCommand(created.command.commandId, 'Rechazada.')
      opened.setOffline(false)
      await opened.reboot()
      await useRecurringStore().discardConfirmation(march.id)
      await opened.reboot()

      await expectHalfDone(opened)
    })

    it('una a medias cuya regla rechazó el servidor no se cierra: su movimiento está guardado', async () => {
      const opened = (trip = await openRent('2026-03-02'))
      await opened.reload()
      opened.setOffline(true)
      const [{ accountId, categoryId }] = useRecurringStore().rules
      await useRecurringStore().addRule({
        type: 'expense',
        accountId,
        categoryId,
        description: 'Gimnasio',
        amount: 30,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-03-01',
      })
      const gym = useRecurringStore().pendingMovements.find(
        (item) => item.description === 'Gimnasio',
      )!
      await confirmInTwoSteps(opened.userId, gym.id)
      const created = (
        (await opened.pending()) as Array<{ command: { commandId: string; entityType: string } }>
      ).find(({ command }) => command.entityType === 'recurringRule')!
      opened.rejectSyncCommand(created.command.commandId, 'Rechazada.')
      opened.setOffline(false)
      await opened.reboot()
      await opened.reboot()

      await expectHalfDone(opened)
    })

    it.each([
      {
        cause: 'borró la regla',
        command: { action: 'remove', entityType: 'recurringRule', entityId: 'rule-rent' },
        left: [],
        movements: ['2026-03-01'],
      },
      {
        cause: 'saltó el pendiente',
        command: {
          action: 'update',
          entityType: 'pendingMovement',
          entityId: 'pending-rent',
          patch: { status: 'skipped' },
        },
        left: [
          ['2026-02-01', 'skipped'],
          ['2026-03-01', 'pending'],
        ],
        movements: ['2026-03-01'],
      },
      {
        cause: 'borró el movimiento',
        command: { action: 'remove', entityType: 'transaction' },
        left: [
          ['2026-02-01', 'pending'],
          ['2026-03-01', 'pending'],
        ],
        movements: [],
      },
    ])(
      'una a medias se cierra si otro dispositivo $cause, y enseña lo que hay en el servidor',
      async ({ command, left, movements }) => {
        const trip = await leaveStuck({ discarded: true })
        const entityId = command.entityId ?? trip.stuck
        const { version } = [
          ...useRecurringStore().rules,
          ...useRecurringStore().pendingMovements,
          ...useFinancialStateStore().transactions,
        ].find((item) => item.id === entityId)!
        await trip.asOtherDevice([
          { commandId: 'other-device', ...command, entityId, baseVersion: version ?? 1 },
        ])

        await trip.reboot()
        await trip.reload()
        const shown = await trip.reboot()
        expect(trip.syncStore.failedIntentCount).toBe(0)
        expect(occurrences(shown)).toEqual(left)
        expect(movementDates(shown)).toEqual(movements)
      },
    )

    it('desde un dispositivo sin actualizar, que manda su fecha como vencimiento, tampoco lo mueve', async () => {
      trip = await openRent('2026-03-02')
      await useRecurringStore().refreshPending()
      await trip.reload()
      const confirmation = rentOn('2026-03-01', {
        status: 'confirmed',
        transactionId: 'old-client-tx',
      })
      await trip.asOtherDevice([
        {
          commandId: 'old-client-movement',
          action: 'create',
          entityType: 'transaction',
          data: {
            id: 'old-client-tx',
            accountId: 'cash-rent',
            categoryId: confirmation.categoryId,
            type: 'expense',
            date: '2026-03-01',
            description: 'Alquiler',
            amount: 900,
            currency: 'EUR',
          },
        },
        {
          commandId: 'old-client-confirmation',
          action: 'update',
          entityType: 'pendingMovement',
          entityId: 'pending-rent',
          baseVersion: 1,
          patch: confirmation,
        },
      ])

      expect(occurrences(await trip.reload())).toEqual([
        ['2026-02-01', 'confirmed'],
        ['2026-03-01', 'pending'],
      ])
    })

    it('sin red, no toma por suyo el vencimiento de esa fecha que confirmó otro dispositivo', async () => {
      trip = await openRent('2026-03-02')
      const [february] = useRecurringStore().openPendingMovements
      await useRecurringStore().confirmPending(february.id)
      await useRecurringStore().refreshPending()
      await trip.reload()
      Object.assign(window, { __FINANCE_TODAY__: '2026-05-02' })
      trip.setOffline(true)
      await useRecurringStore().refreshPending()
      const april = useRecurringStore().openPendingMovements.find(
        (item) => item.occurrenceDate === '2026-04-01',
      )!
      await useRecurringStore().confirmPending(april.id, { date: '2026-05-01' })
      await trip.reloadOffline()

      await trip.asOtherDevice([
        {
          commandId: 'other-may-movement',
          action: 'create',
          entityType: 'transaction',
          data: {
            id: 'other-may-tx',
            accountId: 'cash-rent',
            categoryId: april.categoryId,
            type: 'expense',
            date: '2026-05-01',
            description: 'Alquiler de mayo',
            amount: 900,
            currency: 'EUR',
          },
        },
        {
          commandId: 'other-may',
          action: 'create',
          entityType: 'pendingMovement',
          data: rentOn('2026-05-01', {
            id: 'other-may',
            recurringRuleId: 'rule-rent',
            status: 'confirmed',
            transactionId: 'other-may-tx',
          }),
        },
        {
          commandId: 'other-april',
          action: 'create',
          entityType: 'pendingMovement',
          data: rentOn('2026-04-01', { id: 'other-april', recurringRuleId: 'rule-rent' }),
        },
      ])
      trip.setOffline(false)

      const synced = await trip.reload()
      expect(occurrences(synced)).toEqual([
        ['2026-02-01', 'confirmed'],
        ['2026-03-01', 'pending'],
        ['2026-04-01', 'confirmed'],
        ['2026-05-01', 'confirmed'],
      ])
      expect(movementDates(synced).toSorted()).toEqual(['2026-02-01', '2026-05-01', '2026-05-01'])
    })
  })
})

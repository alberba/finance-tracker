import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as accounts from '../../../../src/db/repositories/accounts'
import * as integrationsRepository from '../../../../src/db/repositories/integrations'
import * as market from '../../../../src/db/repositories/market'
import * as transactionsRepository from '../../../../src/db/repositories/transactions'
import { listChangesSince } from '../../../../src/db/repositories/sync'
import type { Db } from '../../../../src/db/client'
import { transactions } from '../../../../src/db/schema'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useInvestmentStore } from '../../../../src/stores/investment'
import { useMovementsStore } from '../../../../src/stores/movements'
import { useRecurringStore } from '../../../../src/stores/recurring'
import { useSettingsStore } from '../../../../src/stores/settings'
import { useUiStore } from '../../../../src/stores/ui'
import { startRoundTrip, type RoundTrip } from './harness'
import { runWithDb } from '../../../../src/db/database'
import {
  accountLedgers,
  bookValue,
  investedCapital,
  monthEnd,
} from '../../../../src/domain/investment/account-ledger'

const accountId = 'movement-account'
const investmentAccountId = 'movement-investment'
const categoryIds = { Acciones: '', Fondos: '', Ocio: '', Nómina: '' }
let investmentInput = {
  date: '2026-09-12',
  time: '10:30',
  side: 'buy',
  symbol: 'VWCE',
  categoryId: categoryIds.Acciones,
  unitPrice: '120.50',
  units: '10',
  fee: '1.20',
  currency: 'USD',
  exchangeRate: '0.9368',
  accountId,
  destinationAccountId: investmentAccountId,
  declared: true,
}

describe('round trip: shared movement commands (#263)', () => {
  let trip: RoundTrip
  let instrumentId: string

  beforeEach(async () => {
    trip = await startRoundTrip(async (db, userId) => {
      await runWithDb(
        db,
        accounts.create(userId, {
          id: accountId,
          name: 'MyInvestor',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      await runWithDb(
        db,
        accounts.create(userId, {
          id: investmentAccountId,
          name: 'Cartera',
          kind: 'investment',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      categoryIds.Acciones = (
        await runWithDb(
          db,
          accounts.createCategory(userId, { name: 'Acciones', kind: 'investment' }),
        )
      ).id
      categoryIds.Fondos = (
        await runWithDb(db, accounts.createCategory(userId, { name: 'Fondos', kind: 'investment' }))
      ).id
      categoryIds.Ocio = (
        await runWithDb(db, accounts.createCategory(userId, { name: 'Ocio', kind: 'expense' }))
      ).id
      categoryIds.Nómina = (
        await runWithDb(db, accounts.createCategory(userId, { name: 'Nómina', kind: 'income' }))
      ).id
      investmentInput = { ...investmentInput, categoryId: categoryIds.Acciones }
      const instrument = await runWithDb(
        db,
        market.createInstrument({
          symbol: 'VWCE',
          market: '',
          type: 'etf',
          provider: 'yahoo',
          currency: 'USD',
        }),
      )
      // A catalog instrument is addressed by its server id (#613).
      instrumentId = instrument.id
      await runWithDb(
        db,
        market.createUserInstrument(userId, {
          instrumentId: instrument.id,
        }),
      )
      const canonicalInstrument = await runWithDb(
        db,
        market.createInstrument({
          symbol: 'IWDA',
          market: '',
          type: 'etf',
          provider: 'yahoo',
          currency: 'USD',
        }),
      )
      await runWithDb(
        db,
        market.createUserInstrument(userId, {
          instrumentId: canonicalInstrument.id,
        }),
      )
    })
  })

  afterEach(() => trip.cleanup())

  describe('un cambio sobre un movimiento cuya alta ya salió llega al servidor', () => {
    const hasCreate = (commands: unknown[]) =>
      commands.some((command) => (command as { action: string }).action === 'create')

    function addDinner(): void {
      useMovementsStore().addTransaction({
        date: '2026-09-12',
        month: 9,
        type: 'expense',
        description: 'Cena',
        accountId,
        categoryId: categoryIds.Ocio,
        amount: 40,
      })
    }

    const MOMENTS: Record<string, (act: () => void) => Promise<void>> = {
      'con el alta en camino': async (act) => {
        const gate = trip.holdSync(hasCreate)
        addDinner()
        await gate.entered
        const queued = JSON.stringify(await trip.pending())
        act()
        await vi.waitFor(async () => expect(JSON.stringify(await trip.pending())).not.toBe(queued))
        gate.release()
      },
      'tras recargar con la respuesta del alta perdida': async (act) => {
        trip.loseNextResponse()
        addDinner()
        await vi.waitFor(() => expect(trip.syncStore.syncStatus).toBe('error'))
        trip.setOffline(true)
        await trip.reboot()
        act()
        await trip.reloadOffline()
        trip.setOffline(false)
      },
      'con el alta aceptada y sin releer': async (act) => {
        trip.failChangesAfterNextSync()
        addDinner()
        // El `State` aún no ha visto la versión que confirma el servidor.
        const seen = useFinancialStateStore().transactions[0]
        await vi.waitFor(async () => {
          expect(trip.commandBatches().some(hasCreate)).toBe(true)
          expect(await trip.pending()).toHaveLength(0)
        })
        useFinancialStateStore().commitState((draft) => {
          draft.transactions = [{ ...seen }]
        })
        act()
        trip.setChangesFailing(false)
      },
    }
    const moments = Object.entries(MOMENTS)

    it.each(moments)('editarlo, %s', async (_moment, during) => {
      await during(() => {
        const { id } = useFinancialStateStore().transactions[0]
        useMovementsStore().saveEdit(id, {
          date: '2026-09-12',
          accountId,
          type: 'expense',
          categoryId: categoryIds.Ocio,
          description: 'Cena corregida',
          amount: '55',
        })
      })

      const { transactions: reloaded } = await trip.reload()
      expect(reloaded.map(({ description, amount }) => [description, amount])).toEqual([
        ['Cena corregida', 55],
      ])
    })

    it.each(moments)('borrarlo, %s', async (_moment, during) => {
      await during(() => {
        useMovementsStore().deleteTransaction(useFinancialStateStore().transactions[0].id)
      })

      expect((await trip.reload()).transactions).toEqual([])
    })
  })

  it('keeps the accounting month chosen apart from the date after sync and reload (#337)', async () => {
    expect(
      useMovementsStore().addTransaction({
        date: '2026-01-31',
        month: 2,
        type: 'expense',
        accountId,
        categoryId: categoryIds.Ocio,
        description: 'Cena',
        amount: 40,
      }),
    ).toBe(true)
    const created = await trip.reload()
    const id = created.transactions[0].id
    expect(created.transactions[0]).toMatchObject({ date: '2026-01-31', month: 2 })

    expect(
      useMovementsStore().saveEdit(id, {
        date: '2026-01-31',
        month: 1,
        accountId,
        type: 'expense',
        categoryId: categoryIds.Ocio,
        description: 'Cena',
        amount: '40',
      }),
    ).toBe(true)
    const afterEdit = await trip.reload()
    expect(afterEdit.transactions[0]).toMatchObject({ month: 1 })
    expect((await trip.testDb.db.select().from(transactions))[0].accountingMonth).toBeNull()
  })

  it('keeps December (12) apart from the date month on the way to the server and back (#337)', async () => {
    expect(
      useMovementsStore().addTransaction({
        date: '2026-11-30',
        month: 12,
        type: 'expense',
        accountId,
        categoryId: categoryIds.Ocio,
        description: 'Regalo',
        amount: 20,
      }),
    ).toBe(true)
    const reloaded = await trip.reload()
    expect(reloaded.transactions[0]).toMatchObject({ month: 12 })
    expect((await trip.testDb.db.select().from(transactions))[0].accountingMonth).toBe(12)
  })

  it('keeps the operation, own currency, time and declaration when edited from Movimientos', async () => {
    expect(useInvestmentStore().addMovement(investmentInput)).toBe(true)
    const first = await trip.reload()
    const id = first.transactions[0].id
    const changes = await runWithDb(
      trip.testDb.db as unknown as Db,
      listChangesSince(trip.userId, 0),
    )
    const createPayload = changes
      .filter((change) => change.entityType === 'transaction' && change.entityId === id)
      .flatMap((change) => (change.payload ? [JSON.parse(change.payload)] : []))
      .find((payload) => payload.tradeDetail)
    expect(createPayload).toMatchObject({
      tradeDetail: {
        instrumentId,
        side: 'buy',
        units: 10,
        unitPrice: 120.5,
        fee: 1.2,
        currency: 'USD',
        exchange: { currency: 'USD', rate: 0.9368, shownIn: 'base' },
      },
    })

    await trip.asOtherDevice([
      {
        commandId: 'remote-movement-description',
        action: 'update',
        entityType: 'transaction',
        entityId: id,
        baseVersion: 1,
        patch: { description: 'Compra desde otro dispositivo' },
      },
    ])
    await trip.syncStore.syncNow()
    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      description: 'Compra desde otro dispositivo',
      symbol: 'VWCE',
      side: 'buy',
      units: 10,
      unitPrice: 120.5,
      fee: 1.2,
    })

    expect(
      useMovementsStore().saveEdit(id, {
        date: '2026-09-13',
        accountId,
        type: 'investment',
        categoryId: categoryIds.Acciones,
        description: 'Compra revisada',
        amount: '1206.20',
      }),
    ).toBe(true)

    const reloaded = await trip.reload()
    expect(reloaded.transactions[0]).toMatchObject({
      id,
      description: 'Compra revisada',
      time: '10:30',
      declared: true,
      movementCurrency: 'EUR',
      symbol: 'VWCE',
      side: 'buy',
      units: 10,
      unitPrice: 120.5,
      fee: 1.2,
      instrumentId,
    })
  })

  describe('una compra en dólares (#694)', () => {
    const DOLLARS = { ...investmentInput, unitPrice: '200', units: '10', fee: '0' }
    const input = (changes: Partial<typeof DOLLARS> & { shownIn?: 'base' | 'operation' } = {}) => ({
      ...DOLLARS,
      categoryId: categoryIds.Acciones,
      ...changes,
    })
    const moved = () => {
      const ledgers = accountLedgers(useFinancialStateStore().state)
      const at = monthEnd(2026, 9)
      return {
        cash: bookValue(ledgers.get(accountId)!, at),
        invested: investedCapital(ledgers.get(investmentAccountId)!, at),
      }
    }

    it.each(['base', 'operation'] as const)(
      'guardada en «%s», resta y suma los mismos euros y conserva sus dólares al recargar',
      async (shownIn) => {
        expect(useInvestmentStore().addMovement(input({ shownIn }))).toBe(true)
        expect(moved()).toEqual({ cash: -1873.6, invested: 1873.6 })

        const reloaded = await trip.reload()
        expect(reloaded.transactions[0]).toMatchObject({
          amount: 1873.6,
          movementCurrency: 'EUR',
          units: 10,
          unitPrice: 200,
          fee: 0,
          exchange: { currency: 'USD', rate: 0.9368, shownIn },
        })
        expect(moved()).toEqual({ cash: -1873.6, invested: 1873.6 })
      },
    )

    it.each([
      ['con un cambio de cero', { exchangeRate: '0' }],
      ['con una moneda que no existe', { currency: 'EU' }],
    ])('%s no se guarda', (_case, changes) => {
      expect(useInvestmentStore().addMovement(input(changes))).toBe(false)
      expect(useFinancialStateStore().transactions).toHaveLength(0)
    })

    it('una pestaña anterior al cambio no lo borra: se rechaza su comando entero, una sola vez', async () => {
      useInvestmentStore().addMovement(input())
      const { transactions: saved } = await trip.reload()
      await trip.syncStore.enqueueCommand({
        action: 'update',
        entityType: 'transaction',
        entityId: saved[0].id,
        baseVersion: 1,
        patch: {
          description: 'Editada en la pestaña vieja',
          amount: 2000,
          operation: { instrumentId, side: 'buy', units: 10, unitPrice: 200, fee: 0 },
        },
      })
      await trip.syncStore.syncNow()

      expect(trip.syncStore.lastError).toContain('Recarga la página')
      expect(await trip.pending()).toEqual([])
      const sent = trip.commandBatches().length
      const reloaded = await trip.reload()
      expect(trip.commandBatches()).toHaveLength(sent)
      expect(reloaded.transactions[0]).toMatchObject({
        description: saved[0].description,
        amount: 1873.6,
        exchange: { currency: 'USD', rate: 0.9368 },
      })
    })

    it('al editarla usa el cambio del formulario, y en la moneda base lo quita', async () => {
      useInvestmentStore().addMovement(input())
      const { transactions: saved } = await trip.reload()
      const edit = (operation: { currency: string; exchangeRate: string }) =>
        useMovementsStore().saveEdit(saved[0].id, {
          date: saved[0].date,
          accountId,
          destinationAccountId: investmentAccountId,
          type: 'investment',
          categoryId: categoryIds.Acciones,
          description: saved[0].description,
          amount: String(saved[0].amount),
          operation: { side: 'buy', units: '20', unitPrice: '200', fee: '1', ...operation },
        })

      expect(edit({ currency: 'USD', exchangeRate: '' })).toBe(false)
      expect(edit({ currency: 'USD', exchangeRate: '0,94' })).toBe(true)
      let reloaded = await trip.reload()
      expect(reloaded.transactions[0]).toMatchObject({
        amount: 3760.94,
        movementCurrency: 'EUR',
        fee: 1,
        exchange: { currency: 'USD', rate: 0.94, shownIn: 'base' },
      })

      expect(edit({ currency: 'EUR', exchangeRate: '' })).toBe(true)
      reloaded = await trip.reload()
      expect(reloaded.transactions[0]).toMatchObject({ amount: 4001, movementCurrency: 'EUR' })
      expect(reloaded.transactions[0]).not.toHaveProperty('exchange')
    })
  })

  it('una compra recurrente editada aquí sustituye a la que otro dispositivo apuntó en dólares (#694)', async () => {
    const template = {
      accountId,
      destinationAccountId: investmentAccountId,
      categoryId: categoryIds.Acciones,
      type: 'investment',
      amount: 200,
      currency: 'EUR',
    }
    const operation = { instrumentId, side: 'buy', units: 2, unitPrice: 100, fee: 0 }
    await trip.asOtherDevice([
      {
        commandId: 'seed-rule',
        action: 'create',
        entityType: 'recurringRule',
        data: {
          ...template,
          ...operation,
          id: 'purchase-rule',
          name: 'Compra recurrente',
          frequency: 'monthly',
          startDate: '2026-09-12',
          nextRunDate: '2026-10-12',
        },
      },
      {
        commandId: 'seed-pending',
        action: 'create',
        entityType: 'pendingMovement',
        data: {
          ...template,
          ...operation,
          id: 'pending-purchase',
          recurringRuleId: 'purchase-rule',
          dueDate: '2026-09-12',
          status: 'pending',
        },
      },
    ])
    await trip.reload()
    trip.setOffline(true)
    const exchange = { currency: 'USD', rate: 0.9368, shownIn: 'base' }
    await trip.asOtherDevice([
      {
        commandId: 'other-create',
        action: 'create',
        entityType: 'transaction',
        data: {
          ...template,
          id: 'other-device-tx',
          date: '2026-09-12',
          description: 'En dólares',
          amount: 187.36,
          operation: { ...operation, exchange },
        },
      },
      {
        commandId: 'other-confirm',
        action: 'update',
        entityType: 'pendingMovement',
        entityId: 'pending-purchase',
        baseVersion: 1,
        patch: { status: 'confirmed', transactionId: 'other-device-tx' },
      },
    ])
    const confirmed = await useRecurringStore().confirmPending('pending-purchase', {
      description: 'Compra recurrente',
      units: 3,
    })
    expect(confirmed).toMatchObject({ accepted: true })

    trip.setOffline(false)
    const synced = await trip.reload()
    expect(synced.transactions).toHaveLength(1)
    expect(synced.transactions[0]).toMatchObject({
      id: 'other-device-tx',
      amount: 300,
      units: 3,
      unitPrice: 100,
    })
    expect(synced.transactions[0]).not.toHaveProperty('exchange')
  })

  it('keeps time and declaration when converted to expense, and removes only the operation', async () => {
    useInvestmentStore().addMovement(investmentInput)
    const first = await trip.reload()
    const id = first.transactions[0].id
    expect(
      useMovementsStore().saveEdit(id, {
        date: '2026-09-12',
        accountId,
        type: 'expense',
        categoryId: categoryIds.Ocio,
        description: 'Gasto reclasificado',
        amount: '1206.20',
      }),
    ).toBe(true)

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      time: '10:30',
      declared: true,
    })
    const reloaded = await trip.reload()
    expect(reloaded.transactions[0]).toMatchObject({
      type: 'expense',
      time: '10:30',
      declared: true,
      movementCurrency: 'EUR',
    })
    expect(reloaded.transactions[0]).not.toHaveProperty('units')
    expect(reloaded.transactions[0]).not.toHaveProperty('symbol')
  })

  it.each(['absent', 'partial', 'invalid', 'inferred side'])(
    'keeps the stored operation when the local operation is %s',
    async (availability) => {
      const side = availability === 'inferred side' ? 'sell' : 'buy'
      useInvestmentStore().addMovement({ ...investmentInput, side })
      const first = await trip.reload()
      const id = first.transactions[0].id
      // A partially reconstructed client snapshot must not turn missing data into a deletion.
      useFinancialStateStore().commitState((draft) => {
        const movement = draft.transactions[0]
        if (availability === 'absent') {
          delete movement.side
          delete movement.units
          delete movement.unitPrice
        } else if (availability === 'partial') {
          delete movement.unitPrice
        } else if (availability === 'invalid') {
          movement.units = NaN
        } else {
          delete movement.side
        }
      })
      useMovementsStore().saveEdit(id, {
        date: '2026-09-12',
        accountId,
        type: 'investment',
        categoryId: categoryIds.Acciones,
        description: 'Compra sin información local completa',
        amount: '1206.20',
      })

      const reloaded = await trip.reload()
      expect(reloaded.transactions[0]).toMatchObject({
        symbol: 'VWCE',
        side,
        units: 10,
        unitPrice: 120.5,
        fee: 1.2,
      })
    },
  )

  it('una inversión sin cuenta destino no se publica (#622)', async () => {
    useMovementsStore().addTransaction({
      date: '2026-09-12',
      month: 9,
      type: 'investment',
      accountId,
      categoryId: categoryIds.Acciones,
      description: 'Inversión sin operación',
      amount: 100,
    })
    const reloaded = await trip.reload()
    expect(reloaded.transactions).toHaveLength(0)
  })

  it('convertir un gasto en inversión sin cuenta destino no se publica (#622)', async () => {
    useMovementsStore().addTransaction({
      date: '2026-09-12',
      month: 9,
      type: 'expense',
      accountId,
      categoryId: categoryIds.Ocio,
      description: 'Gasto',
      amount: 100,
    })
    const first = await trip.reload()
    useMovementsStore().saveEdit(first.transactions[0].id, {
      date: '2026-09-12',
      accountId,
      type: 'investment',
      categoryId: categoryIds.Acciones,
      description: 'Inversión sin compra',
      amount: '100',
    })
    const reloaded = await trip.reload()
    expect(reloaded.transactions[0]).toMatchObject({ type: 'expense', amount: 100 })
    expect(reloaded.transactions[0]).not.toHaveProperty('side')
    expect(reloaded.transactions[0]).not.toHaveProperty('units')
    expect(reloaded.transactions[0]).not.toHaveProperty('unitPrice')
  })

  it('keeps both buy and sell operations during bulk account and category edits', async () => {
    useInvestmentStore().addMovement(investmentInput)
    await trip.reload()
    useInvestmentStore().addMovement({ ...investmentInput, symbol: 'IWDA', side: 'sell' })
    const first = await trip.reload()
    useSettingsStore().addEntity('cash', 'Otro broker', '0')
    const targetAccount = useFinancialStateStore().accounts.find(
      (account) => account.name === 'Otro broker',
    )!
    await trip.reload()
    useUiStore().ui.txSelectedIds = first.transactions.map((movement) => movement.id)
    useMovementsStore().applyBulkChanges({
      type: '',
      accountId: targetAccount.id,
      categoryId: categoryIds.Fondos,
    })

    const reloaded = await trip.reload()
    expect(reloaded.transactions).toHaveLength(2)
    for (const original of first.transactions) {
      expect(reloaded.transactions.find((movement) => movement.id === original.id)).toMatchObject({
        accountId: targetAccount.id,
        categoryId: categoryIds.Fondos,
        symbol: original.symbol,
        instrumentId: original.instrumentId,
        side: original.side,
        units: 10,
        unitPrice: 120.5,
        fee: 1.2,
        time: '10:30',
        declared: true,
        movementCurrency: 'EUR',
      })
    }
  })

  describe('cambiar el tipo en lote', () => {
    function addDinner(): void {
      useMovementsStore().addTransaction({
        date: '2026-09-12',
        month: 9,
        type: 'expense',
        accountId,
        categoryId: categoryIds.Ocio,
        description: 'Cena',
        amount: 40,
      })
    }

    it.each([
      { type: 'income', chosen: '', expected: null, case: 'otro tipo sin elegir categoría' },
      { type: 'income', chosen: 'Nómina', expected: 'Nómina', case: 'otro tipo y su categoría' },
      { type: 'expense', chosen: '', expected: 'Ocio', case: 'el tipo que ya tenía' },
    ] as const)('deja la categoría que corresponde: $case', async ({ type, chosen, expected }) => {
      addDinner()
      const { id } = (await trip.reload()).transactions[0]
      useUiStore().ui.txSelectedIds = [id]
      useMovementsStore().applyBulkChanges({
        type,
        accountId: '',
        categoryId: chosen && categoryIds[chosen],
      })

      expect((await trip.reload()).transactions[0]).toMatchObject({
        type,
        categoryId: expected && categoryIds[expected],
      })
    })

    it('una venta pasa a ingreso con su importe en positivo y sin la operación', async () => {
      useInvestmentStore().addMovement({ ...investmentInput, side: 'sell' })
      const sale = (await trip.reload()).transactions[0]
      expect(sale.amount).toBeLessThan(0)
      useUiStore().ui.txSelectedIds = [sale.id]
      useMovementsStore().applyBulkChanges({ type: 'income', accountId: '', categoryId: '' })

      const income = (await trip.reload()).transactions[0]
      expect(income).toMatchObject({ type: 'income', categoryId: null, amount: -sale.amount })
      expect(income).not.toHaveProperty('units')
      expect(income).not.toHaveProperty('destinationAccountId')
    })
  })

  it('confirms a pending purchase with its operation and time', async () => {
    await trip.asOtherDevice([
      {
        commandId: 'seed-rule',
        action: 'create',
        entityType: 'recurringRule',
        data: {
          id: 'purchase-rule',
          name: 'Compra recurrente',
          type: 'investment',
          accountId,
          destinationAccountId: investmentAccountId,
          categoryId: categoryIds.Acciones,
          amount: 1206.2,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-09-12',
          nextRunDate: '2026-10-12',
          instrumentId,
          side: 'buy',
          units: 10,
          unitPrice: 120.5,
          fee: 1.2,
          time: '10:30',
        },
      },
      {
        commandId: 'seed-pending',
        action: 'create',
        entityType: 'pendingMovement',
        data: {
          id: 'pending-purchase',
          recurringRuleId: 'purchase-rule',
          accountId,
          destinationAccountId: investmentAccountId,
          amount: 1206.2,
          currency: 'EUR',
          dueDate: '2026-09-12',
          type: 'investment',
          categoryId: categoryIds.Acciones,
          description: 'Compra recurrente',
          instrumentId,
          side: 'buy',
          units: 10,
          unitPrice: 120.5,
          fee: 1.2,
          time: '10:30',
        },
      },
    ])
    await trip.reload()
    expect((await useRecurringStore().confirmPending('pending-purchase')).accepted).toBe(true)
    const reloaded = await trip.reload()
    expect(reloaded.transactions[0]).toMatchObject({
      symbol: 'VWCE',
      side: 'buy',
      units: 10,
      unitPrice: 120.5,
      fee: 1.2,
      time: '10:30',
      declared: false,
    })
    expect(reloaded.pendingMovements[0].status).toBe('confirmed')
  })

  it('persists an offline edit through a restart and later synchronization', async () => {
    useInvestmentStore().addMovement(investmentInput)
    const first = await trip.reload()
    trip.setOffline(true)
    useMovementsStore().saveEdit(first.transactions[0].id, {
      date: '2026-09-12',
      accountId,
      type: 'investment',
      categoryId: categoryIds.Acciones,
      description: 'Compra editada sin conexión',
      amount: '1206.20',
    })
    const offline = await trip.reloadOffline()
    expect(offline.transactions[0]).toMatchObject({
      description: 'Compra editada sin conexión',
      movementCurrency: 'EUR',
      time: '10:30',
      declared: true,
      symbol: 'VWCE',
      side: 'buy',
      units: 10,
      unitPrice: 120.5,
      fee: 1.2,
    })
    trip.setOffline(false)
    const reloaded = await trip.reload()
    // Everything the offline State showed survives the sync; only the
    // version moves on (#624: the State now carries it).
    const { version: offlineVersion, ...expected } = offline.transactions[0]
    expect(reloaded.transactions[0]).toMatchObject(expected)
    expect(reloaded.transactions[0].version).toBeGreaterThan(offlineVersion ?? 0)
  })

  it('can reference an account still awaiting server confirmation', async () => {
    trip.setOffline(true)
    useSettingsStore().addEntity('cash', 'Cuenta sin conexión', '0')
    const pendingAccountId = useFinancialStateStore().accounts.find(
      (account) => account.name === 'Cuenta sin conexión',
    )!.id
    useInvestmentStore().addMovement({ ...investmentInput, accountId: pendingAccountId })
    const offline = await trip.reloadOffline()
    expect(offline.transactions[0]).toMatchObject({ accountId: pendingAccountId, units: 10 })
    trip.setOffline(false)
    const reloaded = await trip.reload()
    expect(reloaded.transactions[0]).toMatchObject({
      accountId: pendingAccountId,
      symbol: 'VWCE',
      units: 10,
    })
    expect(await trip.pending()).toEqual([])
  })

  it('skips a command when its required account cannot be resolved', async () => {
    useInvestmentStore().addMovement({ ...investmentInput, accountId: 'unresolved-account' })
    const reloaded = await trip.reload()
    expect(reloaded.transactions).toEqual([])
    expect(await trip.pending()).toEqual([])
  })

  it('preserves an offline queued create when its local operation becomes incomplete', async () => {
    trip.setOffline(true)
    useInvestmentStore().addMovement(investmentInput)
    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(1))
    const movement = useFinancialStateStore().transactions[0]
    useFinancialStateStore().commitState((draft) => {
      delete draft.transactions[0].side
      delete draft.transactions[0].units
      delete draft.transactions[0].unitPrice
    })
    useMovementsStore().saveEdit(movement.id, {
      date: movement.date,
      accountId,
      type: 'investment',
      categoryId: categoryIds.Acciones,
      description: 'Compra actualizada sin conexión',
      amount: '1206.20',
    })

    const offline = await trip.reloadOffline()
    expect(offline.transactions[0]).toMatchObject({
      description: 'Compra actualizada sin conexión',
      symbol: 'VWCE',
      side: 'buy',
      units: 10,
      unitPrice: 120.5,
      fee: 1.2,
      movementCurrency: 'EUR',
    })
    trip.setOffline(false)
    expect((await trip.reload()).transactions[0]).toMatchObject(offline.transactions[0])
  })

  it('addresses a migrated movement by its server id (#611)', async () => {
    const transactionsRepository = await import('../../../../src/db/repositories/transactions')
    await runWithDb(
      trip.testDb.db as unknown as Db,
      transactionsRepository.create(trip.userId, {
        id: 'server-tx-1',
        accountId,
        categoryId: categoryIds.Ocio,
        type: 'expense',
        date: '2026-09-12',
        description: 'Gasto migrado',
        amount: 33,
        currency: 'EUR',
      }),
    )

    const loaded = await trip.reload()
    expect(loaded.transactions).toHaveLength(1)
    expect(loaded.transactions[0]).toMatchObject({
      id: 'server-tx-1',
      description: 'Gasto migrado',
    })

    expect(
      useMovementsStore().saveEdit('server-tx-1', {
        date: '2026-09-13',
        accountId,
        type: 'expense',
        categoryId: categoryIds.Ocio,
        description: 'Gasto migrado editado',
        amount: '44',
      }),
    ).toBe(true)

    const reloaded = await trip.reload()
    expect(reloaded.transactions[0]).toMatchObject({
      id: 'server-tx-1',
      description: 'Gasto migrado editado',
      amount: 44,
    })
    const rows = await trip.testDb.db.select().from(transactions)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'server-tx-1' })

    expect(useMovementsStore().deleteTransaction('server-tx-1')).toBe(true)
    expect((await trip.reload()).transactions).toEqual([])
    expect(await trip.testDb.db.select().from(transactions)).toEqual([])
  })

  it('edits an ordinary income', async () => {
    const type = 'income'
    useMovementsStore().addTransaction({
      date: '2026-09-12',
      month: 9,
      type,
      accountId,
      categoryId: type === 'income' ? categoryIds.Nómina : categoryIds.Ocio,
      description: 'Movimiento ordinario',
      amount: 100,
    })
    const first = await trip.reload()
    const id = first.transactions[0].id
    useMovementsStore().saveEdit(id, {
      date: '2026-09-13',
      accountId,
      type,
      categoryId: type === 'income' ? categoryIds.Nómina : categoryIds.Ocio,
      description: 'Movimiento corregido',
      amount: '200',
    })
    const edited = await trip.reload()
    expect(edited.transactions[0]).toMatchObject({
      id,
      type,
      amount: 200,
      description: 'Movimiento corregido',
    })
  })
})

describe('round trip: imported movement protections (#263)', () => {
  let trip: RoundTrip
  let providerCategoryId = ''

  beforeEach(async () => {
    providerCategoryId = ''
    trip = await startRoundTrip(async (db, userId) => {
      providerCategoryId = (
        await runWithDb(db, accounts.createCategory(userId, { name: 'Cripto', kind: 'investment' }))
      ).id
      await runWithDb(
        db,
        accounts.create(userId, {
          id: accountId,
          name: 'Bitvavo',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      await runWithDb(
        db,
        accounts.create(userId, {
          id: investmentAccountId,
          name: 'Crypto',
          kind: 'investment',
          currency: 'EUR',
          openingBalance: 0,
        }),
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
      const movement = await runWithDb(
        db,
        transactionsRepository.create(userId, {
          accountId,
          destinationAccountId: investmentAccountId,
          type: 'investment',
          date: '2026-09-12',
          description: 'Compra 0.00008878285 BTC',
          amount: 6.85,
          currency: 'EUR',
          time: '10:30:15',
          operation: {
            instrumentId: instrument.id,
            side: 'buy',
            units: 0.00008878285,
            unitPrice: 76953,
            fee: 0.02,
          },
        }),
      )
      const connection = await runWithDb(
        db,
        integrationsRepository.createConnection(userId, {
          provider: 'broker-x',
          accountId,
          settings: { startDate: '2019-01-01', timeZone: 'Europe/Madrid' },
        }),
      )
      const operation = await runWithDb(
        db,
        integrationsRepository.createProviderOperation(userId, {
          connectionId: connection.id,
          provider: connection.provider,
          externalId: 'remote-purchase',
          executedAt: '2026-09-12T08:30:15.000Z',
          timeZone: 'Europe/Madrid',
          side: 'buy',
          instrumentId: instrument.id,
          symbol: 'BTC',
          quantity: '0.00008878285',
          unitPrice: '76953',
          fee: '0.01789334395',
          amount: '6.85',
          currency: 'EUR',
        }),
      )
      await runWithDb(
        db,
        integrationsRepository.createMovementLink(userId, {
          provider: connection.provider,
          connectionId: connection.id,
          providerOperationId: operation.id,
          transactionId: movement.id,
          role: 'origin',
          reason: 'Importación automática',
        }),
      )
    })
  })
  afterEach(() => trip.cleanup())

  it('edits only local metadata of an imported movement and keeps its financial fields', async () => {
    const original = useFinancialStateStore().transactions[0]
    const saved = useMovementsStore().saveEdit(original.id, {
      date: '2026-09-12',
      month: 11,
      accountId,
      destinationAccountId: investmentAccountId,
      type: 'investment',
      categoryId: providerCategoryId,
      description: 'Mis notas locales',
      amount: '6.85',
      declared: true,
    })
    expect(saved).toBe(true)
    const reloaded = await trip.reload()
    expect(reloaded.transactions).toHaveLength(1)
    expect(reloaded.transactions[0]).toMatchObject({
      id: original.id,
      date: '2026-09-12',
      month: 11,
      accountId,
      destinationAccountId: investmentAccountId,
      type: 'investment',
      categoryId: providerCategoryId,
      description: 'Mis notas locales',
      declared: true,
      amount: 6.85,
    })
    expect(reloaded.transactions[0].side).toBe('buy')
    expect(reloaded.transactions[0].units).toBeCloseTo(0.00008878285)
    expect(reloaded.transactions[0].unitPrice).toBe(76953)
  })

  it('rejects an edit that tries to change provider-governed financial fields', async () => {
    const original = useFinancialStateStore().transactions[0]
    expect(
      useMovementsStore().saveEdit(original.id, {
        date: '2026-09-13',
        accountId,
        destinationAccountId: investmentAccountId,
        type: 'investment',
        categoryId: categoryIds.Ocio,
        description: 'No debería guardarse',
        amount: '7.00',
        declared: true,
      }),
    ).toBe(false)
    expect((await trip.reload()).transactions).toEqual([original])
    expect(await trip.pending()).toEqual([])
  })

  it.each([
    {
      action: 'editing from Movimientos',
      expectedResult: false,
      run: (id: string) =>
        useMovementsStore().saveEdit(id, {
          date: '2026-09-12',
          accountId,
          type: 'expense',
          categoryId: categoryIds.Ocio,
          description: 'Forbidden edit',
          amount: '100',
        }),
    },
    {
      action: 'deleting from Movimientos',
      expectedResult: false,
      run: (id: string) => useMovementsStore().deleteTransaction(id),
    },
    {
      action: 'bulk editing',
      expectedResult: undefined,
      run: (id: string) => {
        useUiStore().ui.txSelectedIds = [id]
        useMovementsStore().applyBulkChanges({
          type: 'expense',
          accountId: '',
          categoryId: categoryIds.Ocio,
        })
      },
    },
    {
      action: 'bulk deleting',
      expectedResult: undefined,
      run: (id: string) => {
        useUiStore().ui.txSelectedIds = [id]
        useMovementsStore().deleteSelected()
      },
    },
  ])('$action preserves the imported movement', async ({ run, expectedResult }) => {
    const original = useFinancialStateStore().transactions[0]
    expect(run(original.id)).toBe(expectedResult)
    expect((await trip.reload()).transactions).toEqual([original])
    expect(await trip.pending()).toEqual([])
  })
})

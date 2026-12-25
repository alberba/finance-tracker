// @vitest-environment happy-dom
/**
 * Dos dispositivos cambian cosas distintas de lo mismo antes de recibir lo del otro: quedan los dos
 * cambios. Sobre el mismo campo gana el último en llegar (ADR 0003).
 */

import { getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as accounts from '../../../../src/db/repositories/accounts'
import * as goals from '../../../../src/db/repositories/goals'
import * as subscriptions from '../../../../src/db/repositories/subscriptions'
import * as transactions from '../../../../src/db/repositories/transactions'
import * as userSettings from '../../../../src/db/repositories/user-settings'
import * as wealth from '../../../../src/db/repositories/wealth'
import { runWithDb } from '../../../../src/db/database'
import { wealthSnapshotOf, type CloseParts } from '../../../../src/lib/wealth-snapshots'
import type { SyncEntityType } from '../../../../src/lib/server/sync/command-schemas'
import type { State } from '../../../../src/scripts/types'
import { useBudgetStore } from '../../../../src/stores/budget'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useGoalsStore } from '../../../../src/stores/goals'
import { useMovementsStore, type EditedTransactionInput } from '../../../../src/stores/movements'
import { useSettingsStore, type SettingsPatch } from '../../../../src/stores/settings'
import { useSyncStore } from '../../../../src/stores/sync'
import { useWealthStore } from '../../../../src/stores/wealth'
import { createTestPinia } from '../../../helpers/pinia'
import { startRoundTrip, type RoundTrip } from './harness'

const YEAR = 2026
const COMBINED = 'se ha combinado con una versión más reciente'

describe('round trip: dos dispositivos cambian lo mismo', () => {
  let trip: RoundTrip
  let toast: HTMLElement

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2026-07-15T10:00:00'), toFake: ['Date'] })
    toast = document.createElement('div')
    toast.id = 'toast'
    document.body.append(toast)
    trip = await startRoundTrip(async (db, userId) => {
      const currency = 'EUR'
      await runWithDb(db, userSettings.create(userId, { theme: 'claro-hueso' }))
      for (const [id, kind] of [
        ['banco', 'cash'],
        ['hucha', 'cash'],
        ['broker', 'investment'],
      ] as const) {
        await runWithDb(
          db,
          accounts.create(userId, { id, name: id, kind, currency, openingBalance: 100 }),
        )
      }
      await runWithDb(
        db,
        accounts.createCategory(userId, { id: 'viaje', name: 'Viaje', kind: 'saving' }),
      )
      await runWithDb(
        db,
        accounts.createCategory(userId, { id: 'casa', name: 'Casa', kind: 'expense' }),
      )
      await runWithDb(
        db,
        accounts.createCategory(userId, { id: 'ocio', name: 'Ocio', kind: 'expense' }),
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
      await runWithDb(
        db,
        transactions.create(userId, {
          id: 'ahorro',
          accountId: 'banco',
          destinationAccountId: 'hucha',
          categoryId: 'viaje',
          type: 'saving',
          date: '2026-06-02',
          description: 'Apartado',
          amount: 30,
          currency,
        }),
      )
      await runWithDb(
        db,
        goals.create(userId, {
          id: 'meta',
          key: 'saving:meta',
          name: 'Japón',
          categoryId: 'viaje',
          targetAmount: 3000,
          currency,
        }),
      )
      await runWithDb(
        db,
        subscriptions.create(userId, {
          id: 'cuota',
          name: 'Música',
          accountId: 'banco',
          categoryId: 'casa',
          amount: 10,
          currency,
          frequency: 'monthly',
          startDate: '2026-08-01',
          nextChargeDate: '2026-08-01',
        }),
      )
    })
  })

  afterEach(() => {
    toast.remove()
    trip.cleanup()
    vi.useRealTimers()
  })

  const otherDevice = (
    entityType: SyncEntityType,
    entityId: string,
    patch: Record<string, unknown>,
    baseVersion = 1,
  ) =>
    trip.asOtherDevice([
      {
        commandId: `otro-${entityId}-${baseVersion}`,
        action: 'update',
        entityType,
        entityId,
        baseVersion,
        patch,
      },
    ])

  /** Makes changes without a connection, so they are based on what this device had. */
  async function offline(change: () => void, queued = 1): Promise<void> {
    trip.setOffline(true)
    change()
    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(queued))
  }

  async function reconnect() {
    trip.setOffline(false)
    return trip.reload()
  }

  /** Reconnects, but only the first send gets through. */
  async function onlyFirstSend(): Promise<void> {
    const network = vi.mocked(fetch).getMockImplementation()!
    let sent = 0
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === '/api/sync' && (sent += 1) > 1) throw new TypeError('Failed to fetch')
      return network(url, init)
    })
    trip.setOffline(false)
    await trip.syncStore.syncNow()
    vi.mocked(fetch).mockImplementation(network)
  }

  function editMovement(id: string, change: Partial<EditedTransactionInput>): void {
    const movement = useFinancialStateStore().transactions.find((item) => item.id === id)!
    useMovementsStore().saveEdit(id, { ...movement, amount: String(movement.amount), ...change })
  }

  describe('un movimiento', () => {
    it('conserva el importe del otro al cambiar aquí la descripción, y dice que se ha combinado', async () => {
      await offline(() => editMovement('gasto', { description: 'Super del barrio' }))
      await otherDevice('transaction', 'gasto', { amount: 75 })

      expect((await reconnect()).transactions).toContainEqual(
        expect.objectContaining({ id: 'gasto', description: 'Super del barrio', amount: 75 }),
      )
      expect(toast.textContent).toContain(COMBINED)
    })

    it('dice una sola vez que se han combinado varios aunque salgan en envíos distintos', async () => {
      const ids = ['uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis']
      await trip.asOtherDevice(
        ids.map((id) => ({
          commandId: `otro-crea-${id}`,
          action: 'create',
          entityType: 'transaction',
          data: {
            id,
            accountId: 'banco',
            categoryId: 'casa',
            type: 'expense',
            date: '2026-06-03',
            description: id,
            amount: 10,
            currency: 'EUR',
          },
        })),
      )
      await trip.reload()
      await offline(
        () => ids.forEach((id) => editMovement(id, { description: `${id} aquí` })),
        ids.length,
      )
      for (const id of ['uno', 'seis']) await otherDevice('transaction', id, { amount: 75 })
      const told: Array<string | null> = []
      const observer = new MutationObserver((records) => {
        for (const { addedNodes } of records)
          for (const node of addedNodes) told.push(node.textContent)
      })
      observer.observe(toast, { childList: true })

      const { transactions } = await reconnect()
      observer.disconnect()

      expect(transactions.filter((row) => row.amount === 75)).toHaveLength(2)
      expect(told).toEqual([expect.stringContaining(COMBINED)])
    })

    it('se queda con el último importe si los dos lo cambian, sin decir que se ha combinado', async () => {
      await offline(() => editMovement('gasto', { amount: '80' }))
      await otherDevice('transaction', 'gasto', { amount: 75 })

      expect((await reconnect()).transactions).toContainEqual(
        expect.objectContaining({ id: 'gasto', amount: 80 }),
      )
      expect(toast.textContent).toContain('se ha aplicado sobre una versión más reciente')
    })

    it('llega con todas las ediciones seguidas de aquí y la del otro', async () => {
      await offline(() => {
        editMovement('gasto', { description: 'Super del barrio' })
        editMovement('gasto', { amount: '80' })
      }, 2)
      await otherDevice('transaction', 'gasto', { declared: true })

      expect((await reconnect()).transactions).toContainEqual(
        expect.objectContaining({
          id: 'gasto',
          description: 'Super del barrio',
          amount: 80,
          declared: true,
        }),
      )
    })

    it('lleva juntos el tipo y las cuentas: un ahorro con otro origen no queda en gasto', async () => {
      await offline(() =>
        editMovement('ahorro', { accountId: 'hucha', destinationAccountId: 'banco' }),
      )
      await otherDevice('transaction', 'ahorro', {
        type: 'expense',
        accountId: 'banco',
        destinationAccountId: null,
        operation: null,
      })

      expect((await reconnect()).transactions).toContainEqual(
        expect.objectContaining({
          id: 'ahorro',
          type: 'saving',
          accountId: 'hucha',
          destinationAccountId: 'banco',
        }),
      )
    })
  })

  describe('varios cambios seguidos de aquí en la misma fila', () => {
    const NOTICE = 'una versión más reciente'
    const edits = () =>
      trip.commandBatches().flat() as Array<{ commandId: string; baseVersion: number }>

    /**
     * Makes `change` the moment the queue lets go of the change just sent, when the screen still
     * has the version before it.
     */
    function onceConfirmed(change: () => void): Promise<void> {
      const sent = trip.commandBatches().length
      const real = IDBDatabase.prototype.transaction
      return new Promise((resolve) => {
        const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
          this: IDBDatabase,
          ...args: Parameters<typeof real>
        ) {
          const tx = real.apply(this, args)
          const settles = this.name.startsWith('finance-tracker-outbox') && args[1] === 'readwrite'
          if (settles && trip.commandBatches().length > sent) {
            spy.mockRestore()
            tx.addEventListener('complete', () => {
              change()
              resolve()
            })
          }
          return tx
        } as typeof real)
      })
    }

    const updateCell = (amount: number) =>
      useBudgetStore().updateBudgetValue('casa', YEAR, 8, amount)

    it.each([
      {
        name: 'tres ediciones de un movimiento',
        first: () => editMovement('gasto', { description: 'Super del barrio' }),
        next: () => {
          editMovement('gasto', { amount: '80' })
          editMovement('gasto', { categoryId: 'ocio' })
        },
        requests: 3,
        left: (state: State) => state.transactions.find((row) => row.id === 'gasto'),
        expected: { description: 'Super del barrio', amount: 80, categoryId: 'ocio' },
      },
      {
        name: 'editar y borrar un movimiento',
        first: () => editMovement('gasto', { amount: '80' }),
        next: () => useMovementsStore().deleteTransaction('gasto'),
        requests: 2,
        left: (state: State) => state.transactions.find((row) => row.id === 'gasto'),
        expected: undefined,
      },
      {
        name: 'tres importes de una celda de presupuesto',
        first: () => updateCell(100),
        next: () => {
          updateCell(150)
          updateCell(200)
        },
        requests: 3,
        left: (state: State) => state.budgetCells.find((cell) => cell.categoryId === 'casa'),
        expected: { amount: 200 },
      },
    ])('$name no chocan entre sí', async ({ first, next, requests, left, expected }) => {
      await trip.asOtherDevice([
        {
          commandId: 'otro-celda',
          action: 'create',
          entityType: 'budgetEntry',
          data: { categoryId: 'casa', year: YEAR, month: 8, amount: 50, currency: 'EUR' },
        },
      ])
      await trip.reload()
      const confirmed = onceConfirmed(next)
      first()
      await confirmed

      const row = left(await trip.reload())
      if (expected) expect(row).toMatchObject(expected)
      else expect(row).toBeUndefined()
      expect(toast.textContent).not.toContain(NOTICE)
      expect(edits()).toHaveLength(requests)
    })

    it('si otro cambió la fila tras el primero, el tercero avisa de que pisa lo suyo aunque el segundo solo se combine', async () => {
      const network = vi.mocked(fetch).getMockImplementation()!
      vi.mocked(fetch).mockImplementation(async (url, init) => {
        const response = await network(url, init)
        if (url === '/api/sync' && edits().length === 1) {
          await otherDevice('transaction', 'gasto', { amount: 75, declared: true }, 2)
        }
        return response
      })
      const confirmed = onceConfirmed(() => {
        editMovement('gasto', { description: 'Super del barrio' })
        editMovement('gasto', { amount: '80' })
      })
      editMovement('gasto', { categoryId: 'ocio' })
      await confirmed

      expect((await trip.reload()).transactions).toContainEqual(
        expect.objectContaining({
          id: 'gasto',
          categoryId: 'ocio',
          description: 'Super del barrio',
          amount: 80,
          declared: true,
        }),
      )
      expect(toast.textContent).toContain('se ha aplicado sobre una versión más reciente')
    })

    it('tampoco chocan dos que esperan sin conexión, hechos antes y después de ver el primero', async () => {
      const connected = (onLine: boolean) => {
        vi.stubGlobal('navigator', { onLine })
        window.dispatchEvent(new Event(onLine ? 'online' : 'offline'))
      }
      const confirmed = onceConfirmed(() => {
        connected(false)
        editMovement('gasto', { amount: '80' })
      })
      editMovement('gasto', { description: 'Super del barrio' })
      await confirmed
      const shown = () => useFinancialStateStore().transactions.find((row) => row.id === 'gasto')
      await vi.waitFor(() => expect(shown()).toMatchObject({ version: 2, amount: 80 }))
      editMovement('gasto', { categoryId: 'ocio' })
      await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(2))
      connected(true)

      expect((await trip.reload()).transactions).toContainEqual(
        expect.objectContaining({ id: 'gasto', amount: 80, categoryId: 'ocio' }),
      )
      expect(toast.textContent).not.toContain(NOTICE)
    })

    it('el que se hace en otra pestaña, que aún no ha visto el primero, tampoco choca', async () => {
      const otherPinia = createTestPinia()
      const otherTab = useSyncStore(otherPinia)
      await otherTab.init(trip.userId)
      const thisPinia = getActivePinia()
      const confirmed = onceConfirmed(() => {
        setActivePinia(otherPinia)
        editMovement('gasto', { amount: '80' })
        setActivePinia(thisPinia)
      })
      editMovement('gasto', { description: 'Super del barrio' })
      await confirmed
      await vi.waitFor(async () => {
        expect(edits().length).toBeGreaterThan(1)
        expect(await trip.pending()).toEqual([])
      })
      await otherTab.dispose()

      expect(edits()).toHaveLength(2)
      expect(toast.textContent).not.toContain(NOTICE)
      expect((await trip.reload()).transactions).toContainEqual(
        expect.objectContaining({ id: 'gasto', description: 'Super del barrio', amount: 80 }),
      )
    })

    it('si se pierde la respuesta del primero, se reenvía igual y el segundo va detrás', async () => {
      trip.loseNextResponse()
      editMovement('gasto', { description: 'Super del barrio' })
      await vi.waitFor(() => expect(trip.syncStore.syncStatus).toBe('error'))
      editMovement('gasto', { amount: '80' })

      await trip.reload()
      const [first, resent, second, ...rest] = edits()
      expect(resent).toEqual(first)
      expect(second).toMatchObject({ baseVersion: 2, patch: { amount: 80 } })
      expect(rest).toEqual([])
      expect(toast.textContent).not.toContain(NOTICE)
    })
  })

  describe('los ajustes', () => {
    const APPLIED = 'se ha aplicado sobre una versión más reciente'
    const otherSettings = (patch: Record<string, unknown>) =>
      trip.asOtherDevice([
        { commandId: 'otro-ajustes', action: 'settingsUpdate', baseVersion: 1, patch },
      ])
    const save = (patch: SettingsPatch) => void useSettingsStore().applySettingsPatch(patch)

    it('se queda con el último si los dos cambian el mismo, y lo dice', async () => {
      await offline(() => save({ theme: 'oscuro-fuerte' }))
      await otherSettings({ theme: 'claro-blanco' })

      expect(await reconnect()).toMatchObject({ theme: 'oscuro-fuerte' })
      expect(toast.textContent).toContain(APPLIED)
    })

    it('conserva el del otro y los de aquí si son distintos, y dice que se ha combinado', async () => {
      await offline(() => save({ theme: 'oscuro-suave' }))
      await offline(() => save({ theme: 'oscuro-fuerte' }), 2)
      await otherSettings({ currency: 'USD' })

      expect(await reconnect()).toMatchObject({ theme: 'oscuro-fuerte', currency: 'USD' })
      expect(toast.textContent).toContain(COMBINED)
    })

    it('compara las cuentas de liquidez, que no van en la fila de ajustes', async () => {
      await offline(() => void useSettingsStore().setLiquidity('banco', true))
      await otherSettings({ twrLiquidityAccountIds: ['hucha'] })

      expect((await reconnect()).twrLiquidityAccountIds).toEqual(['banco'])
      expect(toast.textContent).toContain(APPLIED)
    })
  })

  it('no dice que un cambio se ha aplicado si el servidor lo rechaza al repetirlo', async () => {
    await offline(() => editMovement('gasto', { categoryId: 'ocio', amount: '80' }))
    await otherDevice('transaction', 'gasto', { amount: 75 })
    await trip.asOtherDevice([
      {
        commandId: 'otro-borra-ocio',
        action: 'remove',
        entityType: 'category',
        entityId: 'ocio',
        baseVersion: 1,
      },
    ])

    trip.setOffline(false)
    await trip.syncStore.syncNow()
    expect(await trip.pending()).toEqual([])
    expect(trip.syncStore.unsavedNotice).not.toBeNull()
    expect(toast.textContent).not.toContain('una versión más reciente')
  })

  describe('el aviso de un cambio que otro dispositivo pisó espera al reintento', () => {
    const APPLIED = 'Tu cambio se ha aplicado sobre una versión más reciente.'
    let notices: string[]
    let observer: MutationObserver

    beforeEach(async () => {
      notices = []
      observer = new MutationObserver(() => notices.push(toast.textContent))
      observer.observe(toast, { childList: true })
      await offline(() => editMovement('gasto', { amount: '80' }))
      await otherDevice('transaction', 'gasto', { amount: 75 })
    })
    afterEach(() => observer.disconnect())

    /** The first send meets the conflict; the one that repeats the change does not get through. */
    async function conflictOnly(): Promise<void> {
      await onlyFirstSend()
      expect(await trip.pending()).toHaveLength(1)
      expect(notices).not.toContain(APPLIED)
    }

    it('y sale aunque lo envíe la página ya recargada', async () => {
      await conflictOnly()
      await trip.reboot()

      expect(await trip.pending()).toEqual([])
      expect(notices.filter((notice) => notice === APPLIED)).toHaveLength(1)
    })

    it('y sale una vez aunque lo envíe otra pestaña', async () => {
      await conflictOnly()
      const otherTab = useSyncStore(createTestPinia())
      await otherTab.init(trip.userId)
      expect(await trip.pending()).toEqual([])
      await trip.syncStore.syncNow()
      await otherTab.dispose()

      expect(notices.filter((notice) => notice === APPLIED)).toHaveLength(1)
    })
  })

  describe('la categoría de un movimiento y su tipo', () => {
    const movement = async () =>
      (await reconnect()).transactions.find((item) => item.id === 'gasto')

    it('no deja en un ingreso del otro la categoría de gasto elegida aquí', async () => {
      await offline(() => editMovement('gasto', { categoryId: 'ocio' }))
      await otherDevice('transaction', 'gasto', { type: 'income', categoryId: null })

      expect(await movement()).toMatchObject({ type: 'income', categoryId: null })
    })
  })

  describe('si uno de los cambios del envío pisó al otro y el siguiente se repite', () => {
    const APPLIED = 'se ha aplicado sobre una versión más reciente'

    beforeEach(async () => {
      await offline(() =>
        useWealthStore().saveSnapshot([{ id: 'banco', value: 800 }], {
          year: YEAR,
          month: 6,
        }),
      )
      await offline(() => editMovement('gasto', { description: 'Super del barrio' }), 2)
      await trip.asOtherDevice([
        {
          commandId: 'otro-cierre',
          action: 'create',
          entityType: 'wealthSnapshot',
          data: {
            id: 'otro',
            snapshotDate: '2026-06-01',
            year: YEAR,
            month: 6,
            balances: [{ accountId: 'banco', balance: 1000, currency: 'EUR' }],
          },
        },
      ])
      await otherDevice('transaction', 'gasto', { amount: 75 })
    })

    it('el aviso no dice que se ha combinado', async () => {
      await reconnect()
      expect(trip.commandBatches()[0]).toHaveLength(2)
      expect(toast.textContent).toContain(APPLIED)
    })

    it('avisa del primero aunque el repetido no llegue a salir', async () => {
      await onlyFirstSend()
      expect(await trip.pending()).toHaveLength(1)
      expect(toast.textContent).toContain(APPLIED)
    })

    it('avisa del primero aunque el repetido lo envíe otra pestaña', async () => {
      const notices: Array<string | null> = []
      const observer = new MutationObserver(() => notices.push(toast.textContent))
      observer.observe(toast, { childList: true })
      const otherTab = useSyncStore(createTestPinia())
      await otherTab.init(trip.userId)
      const gate = trip.holdSync()
      trip.setOffline(false)
      const first = trip.syncStore.syncNow()
      await gate.entered
      const second = otherTab.flush()
      gate.release()
      await Promise.all([first, second])
      await otherTab.dispose()
      observer.disconnect()

      expect(await trip.pending()).toEqual([])
      expect(notices.filter((notice) => notice?.includes(APPLIED))).toHaveLength(1)
      expect(notices.filter((notice) => notice?.includes(COMBINED))).toHaveLength(1)
    })
  })

  it('una cuenta conserva el saldo inicial del otro al cambiar aquí el nombre', async () => {
    await offline(() => useSettingsStore().saveEntity('banco', 'Banco Azul', 100))
    await otherDevice('account', 'banco', { openingBalance: 3000 })

    expect((await reconnect()).accounts).toContainEqual(
      expect.objectContaining({ id: 'banco', name: 'Banco Azul', openingBalance: 3000 }),
    )
  })

  it('un objetivo conserva el importe del otro al cambiar aquí el nombre', async () => {
    await offline(() =>
      useGoalsStore().updateSavingGoal('meta', {
        name: 'Japón en mayo',
        categoryId: 'viaje',
        targetAmount: 3000,
      }),
    )
    await otherDevice('goal', 'meta', { targetAmount: 4000 })

    expect((await reconnect()).goals).toContainEqual(
      expect.objectContaining({ id: 'meta', name: 'Japón en mayo', targetAmount: 4000 }),
    )
  })

  it('una suscripción conserva el importe del otro al pausarla aquí', async () => {
    await offline(() => useMovementsStore().setSubscriptionActive('cuota', false))
    await otherDevice('subscription', 'cuota', { amount: 12 })

    expect((await reconnect()).subscriptions).toContainEqual(
      expect.objectContaining({ id: 'cuota', active: false, amount: 12 }),
    )
  })

  it('una suscripción que pasa a anual conserva su próximo cobro aunque el otro lo adelantara un mes', async () => {
    const [{ name, amount, accountId, categoryId, nextChargeDate }] =
      useFinancialStateStore().subscriptions
    await offline(() =>
      useMovementsStore().updateSubscription('cuota', {
        name,
        amount,
        accountId,
        categoryId: categoryId!,
        nextChargeDate,
        frequency: 'yearly',
      }),
    )
    await otherDevice('subscription', 'cuota', { nextChargeDate: '2026-09-01' })

    expect((await reconnect()).subscriptions).toContainEqual(
      expect.objectContaining({ id: 'cuota', frequency: 'yearly', nextChargeDate: '2026-08-01' }),
    )
  })

  it('al cambiar de día con la app abierta, no vuelve el cobro que el otro ya hizo y borró', async () => {
    await otherDevice('subscription', 'cuota', { nextChargeDate: '2026-09-01' })
    vi.setSystemTime(new Date('2026-08-02T10:00:00'))
    await trip.syncStore.syncNow()

    const { subscriptions, transactions } = await trip.reload()
    expect(transactions.filter((row) => row.subscriptionId === 'cuota')).toEqual([])
    expect(subscriptions).toContainEqual(
      expect.objectContaining({ id: 'cuota', nextChargeDate: '2026-09-01' }),
    )
  })

  describe('el avance automático de una suscripción', () => {
    /** The app reaches the charge date without a connection: the charge and the next date wait. */
    async function advanceOffline(): Promise<void> {
      vi.setSystemTime(new Date('2026-08-02T10:00:00'))
      await offline(() => void useMovementsStore().refreshSubscriptions(), 2)
    }

    it('no pisa la fecha y la frecuencia que eligió el otro, ni avisa', async () => {
      await advanceOffline()
      await otherDevice('subscription', 'cuota', {
        frequency: 'yearly',
        startDate: '2026-08-20',
        nextChargeDate: '2026-08-20',
      })

      expect((await reconnect()).subscriptions).toContainEqual(
        expect.objectContaining({
          id: 'cuota',
          frequency: 'yearly',
          nextChargeDate: '2026-08-20',
        }),
      )
      expect(toast.textContent).not.toContain('una versión más reciente')
    })

    describe('si el otro cambió solo el importe', () => {
      const charge = () =>
        useFinancialStateStore().transactions.find((row) => row.date === '2026-08-01')

      beforeEach(async () => {
        await advanceOffline()
        await otherDevice('subscription', 'cuota', { amount: 12 })
      })

      it('se recalcula sin recargar ni repetir el gasto', async () => {
        trip.setOffline(false)
        await trip.syncStore.syncNow()
        expect(await trip.pending()).toEqual([])
        expect(useFinancialStateStore().subscriptions).toContainEqual(
          expect.objectContaining({ id: 'cuota', amount: 12, nextChargeDate: '2026-09-01' }),
        )
        // The attempt that conflicts and the one worked out again: no more.
        const advances = trip
          .commandBatches()
          .flat()
          .filter((command) => (command as { entityType: string }).entityType === 'subscription')
        expect(advances).toHaveLength(2)

        const state = await trip.reload()
        expect(state.transactions.filter((row) => row.date === '2026-08-01')).toHaveLength(1)
      })

      it('no devuelve el gasto que la persona borró antes de reconectar', async () => {
        useMovementsStore().deleteTransaction(charge()!.id)
        await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(3))

        await reconnect()
        const state = await trip.reload()
        expect(charge()).toBeUndefined()
        expect(state.subscriptions).toContainEqual(
          expect.objectContaining({ id: 'cuota', amount: 12, nextChargeDate: '2026-09-01' }),
        )
      })
    })
  })

  describe('el cierre de un mes', () => {
    const close = (edits: Parameters<ReturnType<typeof useWealthStore>['saveSnapshot']>[0]) =>
      useWealthStore().saveSnapshot(edits, { year: YEAR, month: 6 })
    const balances = async () =>
      wealthSnapshotOf((await reconnect()).wealthSnapshots, YEAR, 6)?.balances
    const parts = async () => wealthSnapshotOf((await reconnect()).wealthSnapshots, YEAR, 6)?.parts
    const inEuros = (accountId: string, balance: number | null, held?: CloseParts) => ({
      accountId,
      balance,
      currency: 'EUR',
      ...(held ? { parts: held } : {}),
    })
    const createdElsewhere = (balance: ReturnType<typeof inEuros>) =>
      trip.asOtherDevice([
        {
          commandId: 'otro-cierre',
          action: 'create',
          entityType: 'wealthSnapshot',
          data: {
            id: 'otro',
            snapshotDate: '2026-06-01',
            year: YEAR,
            month: 6,
            balances: [balance],
          },
        },
      ])

    it('cada saldo conserva lo que tenía su cuenta si cada uno cierra una', async () => {
      await offline(() =>
        close([
          { id: 'broker', value: 2000, parts: { holdings: { etf: 1500, plan: null }, other: 500 } },
        ]),
      )
      await createdElsewhere(inEuros('hucha', 1000, { holdings: { oro: 900 } }))

      expect(await parts()).toEqual({
        broker: { holdings: { etf: 1500, plan: null }, other: 500 },
        hucha: { holdings: { oro: 900 } },
      })
    })

    it('si queda el saldo del otro, queda lo que él guardó con ese saldo', async () => {
      await offline(() =>
        close([
          {
            id: 'broker',
            value: 2000,
            filled: true,
            parts: { holdings: { etf: 1500, plan: null }, other: 500 },
          },
        ]),
      )
      await createdElsewhere(inEuros('broker', 1900, { holdings: { etf: 1400, plan: null } }))

      expect(await parts()).toEqual({ broker: { holdings: { etf: 1400, plan: null } } })
    })

    it('junta los saldos de los dos cuando ambos lo cierran por primera vez', async () => {
      await offline(() => close([{ id: 'broker', value: 2000 }]))
      await trip.asOtherDevice([
        {
          commandId: 'otro-cierre',
          action: 'create',
          entityType: 'wealthSnapshot',
          data: {
            id: 'otro',
            snapshotDate: '2026-06-01',
            year: YEAR,
            month: 6,
            balances: [inEuros('banco', 1000)],
          },
        },
      ])

      expect(await balances()).toEqual({ banco: 1000, broker: 2000 })
      expect(toast.textContent).toContain(COMBINED)
    })

    it('no pisa el saldo que escribió el otro con el que aquí se rellenó solo', async () => {
      await offline(() =>
        close([
          { id: 'banco', value: 100, filled: true },
          { id: 'broker', value: 2000 },
        ]),
      )
      await trip.asOtherDevice([
        {
          commandId: 'otro-cierre',
          action: 'create',
          entityType: 'wealthSnapshot',
          data: {
            id: 'otro',
            snapshotDate: '2026-06-01',
            year: YEAR,
            month: 6,
            balances: [inEuros('banco', 1000)],
          },
        },
      ])

      expect(await balances()).toEqual({ banco: 1000, broker: 2000 })
    })

    describe('ya guardado', () => {
      beforeEach(async () => {
        await runWithDb(
          trip.testDb.db,
          wealth.create(trip.userId, {
            id: 'junio',
            snapshotDate: '2026-06-01',
            year: YEAR,
            month: 6,
          }),
        )
        for (const accountId of ['banco', 'hucha', 'broker']) {
          await runWithDb(
            trip.testDb.db,
            wealth.createBalance(trip.userId, {
              snapshotId: 'junio',
              accountId,
              balance: 500,
              currency: 'EUR',
              parts:
                accountId === 'broker' ? { holdings: { etf: 300, plan: null }, other: null } : null,
            }),
          )
        }
        await trip.reload()
      })

      it('conserva el saldo que cambió el otro al quitar aquí uno y cambiar otro', async () => {
        await offline(() =>
          close([
            { id: 'banco', value: 500 },
            { id: 'hucha', value: null },
            { id: 'broker', value: 2000 },
          ]),
        )
        await otherDevice('wealthSnapshot', 'junio', { balanceChanges: [inEuros('banco', 1000)] })

        expect(await balances()).toEqual({ banco: 1000, broker: 2000 })
        expect(toast.textContent).toContain(COMBINED)
      })

      it('se queda con el último saldo si los dos cambian la misma cuenta', async () => {
        await offline(() => close([{ id: 'banco', value: 800 }]))
        await otherDevice('wealthSnapshot', 'junio', { balanceChanges: [inEuros('banco', 1000)] })

        expect(await balances()).toEqual({ banco: 800, hucha: 500, broker: 500 })
        expect(toast.textContent).not.toContain(COMBINED)
      })

      it.each([
        [
          'corregir el saldo a mano conserva',
          700,
          { broker: { holdings: { etf: 300, plan: null }, other: null } },
        ],
        ['quitar el saldo quita', null, undefined],
      ])('%s lo que tenía la cuenta', async (_, value, expected) => {
        await offline(() => close([{ id: 'broker', value }]))

        expect(await parts()).toEqual(expected)
      })

      it('volver a escribir un saldo quitado no recupera lo que tenía la cuenta', async () => {
        await offline(() => {
          close([{ id: 'broker', value: null }])
          close([{ id: 'broker', value: 500 }])
        }, 2)

        expect(await parts()).toBeUndefined()
      })

      // The lists and changes of a version that knows nothing of `parts`.
      it.each([
        [
          'la lista entera',
          'balances',
          500,
          { broker: { holdings: { etf: 300, plan: null }, other: null } },
        ],
        ['la lista entera', 'balances', 600, undefined],
        ['un cambio', 'balanceChanges', 600, undefined],
      ])(
        'una versión anterior que manda %s (%s) con %d € solo borra lo que tenía si cambia el saldo',
        async (_, field, balance, expected) => {
          await otherDevice('wealthSnapshot', 'junio', { [field]: [inEuros('broker', balance)] })

          expect(await parts()).toEqual(expected)
        },
      )
    })
  })
})

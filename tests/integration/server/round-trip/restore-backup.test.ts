// @vitest-environment happy-dom
/** Restoring a backup on one device while another has its own copy and changes it has not sent. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithDb } from '../../../../src/db/database'
import * as accounts from '../../../../src/db/repositories/accounts'
import * as pendingMovements from '../../../../src/db/repositories/pending-movements'
import * as recurringRules from '../../../../src/db/repositories/recurring-rules'
import * as subscriptions from '../../../../src/db/repositories/subscriptions'
import * as transactions from '../../../../src/db/repositories/transactions'
import * as userSettings from '../../../../src/db/repositories/user-settings'
import * as wealth from '../../../../src/db/repositories/wealth'
import type { State } from '../../../../src/domain/model'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useMarketStore } from '../../../../src/stores/market'
import { useMovementsStore } from '../../../../src/stores/movements'
import { useRecurringStore } from '../../../../src/stores/recurring'
import { useSettingsStore } from '../../../../src/stores/settings'
import type { TestDatabase } from '../setup'
import {
  addLinkInstrument,
  seedLinkMovement,
  startRoundTrip,
  waitForIntent,
  type RoundTrip,
} from './harness'
import { confirmInTwoSteps } from '../../../helpers/two-step-confirmation'

let currentDb: TestDatabase['db']
vi.mock('../../../../src/db/client', () => ({ getDb: () => currentDb }))

const OVER_NEWER = 'se ha aplicado sobre una versión más reciente'
const COMBINED = 'se ha combinado con una versión más reciente'
const currency = 'EUR'

async function seed(db: TestDatabase['db'], userId: string): Promise<void> {
  await runWithDb(
    db,
    accounts.create(userId, {
      id: 'banco',
      name: 'Banco',
      kind: 'cash',
      currency,
      openingBalance: 100,
    }),
  )
  await runWithDb(
    db,
    accounts.createCategory(userId, { id: 'casa', name: 'Casa', kind: 'expense' }),
  )
  for (const [id, description] of [
    ['super', 'Súper'],
    ['cine', 'Cine'],
  ]) {
    await runWithDb(
      db,
      transactions.create(userId, {
        id,
        accountId: 'banco',
        categoryId: 'casa',
        type: 'expense',
        date: '2026-06-01',
        description,
        amount: 50,
        currency,
      }),
    )
  }
  await runWithDb(
    db,
    recurringRules.create(userId, {
      id: 'alquiler',
      name: 'Alquiler',
      type: 'expense',
      accountId: 'banco',
      categoryId: 'casa',
      amount: 700,
      currency,
      frequency: 'monthly',
      startDate: '2026-07-01',
    }),
  )
  await runWithDb(
    db,
    pendingMovements.create(userId, {
      id: 'alquiler-julio',
      recurringRuleId: 'alquiler',
      accountId: 'banco',
      categoryId: 'casa',
      type: 'expense',
      description: 'Alquiler',
      amount: 700,
      currency,
      dueDate: '2026-07-01',
    }),
  )
  await runWithDb(
    db,
    wealth.create(userId, { id: 'junio', snapshotDate: '2026-06-30', year: 2026, month: 6 }),
  )
  await runWithDb(
    db,
    wealth.createBalance(userId, {
      snapshotId: 'junio',
      accountId: 'banco',
      balance: 900,
      currency,
    }),
  )
  await runWithDb(db, userSettings.create(userId, { currency }))
}

describe('round trip: restaurar una copia con otro dispositivo en uso', () => {
  let trip: RoundTrip
  let toast: HTMLElement

  async function callServer(path: string, init?: RequestInit): Promise<Response> {
    const url = new URL(path, 'https://finance.test')
    const context = {
      url,
      request: new Request(url, init),
      locals: { principal: { userId: trip.userId, email: 'x@example.com' } },
    } as never
    if (url.pathname === '/api/bootstrap')
      return (await import('../../../../src/pages/api/bootstrap')).GET(context)
    if (url.pathname === '/api/data/export')
      return (await import('../../../../src/pages/api/data/export')).GET(context)
    return (await import('../../../../src/pages/api/data/import')).POST(context)
  }

  const exportCopy = async () => (await callServer('/api/data/export')).text()

  async function restore(copy: string): Promise<void> {
    const response = await callServer('/api/data/import?mode=replace', {
      method: 'POST',
      body: copy,
    })
    expect(response.status).toBe(200)
  }

  const storedMovements = () => runWithDb(currentDb, transactions.listByUser(trip.userId))

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2026-07-15T10:00:00'), toFake: ['Date'] })
    toast = document.createElement('div')
    toast.id = 'toast'
    document.body.append(toast)
    trip = await startRoundTrip(async (db, userId) => {
      currentDb = db
      await seed(db, userId)
    })
    // The real route, so the device keeps its ETag and may be answered with a 304.
    const network = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const answer = await network(url, init)
      return url === '/api/bootstrap' ? callServer('/api/bootstrap', init) : answer
    })
    await trip.reboot()
  })

  afterEach(async () => {
    await trip.syncStore.dispose()
    toast.remove()
    trip.cleanup()
    vi.useRealTimers()
  })

  /** Makes changes without a connection, so they are based on what this device had. */
  async function offline(change: () => void, queued: number): Promise<void> {
    trip.setOffline(true)
    change()
    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(queued))
  }

  async function reconnect(): Promise<State> {
    trip.setOffline(false)
    return trip.reload()
  }

  const addExpense = (description: string, amount: number) =>
    useMovementsStore().addTransaction({
      date: '2026-07-10',
      month: 7,
      type: 'expense',
      accountId: 'banco',
      categoryId: 'casa',
      description,
      amount,
    })

  function editAmount(id: string, amount: string): void {
    const movement = useFinancialStateStore().transactions.find((item) => item.id === id)!
    void useMovementsStore().saveEdit(id, { ...movement, amount })
  }

  const listed = (state: State) =>
    state.transactions.map(({ description, amount }) => `${description} ${amount}`).sort()

  it('guarda lo que el otro dispositivo tenía sin enviar y avisa de que la fila es más reciente', async () => {
    const copy = await exportCopy()
    await offline(() => {
      void addExpense('Farmacia', 12)
      void addExpense('Gasolina', 60)
      editAmount('super', '55')
    }, 3)
    await restore(copy)

    const state = await reconnect()

    expect(listed(state)).toEqual(['Cine 50', 'Farmacia 12', 'Gasolina 60', 'Súper 55'])
    expect(toast.textContent).toContain(COMBINED)
  })

  it('una suscripción de una copia sin sus fechas conserva el día de cobro y no se cobra al restaurar', async () => {
    await runWithDb(
      currentDb,
      subscriptions.create(trip.userId, {
        name: 'Gimnasio',
        accountId: 'banco',
        categoryId: 'casa',
        amount: 30,
        currency,
        frequency: 'monthly',
      }),
    )
    trip.testDb.sqlite.exec("UPDATE subscriptions SET created_at = '2026-02-10T10:00:00.000Z'")

    await restore(await exportCopy())

    const state = await trip.reload()
    expect(state.subscriptions).toMatchObject([
      { startDate: '2026-02-10', nextChargeDate: '2026-08-10' },
    ])
    expect(listed(state)).toEqual(['Cine 50', 'Súper 50'])
  })

  it('un movimiento borrado sin conexión queda borrado, y avisa', async () => {
    const copy = await exportCopy()
    await offline(() => void useMovementsStore().deleteTransaction('super', { notify: false }), 1)
    await restore(copy)

    expect(listed(await reconnect())).toEqual(['Cine 50'])
    expect(toast.textContent).toContain(OVER_NEWER)
  })

  it('un pendiente confirmado sin conexión queda pagado una sola vez con su movimiento', async () => {
    const copy = await exportCopy()
    trip.setOffline(true)
    await useRecurringStore().confirmPending('alquiler-julio')
    await restore(copy)

    const state = await reconnect()

    const [rent, ...repeated] = state.transactions.filter(
      ({ description }) => description === 'Alquiler',
    )
    expect(repeated).toEqual([])
    expect(state.pendingMovements).toMatchObject([
      { id: 'alquiler-julio', status: 'confirmed', transactionId: rent.id },
    ])
  })

  describe('un pendiente creado aquí y confirmado a medias mientras se restaura una copia anterior', () => {
    /** The restoration lands between the movement and the link of its occurrence. */
    async function confirmWhileRestoring(copy: string, description: string): Promise<void> {
      const pending = useRecurringStore().openPendingMovements.find(
        (item) => item.description === description && item.occurrenceDate === '2026-08-01',
      )!
      const link = trip.holdSync((commands) =>
        (commands as Array<{ entityType: string; action: string }>).some(
          ({ entityType, action }) => entityType === 'pendingMovement' && action === 'update',
        ),
      )
      await confirmInTwoSteps(trip.userId, pending.id)
      void trip.syncStore.syncNow()
      await link.entered
      expect(await storedMovements()).toHaveLength(3)
      await restore(copy)
      link.release()
      await vi.waitFor(async () => {
        await trip.syncStore.syncNow()
        expect(await trip.pending()).toEqual([])
      })
    }

    const august = (state: State) =>
      state.pendingMovements.filter(({ occurrenceDate }) => occurrenceDate === '2026-08-01')

    it('vuelve a quedar por confirmar, sin un gasto que el servidor no tiene', async () => {
      const copy = await exportCopy()
      vi.setSystemTime(new Date('2026-08-02T10:00:00'))
      await useRecurringStore().refreshPending()
      await confirmWhileRestoring(copy, 'Alquiler')
      await useRecurringStore().refreshPending()

      const state = await trip.reload()

      expect(listed(state)).toEqual(['Cine 50', 'Súper 50'])
      expect(august(state)).toMatchObject([{ status: 'pending', transactionId: null }])
      expect(trip.syncStore.failedIntentCount).toBe(0)
    })

    it('si la copia tampoco tiene su regla, no queda nada de él', async () => {
      const copy = await exportCopy()
      vi.setSystemTime(new Date('2026-08-02T10:00:00'))
      await useRecurringStore().addRule({
        type: 'expense',
        accountId: 'banco',
        categoryId: 'casa',
        description: 'Gimnasio',
        amount: 30,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-08-01',
      })
      await confirmWhileRestoring(copy, 'Gimnasio')

      const state = await trip.reload()

      expect(listed(state)).toEqual(['Cine 50', 'Súper 50'])
      expect(state.recurringRules.map(({ id }) => id)).toEqual(['alquiler'])
      const waiting = (await trip.intents()).map(({ intent }) => intent.kind)
      expect(waiting).not.toContain('pendingConfirmation')
    })

    it('si el servidor lo rechaza por otra causa, no se reenvía en cada sincronización', async () => {
      const copy = await exportCopy()
      vi.setSystemTime(new Date('2026-08-02T10:00:00'))
      await useRecurringStore().refreshPending()
      await confirmWhileRestoring(copy, 'Alquiler')
      const network = vi.mocked(fetch).getMockImplementation()!
      let links = 0
      vi.mocked(fetch).mockImplementation(async (url, init) => {
        const { commands = [] } = JSON.parse(String(init?.body ?? '{}'))
        const [{ commandId, entityType, action } = {} as Record<string, string>] = commands
        if (entityType !== 'pendingMovement' || action !== 'update') return network(url, init)
        links += 1
        const results = [{ commandId, status: 'rejected', message: 'Rechazada.' }]
        return new Response(JSON.stringify({ results, revision: 0, halted: false }))
      })
      await useRecurringStore().refreshPending()
      await trip.reload()
      await trip.reload()

      expect(links).toBe(1)
    })
  })

  it('el dispositivo queda como el servidor: sin lo posterior a la copia y sin repetidos', async () => {
    const copy = await exportCopy()
    await addExpense('Posterior', 5)
    await useMovementsStore().deleteTransaction('cine', { notify: false })
    await trip.reload()
    await restore(copy)

    await trip.syncStore.syncNow()

    const shown = useFinancialStateStore().transactions
    expect(shown.map(({ description }) => description).sort()).toEqual(['Cine', 'Súper'])
    const stored = await storedMovements()
    const identity = (row: { id: string; version?: number }) => `${row.id} v${row.version}`
    expect(shown.map(identity).sort()).toEqual(stored.map(identity).sort())
    // Deleted before restoring: its id is not used again (ADR 0001).
    expect(stored.map(({ id }) => id)).not.toContain('cine')
    expect(stored.map(({ id }) => id)).toContain('super')
  })

  it('un cambio que ya se aplicó y se reenvía tras restaurar no vuelve a aplicarse', async () => {
    const copy = await exportCopy()
    trip.loseNextResponse()
    void addExpense('Farmacia', 12)
    await vi.waitFor(async () => expect(await storedMovements()).toHaveLength(3))
    await restore(copy)

    expect(listed(await reconnect())).toEqual(['Cine 50', 'Súper 50'])
    expect(await storedMovements()).toHaveLength(2)
  })

  describe('un cobro de suscripción que este dispositivo ya hizo', () => {
    let copy: string

    /** The other device changes the amount while this one, offline, reaches the charge date. */
    beforeEach(async () => {
      await trip.asOtherDevice([
        {
          commandId: 'alta-netflix',
          action: 'create',
          entityType: 'subscription',
          data: {
            id: 'netflix',
            name: 'Netflix',
            accountId: 'banco',
            categoryId: 'casa',
            amount: 15,
            currency,
            frequency: 'monthly',
            startDate: '2026-07-20',
            nextChargeDate: '2026-07-20',
          },
        },
      ])
      await trip.reload()
      copy = await exportCopy()
      vi.setSystemTime(new Date('2026-07-21T10:00:00'))
      await offline(() => void useMovementsStore().refreshSubscriptions(), 2)
      await trip.asOtherDevice([
        {
          commandId: 'sube-netflix',
          action: 'update',
          entityType: 'subscription',
          entityId: 'netflix',
          baseVersion: 1,
          patch: { amount: 18 },
        },
      ])
    })

    async function expectCharged(): Promise<void> {
      await vi.waitFor(async () => {
        await trip.syncStore.syncNow()
        expect(await trip.pending()).toEqual([])
      })
      const charges = (await storedMovements()).filter((row) => row.date === '2026-07-20')
      expect(charges).toMatchObject([{ description: 'Netflix', amount: 15 }])
      expect(useFinancialStateStore().subscriptions).toMatchObject([
        { id: 'netflix', nextChargeDate: '2026-08-20' },
      ])
    }

    it.each([{ full: false }, { full: true }])(
      'vuelve a hacerse si la restauración lo quita con la app abierta (%o)',
      async (next) => {
        trip.setOffline(false)
        await trip.syncStore.syncNow()
        await restore(copy)
        await trip.syncStore.syncNow(next)

        await expectCharged()
      },
    )

    it('vuelve a hacerse si se restaura antes de saber que el servidor lo tenía', async () => {
      trip.setOffline(false)
      trip.loseNextResponse()
      void trip.syncStore.syncNow()
      await vi.waitFor(async () => expect(await storedMovements()).toHaveLength(3))
      await restore(copy)
      await trip.reload()

      await expectCharged()
    })

    it('vuelve a hacerse aunque el primer envío tras la restauración no llegue', async () => {
      trip.setOffline(false)
      trip.loseNextResponse()
      void trip.syncStore.syncNow()
      await vi.waitFor(async () => expect(await storedMovements()).toHaveLength(3))
      await restore(copy)
      trip.loseNextResponse()
      await trip.reboot()

      await expectCharged()
    })
  })

  it('un ajuste ya aplicado que se reenvía no hace avisar al siguiente', async () => {
    const copy = await exportCopy()
    trip.loseNextResponse()
    void useSettingsStore().applySettingsPatch({ currency: 'USD' })
    await vi.waitFor(() => expect(trip.commandBatches()).toHaveLength(1))
    await trip.syncStore.dispose()
    await restore(copy)
    await trip.reboot()
    toast.textContent = ''

    await useSettingsStore().applySettingsPatch({ currency: 'GBP' })

    expect((await trip.reload()).currency).toBe('GBP')
    expect(toast.textContent).not.toContain(OVER_NEWER)
  })

  it('un vínculo espera a su instrumento sin sincronizar sin parar', async () => {
    await seedLinkMovement(currentDb, trip.userId)
    await trip.reboot()
    const copy = await exportCopy()
    trip.setOffline(true)
    const instrumentId = await addLinkInstrument()
    await useMarketStore().linkExistingMovements(instrumentId)
    trip.loseNextResponse()
    trip.setOffline(false)
    void trip.syncStore.syncNow()
    await vi.waitFor(() => expect(trip.commandBatches()).toHaveLength(1))
    await trip.syncStore.dispose()
    await restore(copy)
    vi.mocked(fetch).mockClear()

    await trip.reboot()

    await waitForIntent(trip, ({ intent }) => intent.state === 'confirmed')
    expect(vi.mocked(fetch).mock.calls.length).toBeLessThan(20)
  })

  describe('un cambio que depende de algo que la restauración se ha llevado se cierra', () => {
    type Sent = { entityType?: string; action: string }

    /** Restores once the server is about to receive the command, and lets it arrive afterwards. */
    async function restoreBefore(copy: string, sent: Sent, change: () => Promise<unknown>) {
      const request = trip.holdSync((commands) =>
        (commands as Sent[]).some(
          ({ entityType, action }) => entityType === sent.entityType && action === sent.action,
        ),
      )
      await change()
      void trip.syncStore.syncNow()
      await request.entered
      await restore(copy)
      request.release()
    }

    /** Nothing is left waiting, and `notice` is all that is said, also after reopening the app. */
    async function expectClosed(notice: string): Promise<void> {
      await vi.waitFor(async () => {
        await trip.syncStore.syncNow()
        expect(trip.syncStore.pendingCount).toBe(0)
      })
      expect(trip.syncStore.unsavedNotice).toBe(notice)
      await trip.reload()
      expect(trip.syncStore.failedIntentCount).toBe(0)
      expect(trip.syncStore.unsavedNotice).toBe('')
    }

    const addGym = (categoryId = 'casa') =>
      useRecurringStore().addRule({
        type: 'expense',
        accountId: 'banco',
        categoryId,
        description: 'Gimnasio',
        amount: 30,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-07-01',
      })

    it('una regla nueva se avisa, y también el gasto de su pendiente confirmado', async () => {
      const copy = await exportCopy()
      trip.setOffline(true)
      await addGym()
      const pending = useRecurringStore().openPendingMovements.find(
        ({ description }) => description === 'Gimnasio',
      )!
      await useRecurringStore().confirmPending(pending.id)
      trip.setOffline(false)
      trip.loseNextResponse()
      await trip.syncStore.syncNow()
      await restore(copy)

      await expectClosed('No se han guardado 2 cambios: Gimnasio y Gimnasio.')
      expect(listed(useFinancialStateStore().state)).toEqual(['Cine 50', 'Súper 50'])
    })

    it('una regla nueva con una categoría que ya no está se avisa una vez, con sus vencimientos', async () => {
      const copy = await exportCopy()
      const category = await useSettingsStore().addCategory('expense', 'Piso')
      await trip.reload()

      await restoreBefore(copy, { entityType: 'recurringRule', action: 'create' }, () =>
        addGym(category!.id),
      )

      await expectClosed(
        'No se ha guardado una regla: Gimnasio (la categoría indicada no existe o no pertenece al usuario).',
      )
    })

    it('una regla rechazada por otra causa sigue esperando a que la persona la reintente', async () => {
      trip.setOffline(true)
      await addGym()
      const [{ command }] = (await trip.pending()) as Array<{ command: { commandId: string } }>
      trip.rejectSyncCommand(command.commandId, 'Rechazada.')
      trip.setOffline(false)
      await trip.syncStore.syncNow()
      await trip.syncStore.syncNow()
      await trip.reboot()

      expect(trip.syncStore.failedIntentCount).toBe(1)
    })

    it('borrar una regla que ya no está no deja nada pendiente ni que avisar', async () => {
      const copy = await exportCopy()
      await addGym()
      const state = await trip.reload()
      const { id } = state.recurringRules.find(({ description }) => description === 'Gimnasio')!

      await restoreBefore(copy, { entityType: 'recurringRule', action: 'remove' }, () =>
        useRecurringStore().removeRule(id),
      )

      await expectClosed('')
    })

    it('un pendiente confirmado con una categoría que ya no está vuelve a quedar abierto', async () => {
      const copy = await exportCopy()
      const category = await useSettingsStore().addCategory('expense', 'Piso')
      await trip.reload()

      await restoreBefore(copy, { action: 'confirmOccurrence' }, () =>
        useRecurringStore().confirmPending('alquiler-julio', { categoryId: category!.id }),
      )

      await expectClosed(
        'No se ha guardado un movimiento: Alquiler (la categoría indicada no existe o no pertenece al usuario).',
      )
      expect(useRecurringStore().openPendingMovements.map(({ id }) => id)).toEqual([
        'alquiler-julio',
      ])
    })

    it('borrar una regla a medio enviar no se avisa', async () => {
      const request = trip.holdSync((commands) =>
        (commands as Sent[]).some(({ entityType }) => entityType === 'recurringRule'),
      )
      await addGym()
      void trip.syncStore.syncNow()
      await request.entered
      const { id } = useRecurringStore().rules.find(
        ({ description }) => description === 'Gimnasio',
      )!
      await useRecurringStore().removeRule(id)
      request.release()

      await expectClosed('')
    })

    describe('un vínculo', () => {
      beforeEach(async () => {
        await seedLinkMovement(currentDb, trip.userId)
        await trip.reboot()
      })

      const linkMovements = () => {
        const { instruments } = useFinancialStateStore().state
        const { id } = instruments.find(({ symbol, market }) => symbol === 'LINK' && !market)!
        return useMarketStore().linkExistingMovements(id)
      }

      it('a una cotización que ya no está se avisa, sin sincronizar sin parar', async () => {
        const copy = await exportCopy()
        await addLinkInstrument()
        await trip.reload()

        await restoreBefore(copy, { entityType: 'transaction', action: 'update' }, linkMovements)

        await expectClosed('No se ha guardado un cambio: LINK (la cotización ya no existe).')
      })

      it('rechazado por otra causa sigue esperando a que la persona lo reintente', async () => {
        await addLinkInstrument()
        await trip.reload()
        trip.setOffline(true)
        await linkMovements()
        const command = await vi.waitFor(async () => {
          const queued = (await trip.pending()) as Array<{ command: { commandId: string } }>
          expect(queued).toHaveLength(1)
          return queued[0].command
        })
        trip.rejectSyncCommand(command.commandId, 'Rechazada.')
        trip.setOffline(false)
        await trip.syncStore.syncNow()
        await trip.syncStore.syncNow()

        expect(trip.syncStore.failedIntentCount).toBe(1)
      })

      it('de un movimiento que ya no está se avisa, y los demás se vinculan', async () => {
        await addLinkInstrument()
        const [bought] = (await trip.reload()).transactions.filter(
          ({ type }) => type === 'investment',
        )
        const copy = await exportCopy()
        await useMovementsStore().restoreTransaction({
          ...bought,
          id: 'compra-nueva',
          description: 'Compra nueva',
        })
        await trip.reload()

        await restoreBefore(copy, { entityType: 'transaction', action: 'update' }, linkMovements)

        await expectClosed('No se ha guardado un cambio: Compra nueva (entidad no encontrada).')
        const { instruments, transactions: movements } = useFinancialStateStore().state
        const linked = instruments.find(({ symbol, market }) => symbol === 'LINK' && !market)!
        expect(movements.find(({ id }) => id === bought.id)?.instrumentId).toBe(linked.id)
      })
    })
  })
})

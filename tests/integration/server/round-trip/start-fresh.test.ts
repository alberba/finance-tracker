// @vitest-environment happy-dom
/** «Empezar de cero» from the store to SQLite: the copy, the wipe and what other devices keep. */

import { eq } from 'drizzle-orm'
import { getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as integrationCredentialsRepository from '../../../../src/db/repositories/integration-credentials'
import * as integrationsRepository from '../../../../src/db/repositories/integrations'
import * as syncRepository from '../../../../src/db/repositories/sync'
import * as transactionsRepository from '../../../../src/db/repositories/transactions'
import * as userSettingsRepository from '../../../../src/db/repositories/user-settings'
import { runWithDb } from '../../../../src/db/database'
import {
  accounts as accountsTable,
  transactions as transactionsTable,
} from '../../../../src/db/schema'
import type { State } from '../../../../src/scripts/types'
import { discardWorkBefore, openStorage } from '../../../helpers/client-storage'
import { createTestPinia } from '../../../helpers/pinia'
import type { TestDatabase } from '../setup'
import { seedUser } from '../repositories/fixtures'
import { startRoundTrip, type RoundTrip } from './harness'

let currentDb: TestDatabase['db']
vi.mock('../../../../src/db/client', () => ({ getDb: () => currentDb }))

const ENCRYPTION_ENV = {
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
}

async function seedMovements(db: TestDatabase['db'], userId: string): Promise<void> {
  const account = await runWithDb(
    db,
    accountsRepository.create(userId, {
      name: 'Nómina',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 100,
    }),
  )
  await runWithDb(
    db,
    transactionsRepository.create(userId, {
      accountId: account.id,
      type: 'expense',
      date: '2026-03-10',
      description: 'Alquiler',
      amount: -900,
      currency: 'EUR',
    }),
  )
  await runWithDb(
    db,
    integrationsRepository.createConnection(userId, {
      provider: 'bitvavo',
      accountId: account.id,
      settings: { startDate: '2025-01-01', timeZone: 'Europe/Madrid' },
    }),
  )
  await runWithDb(
    db,
    integrationCredentialsRepository.create(
      userId,
      { provider: 'bitvavo', secret: 'clave-api' },
      ENCRYPTION_ENV,
    ),
  )
}

describe('round trip: empezar de cero', () => {
  let trip: RoundTrip
  let downloads: Blob[]
  let reload: ReturnType<typeof vi.fn<() => void>>
  /** Answers one request instead of the server. */
  let intercept: (path: string) => Response | Promise<Response | undefined> | undefined

  const accounts = (userId = trip.userId) =>
    runWithDb(currentDb, accountsRepository.listByUser(userId))
  const movements = (userId = trip.userId) =>
    runWithDb(currentDb, transactionsRepository.listByUser(userId))

  async function callServer(path: string, init?: RequestInit): Promise<Response> {
    const url = new URL(path, 'https://finance.test')
    const context = {
      url,
      request: new Request(url, init),
      locals: { principal: { userId: trip.userId, email: 'x@example.com' } },
    } as never
    if (url.pathname === '/api/data/export')
      return (await import('../../../../src/pages/api/data/export')).GET(context)
    if (url.pathname === '/api/data/import')
      return (await import('../../../../src/pages/api/data/import')).POST(context)
    if (url.pathname === '/api/state/reset')
      return (await import('../../../../src/pages/api/state/reset')).POST(context)
    throw new Error(`unexpected fetch ${path}`)
  }

  async function downloadBackup(): Promise<number | null> {
    const { useDataStore } = await import('../../../../src/stores/data')
    return useDataStore().downloadFreshBackup()
  }

  /** The second step, once the user says they have the file. */
  async function deleteAll(revision: number | null) {
    expect(revision).not.toBeNull()
    const { useDataStore } = await import('../../../../src/stores/data')
    return useDataStore().startFresh(revision!)
  }

  const toast = () => document.getElementById('toast')!.textContent

  beforeEach(async () => {
    trip = await startRoundTrip(async (db, userId) => {
      currentDb = db
      await seedMovements(db, userId)
    })
    const harnessFetch = fetch
    intercept = () => undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const intercepted = await intercept(input)
        if (intercepted) return intercepted
        return /^\/api\/(data|state)\//.test(input)
          ? callServer(input, init)
          : harnessFetch(input, init)
      }),
    )
    // The sync client keeps the `fetch` it started with.
    await trip.reboot()
    document.body.innerHTML = '<div id="toast"></div>'
    downloads = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      downloads.push(blob as Blob)
      return 'blob:copia'
    })
    reload = vi.fn<() => void>()
    vi.spyOn(window.location, 'reload').mockImplementation(reload)
  })

  afterEach(async () => {
    await trip.syncStore.dispose()
    trip.cleanup()
    sessionStorage.clear()
  })

  it('descarga la copia, lo borra todo solo a ese usuario y la copia lo devuelve', async () => {
    const other = await seedUser(currentDb, 'otra-persona@example.com')
    await seedMovements(currentDb, other.id)

    const revision = await downloadBackup()
    // On a phone a toast would cover the button of the second step.
    expect(toast()).toBeFalsy()
    expect(await movements()).toHaveLength(1)
    expect(await deleteAll(revision)).toBe('deleted')

    expect(reload).toHaveBeenCalledTimes(1)
    expect(await accounts()).toEqual([])
    expect(await movements()).toEqual([])
    expect(
      await runWithDb(currentDb, integrationsRepository.listConnectionsByUser(trip.userId)),
    ).toEqual([])
    const credentialOf = (userId: string) =>
      runWithDb(
        currentDb,
        integrationCredentialsRepository.getByProvider(userId, 'bitvavo', ENCRYPTION_ENV),
      )
    expect(await credentialOf(trip.userId)).toBeUndefined()

    expect(await accounts(other.id)).toMatchObject([{ name: 'Nómina' }])
    expect(await movements(other.id)).toMatchObject([{ description: 'Alquiler' }])
    expect(await credentialOf(other.id)).toMatchObject({ secret: 'clave-api' })

    const restored = await callServer('/api/data/import?mode=replace', {
      method: 'POST',
      body: await downloads[0].text(),
    })
    expect(restored.status).toBe(200)
    expect(await accounts()).toMatchObject([{ name: 'Nómina', openingBalance: 100 }])
    expect(await movements()).toMatchObject([{ description: 'Alquiler', amount: -900 }])
  })

  it('deja la cuenta como la de un usuario nuevo y la página recargada sabe que se ha vaciado', async () => {
    await runWithDb(
      currentDb,
      userSettingsRepository.create(trip.userId, { currency: 'USD', onboardingCompleted: true }),
    )

    await deleteAll(await downloadBackup())
    const state = await trip.reboot()

    expect(state.categories.map(({ name }) => name)).toContain('Alimentación')
    expect(state).toMatchObject({
      accounts: [],
      transactions: [],
      currency: 'EUR',
      onboardingPresented: false,
      onboardingCompleted: false,
    } satisfies Partial<State>)
    const { useDataStore } = await import('../../../../src/stores/data')
    expect(useDataStore().startedFresh).toBe(true)
  })

  it.each([
    ['falla', () => new Response('{}', { status: 500 })],
    ['llega cortada', () => new Response('{"format":"finance-tr', { status: 200 })],
  ])('si la copia %s, no deja pasar a borrar', async (_, answer) => {
    intercept = (path) => (path === '/api/data/export' ? answer() : undefined)

    expect(await downloadBackup()).toBeNull()

    expect(downloads).toEqual([])
    expect(toast()).toBe('No se pudo descargar la copia.')
  })

  it('si la copia no se podría volver a importar, no borra nada y dice qué fila lo impide', async () => {
    const [cash] = await accounts()
    const savings = await runWithDb(
      currentDb,
      accountsRepository.create(trip.userId, {
        name: 'Ahorro',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    await runWithDb(
      currentDb,
      transactionsRepository.create(trip.userId, {
        accountId: cash.id,
        destinationAccountId: savings.id,
        type: 'saving',
        date: '2026-03-02',
        description: 'Traspaso',
        amount: -50,
        currency: 'EUR',
      }),
    )
    await currentDb
      .update(accountsTable)
      .set({ kind: 'investment' })
      .where(eq(accountsTable.id, savings.id))
    const revision = await downloadBackup()

    expect(await deleteAll(revision)).toBe('failed')

    expect(toast()).toBe(
      'No se pudo empezar de cero. La copia tiene una fila no válida en movimientos (Traspaso, 2026-03-02): La cuenta destino de un ahorro debe ser de efectivo.',
    )
    expect(await movements()).toHaveLength(2)
    expect(reload).not.toHaveBeenCalled()
  })

  it('si al importar la copia se perdería un movimiento, no borra nada', async () => {
    const broker = await runWithDb(
      currentDb,
      accountsRepository.create(trip.userId, {
        name: 'Bróker',
        kind: 'investment',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    // Old data: a purchase without its operation, which the import leaves out.
    await currentDb
      .update(transactionsTable)
      .set({ type: 'investment', destinationAccountId: broker.id })
      .where(eq(transactionsTable.userId, trip.userId))
    const revision = await downloadBackup()

    expect(await deleteAll(revision)).toBe('failed')

    expect(toast()).toBe(
      'No se pudo empezar de cero. La copia no podría devolverte todo. Faltaría: movimientos (1).',
    )
    expect(await movements()).toHaveLength(1)
    expect(reload).not.toHaveBeenCalled()
  })

  it('con cambios sin enviar no descarga la copia, que no los llevaría', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    trip.setOffline(true)
    useSettingsStore().addEntity('cash', 'Sin enviar', '5')
    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(1))

    expect(await downloadBackup()).toBeNull()

    expect(downloads).toEqual([])
    expect(toast()).toBe('Conéctate y espera a que se envíen tus cambios.')
  })

  describe('si se pierde la respuesta del borrado', () => {
    const loseAnswer = async (revision: number | null) => {
      intercept = async (path) => {
        if (path !== '/api/state/reset') return undefined
        await callServer(path, { method: 'POST', body: JSON.stringify({ revision }) })
        throw new TypeError('Failed to fetch')
      }
      expect(await deleteAll(revision)).toBe('failed')
      expect(await movements()).toEqual([])
      intercept = () => undefined
    }

    it('reintentar lo da por hecho, sin pedir otra copia', async () => {
      const revision = await downloadBackup()
      await loseAnswer(revision)

      expect(await deleteAll(revision)).toBe('deleted')

      expect(reload).toHaveBeenCalledTimes(1)
      expect(downloads).toHaveLength(1)
    })

    it('reintentar no borra lo que se haya apuntado después', async () => {
      const revision = await downloadBackup()
      await loseAnswer(revision)
      await trip.asOtherDevice([
        {
          commandId: 'desde-el-movil',
          action: 'create',
          entityType: 'account',
          data: { id: 'movil', name: 'Móvil', kind: 'cash', currency: 'EUR', openingBalance: 1 },
        },
      ])

      expect(await deleteAll(revision)).toBe('stale')

      expect(await accounts()).toMatchObject([{ name: 'Móvil' }])
    })

    it('una restauración hecha justo después de la copia no pasa por un borrado', async () => {
      const revision = await downloadBackup()
      await callServer('/api/data/import?mode=replace', {
        method: 'POST',
        body: await downloads[0].text(),
      })

      expect(await deleteAll(revision)).toBe('stale')

      expect(await movements()).toHaveLength(1)
    })
  })

  describe('si algo cambia entre la copia y el borrado, no borra nada', () => {
    it('y pide otra copia si el cambio llega de otro dispositivo', async () => {
      const revision = await downloadBackup()
      await trip.asOtherDevice([
        {
          commandId: 'desde-el-movil',
          action: 'create',
          entityType: 'account',
          data: { id: 'movil', name: 'Móvil', kind: 'cash', currency: 'EUR', openingBalance: 1 },
        },
      ])

      expect(await deleteAll(revision)).toBe('stale')

      expect((await accounts()).map(({ name }) => name)).toEqual(['Nómina', 'Móvil'])
      expect(reload).not.toHaveBeenCalled()
    })

    it('y pide otra copia si el cambio se hace aquí', async () => {
      const revision = await downloadBackup()
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      useSettingsStore().addEntity('cash', 'De última hora', '5')
      await vi.waitFor(async () => expect(await accounts()).toHaveLength(2))

      expect(await deleteAll(revision)).toBe('stale')

      expect(await accounts()).toHaveLength(2)
    })

    it('ni descarta el cambio si no se ha podido enviar', async () => {
      const revision = await downloadBackup()
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      intercept = (path) => (path === '/api/sync' ? new Response('{}', { status: 503 }) : undefined)
      useSettingsStore().addEntity('cash', 'De última hora', '5')
      await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(1))

      expect(await deleteAll(revision)).toBe('failed')

      expect(await movements()).toHaveLength(1)
      expect(await trip.pending()).toHaveLength(1)
    })
  })

  describe('los cambios sin enviar de otro dispositivo o pestaña', () => {
    const MINUTE = 60_000

    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }))
    afterEach(() => vi.useRealTimers())

    const minutesPass = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE)

    async function note(name: string): Promise<void> {
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      useSettingsStore().addEntity('cash', name, '5')
      await vi.waitFor(async () => expect(JSON.stringify(await trip.pending())).toContain(name))
    }

    async function noteOffline(name: string): Promise<void> {
      trip.setOffline(true)
      await note(name)
    }

    async function wipeElsewhere(): Promise<void> {
      minutesPass(1)
      const { revision } = (await runWithDb(currentDb, syncRepository.ensureRevision(trip.userId)))!
      const response = await callServer('/api/state/reset', {
        method: 'POST',
        body: JSON.stringify({ revision }),
      })
      expect(response.status).toBe(200)
      minutesPass(1)
    }

    const accountNames = async () => (await accounts()).map(({ name }) => name).sort()

    it.each([
      ['con la página abierta', () => trip.syncStore.syncNow()],
      ['al volver a abrirla', () => trip.reboot()],
    ])('lo anterior al vaciado se descarta y se avisa, %s', async (_, reconnect) => {
      await noteOffline('De antes')
      await wipeElsewhere()
      localStorage.setItem(`finance-market:${trip.userId}:quotes`, '{}')
      trip.setOffline(false)

      await reconnect()

      expect(await accounts()).toEqual([])
      expect(await trip.pending()).toEqual([])
      expect(trip.syncStore.pendingCount).toBe(0)
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      expect(useFinancialStateStore().accounts).toEqual([])
      expect(localStorage.getItem(`finance-market:${trip.userId}:quotes`)).toBeNull()
      expect(toast()).toBe('Se han descartado cambios anteriores a empezar de cero.')
    })

    it('lo apuntado en una pestaña que ya conoce el vaciado sobrevive a otra atrasada', async () => {
      const { useSyncStore } = await import('../../../../src/stores/sync')
      const upToDate = getActivePinia()!
      setActivePinia(createTestPinia())
      const lateTab = useSyncStore()
      await lateTab.init(trip.userId)
      setActivePinia(upToDate)
      await wipeElsewhere()
      await trip.syncStore.syncNow()
      await noteOffline('De después')
      trip.setOffline(false)

      await lateTab.syncNow()
      await lateTab.dispose()

      expect(await accountNames()).toEqual(['De después'])
    })

    it('un presupuesto anterior corregido después del vaciado se conserva', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      await runWithDb(
        currentDb,
        accountsRepository.createCategory(trip.userId, {
          id: 'comida',
          name: 'Comida',
          kind: 'expense',
        }),
      )
      await trip.reload()
      const budget = async (amount: number) => {
        useBudgetStore().saveBudgetPlan('comida', 2026, [amount, ...Array<number>(11).fill(0)])
        await vi.waitFor(async () =>
          expect(await trip.pending()).toMatchObject([{ command: { data: { amount } } }]),
        )
      }
      trip.setOffline(true)
      await budget(100)
      await wipeElsewhere()
      await budget(200)

      const storage = await openStorage(trip.userId)
      await discardWorkBefore(storage, Date.now() - MINUTE)
      storage.close()

      expect(await trip.pending()).toMatchObject([{ command: { data: { amount: 200 } } }])
    })

    it('lo apuntado mientras falla la descarga tras el vaciado se envía', async () => {
      await wipeElsewhere()
      intercept = (path) =>
        path === '/api/bootstrap' ? new Response('{}', { status: 503 }) : undefined
      await trip.syncStore.syncNow()
      expect(trip.syncStore.syncStatus).toBe('error')
      await noteOffline('De después')
      intercept = () => undefined
      trip.setOffline(false)

      await trip.syncStore.syncNow()

      expect(await accountNames()).toEqual(['De después'])
    })

    it('lo apuntado sin saber aún del vaciado se envía', async () => {
      await wipeElsewhere()

      const { useSettingsStore } = await import('../../../../src/stores/settings')
      useSettingsStore().addEntity('cash', 'De después', '5')
      await trip.reload()

      expect(await accountNames()).toEqual(['De después'])
    })

    it('una fila sin enviar que se edita después del vaciado se conserva', async () => {
      await noteOffline('De antes')
      await wipeElsewhere()
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const { id } = useFinancialStateStore().accounts.find(({ name }) => name === 'De antes')!
      useSettingsStore().updateEntityField(id, 'openingBalance', '77')
      await vi.waitFor(async () => expect(JSON.stringify(await trip.pending())).toContain('77'))
      trip.setOffline(false)

      await trip.reload()

      expect(await accounts()).toMatchObject([{ name: 'De antes', openingBalance: 77 }])
    })

    it('un movimiento sin enviar que se edita después del vaciado se conserva', async () => {
      const { useMovementsStore } = await import('../../../../src/stores/movements')
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      await noteOffline('De antes')
      const account = useFinancialStateStore().accounts.find(({ name }) => name === 'De antes')!
      const movement = {
        date: '2026-03-12',
        month: 3,
        type: 'expense',
        accountId: account.id,
        categoryId: null,
        description: 'Cena',
        amount: 20,
      } as const
      useMovementsStore().addTransaction(movement)
      await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(2))
      const { id } = useFinancialStateStore().transactions.find(
        ({ description }) => description === 'Cena',
      )!
      await wipeElsewhere()
      // Its account is edited too: without one, the server would refuse the movement.
      useSettingsStore().updateEntityField(account.id, 'openingBalance', '77')
      useMovementsStore().saveEdit(id, { ...movement, amount: '20', description: 'Cena editada' })
      await vi.waitFor(async () =>
        expect(JSON.stringify(await trip.pending())).toMatch(/77.*Cena editada/),
      )
      trip.setOffline(false)

      await trip.reload()

      expect(await movements()).toMatchObject([{ description: 'Cena editada' }])
    })

    it('restaurar la copia tras vaciar conserva todo lo que esperaba', async () => {
      const copy = await (await callServer('/api/data/export')).text()
      await noteOffline('De antes')
      await wipeElsewhere()
      await callServer('/api/data/import?mode=replace', { method: 'POST', body: copy })
      trip.setOffline(false)

      await trip.reload()

      expect(await accountNames()).toEqual(['De antes', 'Nómina'])
    })

    it('si el dispositivo tiene el reloj atrasado, conserva sus cambios', async () => {
      const serverTime = new Date(Date.now() + 60 * MINUTE).toISOString()
      await noteOffline('Dudoso')
      await wipeElsewhere()
      trip.setOffline(false)
      intercept = async (path) => {
        if (!path.startsWith('/api/changes')) return undefined
        const changes = await runWithDb(
          currentDb,
          syncRepository.listChangesSince(trip.userId, Number(path.split('=')[1])),
        )
        return Response.json({ revision: changes.at(-1)?.revision ?? 0, changes, serverTime })
      }

      await trip.syncStore.syncNow()

      expect(await accountNames()).toEqual(['Dudoso'])
    })

    it('una intención guardada antes se descarta entera, y la de después se conserva', async () => {
      const accept = (id: string) =>
        trip.syncStore.acceptIntent({
          id,
          kind: 'instrumentLink',
          ownerUserId: trip.userId,
          targetIds: [id],
          waitingFor: 'catalog',
        })
      trip.setOffline(true)
      await accept('vieja')
      await wipeElsewhere()
      await accept('nueva')
      // Recovery may queue an old intent's command again, with today's date.
      await trip.syncStore.publishIntentCommands('vieja', [
        { step: 'vieja', command: { action: 'noop' } },
      ])
      expect(await trip.pending()).toHaveLength(1)
      const storage = await openStorage(trip.userId)
      await discardWorkBefore(storage, Date.now() - MINUTE)
      storage.close()

      expect((await trip.intents()).map(({ intent, steps }) => [intent.id, steps.length])).toEqual([
        ['nueva', 1],
      ])
      expect(await trip.pending()).toEqual([])
    })
  })
})

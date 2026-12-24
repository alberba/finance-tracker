// @vitest-environment happy-dom
/** «Empezar de cero» from the store to SQLite: the copy, the wipe and what other devices keep. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as integrationCredentialsRepository from '../../../../src/db/repositories/integration-credentials'
import * as integrationsRepository from '../../../../src/db/repositories/integrations'
import * as transactionsRepository from '../../../../src/db/repositories/transactions'
import * as userSettingsRepository from '../../../../src/db/repositories/user-settings'
import { runWithDb } from '../../../../src/db/database'
import type { State } from '../../../../src/scripts/types'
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

  async function startFresh(): Promise<void> {
    const { useDataStore } = await import('../../../../src/stores/data')
    await useDataStore().startFresh()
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

    await startFresh()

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

  it('deja la cuenta como la de un usuario nuevo y la página recargada dice que hay copia', async () => {
    await runWithDb(
      currentDb,
      userSettingsRepository.create(trip.userId, { currency: 'USD', onboardingCompleted: true }),
    )

    await startFresh()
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
  ])('si la copia %s, no borra nada', async (_, answer) => {
    intercept = (path) => (path === '/api/data/export' ? answer() : undefined)

    await startFresh()

    expect(downloads).toEqual([])
    expect(await movements()).toHaveLength(1)
    expect(reload).not.toHaveBeenCalled()
    expect(toast()).toBe('No se pudo descargar la copia. No se ha borrado nada.')
  })

  it('si el navegador no puede guardar la copia, no borra nada', async () => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      throw new Error('sin espacio')
    })

    await startFresh()

    expect(await movements()).toHaveLength(1)
    expect(toast()).toBe('No se pudo descargar la copia. No se ha borrado nada.')
  })

  it('con cambios sin enviar no descarga ni borra nada', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    trip.setOffline(true)
    useSettingsStore().addEntity('cash', 'Sin enviar', '5')
    await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(1))

    await startFresh()

    expect(downloads).toEqual([])
    expect(await movements()).toHaveLength(1)
    expect(toast()).toBe('No se ha borrado nada: conéctate y espera a que se envíen tus cambios.')
  })

  it('un cambio de otro dispositivo posterior a la copia impide el borrado', async () => {
    intercept = async (path) => {
      if (path === '/api/state/reset') {
        await trip.asOtherDevice([
          {
            commandId: 'desde-el-movil',
            action: 'create',
            entityType: 'account',
            data: { id: 'movil', name: 'Móvil', kind: 'cash', currency: 'EUR', openingBalance: 1 },
          },
        ])
      }
      return undefined
    }

    await startFresh()

    expect((await accounts()).map(({ name }) => name)).toEqual(['Nómina', 'Móvil'])
    expect(reload).not.toHaveBeenCalled()
    expect(toast()).toContain('Tus datos han cambiado después de hacer la copia.')
  })

  describe('otro dispositivo que estaba sin conexión', () => {
    /** The wipe happens elsewhere while this client keeps a change it could not send. */
    async function wipeElsewhereWithQueuedAccount(): Promise<void> {
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      trip.setOffline(true)
      useSettingsStore().addEntity('cash', 'De antes', '5')
      await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(1))
      expect((await callServer('/api/state/reset', { method: 'POST', body: '{}' })).status).toBe(
        200,
      )
      localStorage.setItem(`finance-market:${trip.userId}:quotes`, '{}')
      trip.setOffline(false)
    }

    it.each([
      ['con la página abierta', () => trip.syncStore.syncNow()],
      ['al volver a abrirla', () => trip.reboot()],
    ])('no resucita datos con sus cambios de antes, %s', async (_, reconnect) => {
      await wipeElsewhereWithQueuedAccount()

      await reconnect()

      expect(await accounts()).toEqual([])
      expect(await trip.pending()).toEqual([])
      expect(trip.syncStore.pendingCount).toBe(0)
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      expect(useFinancialStateStore().accounts).toEqual([])
      expect(localStorage.getItem(`finance-market:${trip.userId}:quotes`)).toBeNull()
    })

    it('envía lo que se apunta después de enterarse del vaciado', async () => {
      await wipeElsewhereWithQueuedAccount()
      await trip.syncStore.syncNow()

      const { useSettingsStore } = await import('../../../../src/stores/settings')
      useSettingsStore().addEntity('cash', 'De después', '5')
      const state = await trip.reload()

      expect(state.accounts.map(({ name }) => name)).toEqual(['De después'])
    })

    it('restaurar una copia no descarta sus cambios', async () => {
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      const copy = await (await callServer('/api/data/export')).text()
      trip.setOffline(true)
      useSettingsStore().addEntity('cash', 'De antes', '5')
      await vi.waitFor(async () => expect(await trip.pending()).toHaveLength(1))
      await callServer('/api/data/import?mode=replace', { method: 'POST', body: copy })
      trip.setOffline(false)

      const state = await trip.reload()

      expect(state.accounts.map(({ name }) => name).sort()).toEqual(['De antes', 'Nómina'])
    })
  })
})

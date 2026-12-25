import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { watch } from 'vue'
import { createTestPinia } from '../../helpers/pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/scripts/demo-mode', () => ({ isDemoMode: vi.fn(() => false) }))

import {
  listAll,
  openStorage,
  publishMovementCommands,
  wipeIdbCache,
  wipeOutbox,
} from '../../helpers/client-storage'
import { useBudgetStore } from '../../../src/stores/budget'
import { useFinancialStateStore } from '../../../src/stores/financial-state'
import { useGoalsStore } from '../../../src/stores/goals'
import { useMovementsStore } from '../../../src/stores/movements'
import { useSettingsStore } from '../../../src/stores/settings'
import { useSyncStore } from '../../../src/stores/sync'

const EMPTY_BOOTSTRAP = {
  revision: 0,
  settings: null,
  accounts: [],
  categories: [],
  transactions: [],
  subscriptions: [],
  recurringRules: [],
  pendingMovements: [],
  budgetEntries: [],
  goals: [],
  contributions: [],
  userInstruments: [],
  wealthSnapshots: [],
  stockeventsSymbolMappings: [],
  stockeventsCashSyncEntries: [],
  integrationConnections: [],
  providerOperations: [],
  movementLinks: [],
}

type SyncHandler = (commands: Array<{ commandId: string }>) => Response

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

let userCounter = 0

describe('useSyncStore — queue never stays poisoned (audit §2)', () => {
  let onSync: SyncHandler
  let changes: unknown[]
  let userId: string

  beforeEach(() => {
    vi.stubGlobal('navigator', { onLine: true })
    setActivePinia(createTestPinia())
    userCounter += 1
    userId = `queue-user-${userCounter}`
    changes = []
    onSync = (commands) =>
      json({
        results: commands.map((c) => ({ commandId: c.commandId, status: 'noop' })),
        revision: 0,
        halted: false,
      })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/bootstrap') return json(EMPTY_BOOTSTRAP)
        if (url.startsWith('/api/changes')) return json({ revision: changes.length, changes })
        if (url === '/api/sync') return onSync(JSON.parse(String(init?.body)).commands)
        throw new Error(`unexpected fetch ${url}`)
      }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  async function queued() {
    const db = await openStorage(userId)
    try {
      return await listAll(db)
    } finally {
      db.close()
    }
  }

  it('drops a command the server rejects and keeps flushing the rest', async () => {
    // The 5 s connection check would run a successful cycle that clears the
    // drop error before the assertion below reads it — freeze only that
    // interval so the assertion measures this cycle alone.
    vi.useFakeTimers({ toFake: ['setInterval'] })
    onSync = (commands) =>
      json({
        results: commands.map((c, i) =>
          i === 0
            ? {
                commandId: c.commandId,
                status: 'rejected',
                message: 'La cuenta indicada no existe',
              }
            : { commandId: c.commandId, status: 'noop' },
        ),
        revision: 0,
        halted: false,
      })
    const store = useSyncStore()
    await store.init(userId)

    await store.enqueueCommand({ action: 'noop' })
    await vi.waitFor(async () => expect(await queued()).toHaveLength(0))
    expect(store.lastError).toContain('La cuenta indicada no existe')
  })

  it('keeps the head entry through repeated server failures so a Worker outage never loses an edit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    onSync = () => json({ error: 'Error interno del servidor.' }, 500)
    const store = useSyncStore()
    await store.init(userId)

    await store.enqueueCommand({ action: 'noop', commandId: 'poison' })
    for (
      let attempt = 0;
      attempt < 10 && (await queued()).some((e) => e.command.commandId === 'poison');
      attempt += 1
    ) {
      await vi.runOnlyPendingTimersAsync()
      await vi.waitFor(async () => expect(store.syncStatus).not.toBe('syncing'))
    }

    expect((await queued()).some((e) => e.command.commandId === 'poison')).toBe(true)
    expect(store.lastError).toBeTruthy()
  })

  it('keeps an in_progress command queued, without counting a failure, and resends it after a backoff (issue #202)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    let calls = 0
    onSync = (commands) => {
      calls += 1
      return json({
        results: [
          { commandId: commands[0].commandId, status: calls === 1 ? 'in_progress' : 'applied' },
        ],
        revision: 0,
        halted: calls === 1,
      })
    }
    const store = useSyncStore()
    await store.init(userId)

    await store.enqueueCommand({ action: 'noop', commandId: 'racing' })
    await vi.waitFor(() => expect(calls).toBe(1))
    await vi.waitFor(async () => expect((await queued())[0]).toMatchObject({ attempts: 0 }))
    expect(store.lastError).toBeNull()
    expect(store.syncStatus).toBe('idle')

    await vi.runOnlyPendingTimersAsync()
    await vi.waitFor(async () => expect(await queued()).toHaveLength(0))
    expect(calls).toBe(2)
  })

  it('envía la edición que llega entre leer la cola y reclamarla', async () => {
    const amounts: unknown[] = []
    onSync = (commands) => {
      for (const command of commands as unknown as Array<Record<string, { amount?: number }>>) {
        amounts.push((command.data ?? command.patch)?.amount)
      }
      return json({
        results: commands.map((c) => ({ commandId: c.commandId, status: 'noop' })),
        revision: 0,
        halted: false,
      })
    }
    const movement = {
      movementId: 'movement-1',
      origin: 'movement' as const,
      type: 'expense',
      instrumentId: null,
      fingerprint: '',
    }
    const store = useSyncStore()
    await store.init(userId)
    const otherTab = await openStorage(userId)
    try {
      await publishMovementCommands(otherTab, [
        {
          ...movement,
          plan: {
            action: 'create',
            data: {
              id: 'movement-1',
              accountId: 'account-1',
              categoryId: 'category-1',
              type: 'expense',
              date: '2026-01-15',
              description: 'Cena',
              amount: 40,
              currency: 'EUR',
            },
          },
        },
      ])
      // La primera escritura del envío es el reclamo: la edición de la otra
      // pestaña abre su transacción justo antes, así que IndexedDB la aplica primero.
      const transaction = IDBDatabase.prototype.transaction
      let edited: Promise<unknown> | null = null
      vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
        this: IDBDatabase,
        stores,
        mode,
      ) {
        if (!edited && mode === 'readwrite' && this.name.includes('outbox')) {
          edited = Promise.resolve()
          edited = publishMovementCommands(otherTab, [
            { ...movement, plan: { action: 'update', patch: { amount: 55 } } },
          ])
        }
        return transaction.call(this, stores, mode)
      })
      await store.flush()

      expect(await edited).toMatchObject([{ outcome: 'published' }])
      await vi.waitFor(async () => expect(await queued()).toHaveLength(0))
      expect(amounts.at(-1)).toBe(55)
    } finally {
      otherTab.close()
    }
  })

  it('ignores pulled changes for stores the local cache does not have (userSettings)', async () => {
    changes = [
      {
        entityType: 'userSettings',
        entityId: userId,
        changeType: 'update',
        payload: JSON.stringify({ currency: 'USD' }),
      },
    ]
    const store = useSyncStore()
    await expect(store.init(userId)).resolves.toBeUndefined()
    // El arranque no pide cambios justo tras el bootstrap (la revisión ya es
    // la del servidor); el siguiente ciclo sí, y avanza sin aplicarlos.
    await store.syncNow()
    expect(store.revision).toBe(1)
  })

  it("auto-retries a conflicted update against the server's currentVersion, with no manual resolution (ADR 0003)", async () => {
    const sent: Array<{ baseVersion?: number }> = []
    let conflictReturned = false
    onSync = (commands) => {
      sent.push(...(commands as Array<{ baseVersion?: number }>))
      if (!conflictReturned) {
        conflictReturned = true
        return json(
          {
            results: commands.map((c) => ({
              commandId: c.commandId,
              status: 'conflict',
              currentVersion: 7,
            })),
            revision: 0,
            halted: true,
          },
          409,
        )
      }
      return json({
        results: commands.map((c) => ({ commandId: c.commandId, status: 'applied' })),
        revision: 1,
        halted: false,
      })
    }
    const store = useSyncStore()
    await store.init(userId)
    await store.enqueueCommand({
      action: 'update',
      entityType: 'account',
      entityId: 'acc-1',
      baseVersion: 3,
      patch: { name: 'x' },
    })

    // No dialog, no manual choice: the retry fires on its own and the
    // outbox drains without anyone calling a resolution function.
    await vi.waitFor(async () => {
      expect(await queued()).toHaveLength(0)
      expect(sent.at(-1)?.baseVersion).toBe(7)
    })
  })

  it('keeps flushing an unrelated queued command after another one conflicts (ADR 0003)', async () => {
    let batchCount = 0
    onSync = (commands) => {
      batchCount += 1
      if (batchCount === 1) {
        // Mirrors `applySyncBatch`'s real fail-fast semantics: it halts on
        // the first conflict and never even attempts what came after it in
        // the same batch — those wait for the next round.
        return json(
          {
            results: [{ commandId: commands[0].commandId, status: 'conflict', currentVersion: 9 }],
            revision: 0,
            halted: true,
          },
          409,
        )
      }
      return json({
        results: commands.map((c) => ({ commandId: c.commandId, status: 'applied' })),
        revision: 1,
        halted: false,
      })
    }
    const store = useSyncStore()
    await store.init(userId)

    await store.enqueueCommand({
      action: 'update',
      entityType: 'account',
      entityId: 'acc-1',
      baseVersion: 3,
      patch: { name: 'x' },
    })
    await store.enqueueCommand({ action: 'noop' })

    // The conflict on the first command must not freeze the second one
    // behind it forever.
    await vi.waitFor(async () => expect(await queued()).toHaveLength(0))
  })

  it("rebases a conflicted settingsUpdate over the server's version instead of parking it (audit §6.4)", async () => {
    const sent: Array<{ action: string; baseVersion?: number }> = []
    let conflictReturned = false
    onSync = (commands) => {
      sent.push(...(commands as unknown as Array<{ action: string; baseVersion?: number }>))
      if (!conflictReturned) {
        conflictReturned = true
        return json(
          {
            results: commands.map((c) => ({
              commandId: c.commandId,
              status: 'conflict',
              currentVersion: 4,
            })),
            revision: 0,
            halted: true,
          },
          409,
        )
      }
      return json({
        results: commands.map((c) => ({ commandId: c.commandId, status: 'applied' })),
        revision: 1,
        halted: false,
      })
    }
    const store = useSyncStore()
    await store.init(userId)

    await store.enqueueCommand({
      action: 'settingsUpdate',
      baseVersion: 2,
      patch: { currency: 'USD' },
    })

    // The settings singleton has no `entityId`, so without the explicit
    // rebase the stale `baseVersion` would conflict forever and the entry
    // would never leave the outbox.
    await vi.waitFor(async () => {
      expect(await queued()).toHaveLength(0)
      expect(sent.at(-1)).toMatchObject({ action: 'settingsUpdate', baseVersion: 4 })
    })
  })

  it('un conflicto no retira el ajuste mientras se reintenta ni lo pone por delante de uno posterior', async () => {
    const steps: unknown[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    let first = true
    const applied: number[] = []
    let stop = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/bootstrap') return json(EMPTY_BOOTSTRAP)
        if (url.startsWith('/api/changes')) return json({ revision: 0, changes: [] })
        const { commands } = JSON.parse(String(init?.body)) as {
          commands: Array<{ commandId: string; patch: { onboardingStep: number } }>
        }
        if (first) {
          first = false
          await held
          const results = [
            { commandId: commands[0]!.commandId, status: 'conflict', currentVersion: 4 },
          ]
          return json({ results, revision: 0, halted: true }, 409)
        }
        stop()
        applied.push(...commands.map(({ patch }) => patch.onboardingStep))
        return json({
          results: commands.map(({ commandId }) => ({ commandId, status: 'noop' })),
          revision: 0,
          halted: false,
        })
      }),
    )
    const store = useSyncStore()
    await store.init(userId)
    const financial = useFinancialStateStore()
    const step = (onboardingStep: number) =>
      useSettingsStore().applySettingsPatch({ onboardingStep })
    await step(1)
    stop = watch(
      () => financial.state.onboardingStep,
      (value) => steps.push(value),
      { flush: 'sync' },
    )
    await vi.waitFor(() => expect(first).toBe(false))
    await step(2)
    release()

    await vi.waitFor(() => expect(applied).toHaveLength(2))
    // En pantalla, nunca hacia atrás; en el servidor, en el orden en que se hicieron.
    expect(steps).toEqual([2])
    expect(applied).toEqual([1, 2])
  })

  it.each([
    { when: 'con la página abierta', reload: false, pending: ['pendiente'] },
    { when: 'tras recargar', reload: true, pending: ['pendiente'] },
    { when: 'tras recargar sin nada pendiente', reload: true, pending: [] },
  ])(
    'si el servidor vuelve a una copia anterior, adopta sus datos y envía lo pendiente ($when)',
    async ({ reload, pending }) => {
      const account = {
        id: 'acc-1',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
        isArchived: false,
        isManualClose: false,
        version: 1,
      }
      let server = { revision: 100, name: 'Corriente nueva', up: true }
      const sent: string[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
          if (url === '/api/bootstrap')
            return json({
              ...EMPTY_BOOTSTRAP,
              revision: server.revision,
              accounts: [{ ...account, name: server.name }],
            })
          if (url.startsWith('/api/changes'))
            return json({ revision: server.revision, changes: [] })
          if (!server.up) return json({}, 503)
          const { commands } = JSON.parse(String(init?.body))
          sent.push(...commands.map((c: { commandId: string }) => c.commandId))
          return json({
            results: commands.map((c: { commandId: string }) => ({
              commandId: c.commandId,
              status: 'noop',
            })),
            revision: server.revision,
            halted: false,
          })
        }),
      )
      let store = useSyncStore()
      await store.init(userId)

      server = { ...server, up: false }
      for (const commandId of pending) {
        await store.enqueueCommand({ action: 'noop', commandId })
        await vi.waitFor(() => expect(store.syncStatus).toBe('error'))
      }

      server = { revision: 90, name: 'Corriente de la copia', up: true }
      if (reload) {
        await store.dispose()
        setActivePinia(createTestPinia())
        store = useSyncStore()
        await store.init(userId)
      } else {
        await store.syncNow()
      }

      await vi.waitFor(async () => expect(await queued()).toHaveLength(0))
      expect(sent).toEqual(pending)
      expect(store.syncStatus).toBe('idle')
      expect(store.revision).toBe(90)
      expect(useFinancialStateStore().accounts.map(({ name }) => name)).toEqual([
        'Corriente de la copia',
      ])
      await store.dispose()
    },
  )
})

describe('logout and session expiry preserve queued work', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { onLine: true })
    setActivePinia(createTestPinia())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })
  it('refuses logout when pending commands cannot be synchronized', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/bootstrap'
          ? json(EMPTY_BOOTSTRAP)
          : url.startsWith('/api/changes')
            ? json({ revision: 0, changes: [] })
            : json({}, 500),
      ),
    )
    const store = useSyncStore()
    const identity = 'logout-pending-user'
    await store.init(identity)
    await store.enqueueCommand({ action: 'noop', commandId: 'unsent-before-logout' })
    await expect(store.logout()).rejects.toThrow('No se pudieron sincronizar')
    expect(store.userId).toBe(identity)
    const db = await openStorage(identity)
    expect((await listAll(db)).map((entry) => entry.command.commandId)).toContain(
      'unsent-before-logout',
    )
    db.close()
    await store.dispose()
  })
  it('stops sending after revocation and retains the identity-bound command', async () => {
    const send = vi.fn(async (url: string) =>
      url === '/api/bootstrap'
        ? json(EMPTY_BOOTSTRAP)
        : url.startsWith('/api/changes')
          ? json({ revision: 0, changes: [] })
          : json({}, 401),
    )
    vi.stubGlobal('fetch', send)
    const store = useSyncStore()
    const identity = 'revoked-pending-user'
    await store.init(identity)
    await store.enqueueCommand({ action: 'noop', commandId: 'preserved-on-revocation' })
    await vi.waitFor(() => expect(store.syncStatus).toBe('error'))
    send.mockClear()
    await store.syncNow()
    expect(send).not.toHaveBeenCalled()
    const db = await openStorage(identity)
    expect((await listAll(db)).map((entry) => entry.command.commandId)).toContain(
      'preserved-on-revocation',
    )
    db.close()
    await store.dispose()
  })
})

describe('las bases se borran desde otra pestaña', () => {
  const reload = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { reload } }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        json(url === '/api/bootstrap' ? EMPTY_BOOTSTRAP : { revision: 0, changes: [] }),
      ),
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  async function openTab(userId: string) {
    setActivePinia(createTestPinia())
    const store = useSyncStore()
    await store.init(userId)
    return store
  }

  it('la pestaña que se queda sin almacenamiento se recarga una sola vez', async () => {
    const leaving = await openTab('two-tabs')
    const other = await openTab('two-tabs')

    await leaving.logout()

    expect(reload).toHaveBeenCalledTimes(1)
    await other.dispose()
  })

  it('se recarga también si la caché se borra mientras la cola se está abriendo', async () => {
    const slowQueue = await openStorage('opening-tab')
    slowQueue.cache.close()
    slowQueue.outbox.onversionchange = null
    // The deletion waits for that connection, and the tab's own opening waits for the deletion.
    const queueWiped = wipeOutbox('opening-tab').catch(() => undefined)

    const opening = openTab('opening-tab')
    await new Promise((resolve) => setTimeout(resolve, 20))
    await wipeIdbCache('opening-tab')
    slowQueue.outbox.close()
    await queueWiped
    await opening.then((store) => store.dispose()).catch(() => undefined)

    expect(reload).toHaveBeenCalled()
  })

  it('la pestaña que cierra la sesión no se recarga con su propio borrado', async () => {
    const store = await openTab('single-tab')

    await store.logout()

    expect(reload).not.toHaveBeenCalled()
  })
})

describe('editar con la sesión caducada', () => {
  const ACCOUNT = {
    id: 'account-1',
    name: 'Corriente',
    kind: 'cash',
    currency: 'EUR',
    openingBalance: 0,
    isArchived: false,
    isManualClose: false,
    version: 1,
  }
  const category = (id: string, name: string, kind: string) => ({
    id,
    name,
    kind,
    sortOrder: 0,
    emoji: null,
    version: 1,
  })
  const BOOTSTRAP = {
    ...EMPTY_BOOTSTRAP,
    accounts: [ACCOUNT],
    categories: [
      category('food', 'Comida', 'expense'),
      category('leisure', 'Ocio', 'expense'),
      category('trip', 'Viaje', 'saving'),
    ],
  }

  let expired: boolean
  /** Who holds the browser's session, when it matters; the middleware refuses anyone else. */
  let signedIn: string | null
  let offline: boolean
  let requests: string[]
  /** What the server took, and from whom. */
  let sent: Array<{ userId: string | null; entityType: string }>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T10:00:00Z') })
    vi.stubGlobal('navigator', { onLine: true })
    setActivePinia(createTestPinia())
    expired = false
    signedIn = null
    offline = false
    requests = []
    sent = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        requests.push(url)
        if (offline) throw new TypeError('Failed to fetch')
        const userId = new Headers(init?.headers).get('X-Finance-User-Id')
        if (expired || (signedIn && userId && signedIn !== userId)) {
          return json({ error: 'Inicia sesión para continuar.' }, 401)
        }
        if (url === '/api/session') return json({ user: { id: userId } })
        if (url === '/api/bootstrap') return json(BOOTSTRAP)
        if (url.startsWith('/api/changes')) return json({ revision: 0, changes: [] })
        if (url !== '/api/sync') throw new Error(`unexpected fetch ${url}`)
        const { commands } = JSON.parse(String(init?.body)) as {
          commands: Array<{ commandId: string; entityType: string }>
        }
        sent.push(...commands.map(({ entityType }) => ({ userId, entityType })))
        return json({
          results: commands.map(({ commandId }) => ({ commandId, status: 'noop' })),
          revision: 0,
          halted: false,
        })
      }),
    )
  })

  afterEach(async () => {
    await useSyncStore().dispose()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function queuedTypes(userId: string): Promise<string[]> {
    const db = await openStorage(userId)
    try {
      return (await listAll(db)).map(
        (entry) => (entry.command as { entityType: string }).entityType,
      )
    } finally {
      db.close()
    }
  }

  async function startWithExpiredSession(userId: string) {
    const store = useSyncStore()
    await store.init(userId)
    expired = true
    await store.syncNow()
    expect(store.sessionExpired).toBe(true)
    requests = []
    return store
  }

  async function editEverything(): Promise<void> {
    useBudgetStore().updateBudgetValue('food', 2026, 12, 300)
    useSettingsStore().renameCategory('leisure', 'Planes')
    expect(
      await useMovementsStore().addTransaction({
        date: '2026-12-09',
        month: 12,
        type: 'expense',
        accountId: 'account-1',
        categoryId: 'food',
        description: 'Compra',
        amount: 12,
      }),
    ).toBe(true)
    expect(
      await useMovementsStore().addSubscription({
        name: 'Música',
        amount: 10,
        accountId: 'account-1',
        categoryId: 'leisure',
        frequency: 'monthly',
        firstChargeDate: '2026-12-20',
      }),
    ).toBe(true)
    expect(
      await useGoalsStore().addSavingGoal({
        name: 'Japón',
        categoryId: 'trip',
        targetAmount: 3000,
      }),
    ).toBe(true)
  }

  const EDITED = ['budgetEntry', 'category', 'goal', 'subscription', 'transaction']

  it('guarda los cambios sin pedir nada al servidor y los envía al volver a entrar', async () => {
    const store = await startWithExpiredSession('expired-edits')

    await editEverything()

    await vi.waitFor(async () =>
      expect((await queuedTypes('expired-edits')).sort()).toEqual(EDITED),
    )
    expect(store.pendingCount).toBe(EDITED.length)
    await store.syncNow()
    await store.flush()
    expect(requests).toEqual([])

    // Signing in again loads the page anew: another client over the same storage.
    await store.dispose()
    expired = false
    setActivePinia(createTestPinia())
    const back = useSyncStore()
    await back.init('expired-edits')

    expect(back.sessionExpired).toBe(false)
    await vi.waitFor(() => expect(sent.map((command) => command.entityType).sort()).toEqual(EDITED))
    await vi.waitFor(async () => expect(await queuedTypes('expired-edits')).toEqual([]))
  })

  it('si entra otro usuario, los cambios del primero esperan en su cola y salen solo con él', async () => {
    const store = await startWithExpiredSession('expired-owner')
    await editEverything()
    await vi.waitFor(async () => expect(await queuedTypes('expired-owner')).toHaveLength(5))

    expired = false
    await store.init('someone-else')
    await store.syncNow()

    expect(sent).toEqual([])
    expect(await queuedTypes('someone-else')).toEqual([])
    expect((await queuedTypes('expired-owner')).sort()).toEqual(EDITED)
    expect(useFinancialStateStore().transactions).toEqual([])

    await store.init('expired-owner')
    await vi.waitFor(() => expect(sent).toHaveLength(EDITED.length))
    expect(new Set(sent.map((command) => command.userId))).toEqual(new Set(['expired-owner']))
  })

  it('al volver a la pestaña se recupera si se entró desde otra, y envía lo guardado', async () => {
    vi.stubGlobal('window', new EventTarget())
    const store = await startWithExpiredSession('expired-return')
    await editEverything()
    await vi.waitFor(async () => expect(await queuedTypes('expired-return')).toHaveLength(5))

    expired = false
    window.dispatchEvent(new Event('focus'))

    await vi.waitFor(() => expect(sent).toHaveLength(EDITED.length))
    expect(store.sessionExpired).toBe(false)
    await vi.waitFor(() => expect(store.syncStatus).toBe('idle'))

    // It listens again: coming back asks for the changes, as before expiring.
    requests = []
    window.dispatchEvent(new Event('focus'))
    await vi.waitFor(() => expect(requests).toContain('/api/changes?since=0'))
    expect(requests).not.toContain('/api/session')
  })

  it('al volver a la pestaña sigue caducada si entró otro usuario o no hay red', async () => {
    vi.stubGlobal('window', new EventTarget())
    const store = await startWithExpiredSession('expired-other-user')
    await editEverything()
    await vi.waitFor(async () => expect(await queuedTypes('expired-other-user')).toHaveLength(5))

    expired = false
    signedIn = 'someone-else'
    window.dispatchEvent(new Event('focus'))
    await vi.waitFor(() => expect(requests).toEqual(['/api/session']))
    await vi.waitFor(() => expect(store.sessionExpired).toBe(true))

    offline = true
    await vi.waitFor(() => {
      window.dispatchEvent(new Event('focus'))
      expect(requests).toEqual(['/api/session', '/api/session'])
    })
    expect(store.sessionExpired).toBe(true)
    expect(sent).toEqual([])

    // Neither attempt spends the way back.
    signedIn = null
    offline = false
    await vi.waitFor(() => {
      window.dispatchEvent(new Event('focus'))
      expect(sent).toHaveLength(EDITED.length)
    })
  })
})

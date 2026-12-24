/**
 * Round-trip harness — the missing test tier the persistence audit of issue
 * #134 asked for.
 *
 * Every bug in that audit lives in a *seam* between layers, which is exactly
 * what the existing tiers don't cross: repository tests stop at the row,
 * projection tests start from a hand-written bootstrap, and the E2E suite runs
 * through the sync store. So a field can be dropped by a Zod schema, never
 * given a column, or read back from the wrong place, and every tier stays green.
 *
 * This harness closes the loop:
 *
 *   store mutation → command → outbox → applySyncBatch → real SQLite
 *     → buildBootstrapPayload → projectSyncState → normalizeState
 *
 * It runs the *real* client stores against a *real* SQLite database with
 * `migrations/*.sql` applied, by stubbing `fetch` so `/api/sync` and
 * `/api/bootstrap` hit the server code in-process instead of the network.
 * A test therefore asserts the only thing that matters to the user: "I typed
 * this, I reloaded, do I still see it?"
 */

import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { createTestPinia } from '../../../helpers/pinia'
import { expect, vi } from 'vitest'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as pendingRepository from '../../../../src/db/repositories/pending-movements'
import * as recurringRulesRepository from '../../../../src/db/repositories/recurring-rules'
import * as transactionsRepository from '../../../../src/db/repositories/transactions'
import * as marketRepository from '../../../../src/db/repositories/market'
import { users } from '../../../../src/db/schema'
import { applySyncBatch } from '../../../../src/lib/server/sync/apply-command'
import { buildBootstrapPayload } from '../../../../src/lib/server/bootstrap-payload'
import { createCommand, getCommand, listChangesSince } from '../../../../src/db/repositories/sync'
import type { State } from '../../../../src/scripts/types'
import { createTestDb, type TestDatabase } from '../setup'
import { runWithDb } from '../../../../src/db/database'
import type { listDurableIntents } from '../../../helpers/client-storage'

export interface RoundTrip {
  /** The user every command is applied as. */
  userId: string
  /** Live SQLite handle, for asserting on rows directly. */
  testDb: TestDatabase
  /** Waits for the outbox to drain, then rebuilds the state a reload would show. */
  reload: () => Promise<State>
  /** Rows currently pending in the client outbox (should be empty after a flush). */
  pending: () => Promise<unknown[]>
  /** Rebuilds what the UI shows *without* flushing — a reload while offline. */
  reloadOffline: () => Promise<State>
  /** Simulates losing the network: `/api/sync` and `/api/bootstrap` start failing. */
  setOffline: (offline: boolean) => void
  /** Applies commands as if another device had sent them. */
  asOtherDevice: (commands: unknown[]) => Promise<void>
  /**
   * Holds `POST /api/sync` until released. Lets a test interleave edits while
   * a link's configuration/commands are still being resolved. With a
   * predicate, only the batch whose commands satisfy it is held.
   */
  holdSync: (matches?: (commands: unknown[]) => boolean) => {
    /** Resolves once a matching batch is actually waiting at the gate. */
    entered: Promise<void>
    release: () => void
  }
  /** Every command batch the client has POSTed to `/api/sync`, in send order. */
  commandBatches: () => unknown[][]
  /** Applies the next batch on the server, then loses the response (network error). */
  loseNextResponse: () => void
  /**
   * While true, `POST /api/sync` answers 500 and leaves the first command
   * reserved but unresolved, as a server that crashes applying it.
   */
  setSyncCrashing: (crashing: boolean) => void
  /** Rejects one command id on the next matching batch (definitive failure). */
  rejectSyncCommand: (commandId: string, message: string) => void
  /** Makes the next request answer 401, as an expired session. */
  expireSessionOnce: () => void
  /**
   * Applies the next command batch and then makes every `/api/changes` (and
   * therefore the pull) fail. Lets a test prove a write wakes its dependent
   * work from the confirmed response itself, without a later cached query.
   */
  failChangesAfterNextSync: () => void
  /** Stops (or resumes) failing `/api/changes`. */
  setChangesFailing: (failing: boolean) => void
  /** Durable intents currently in the per-user queue database. */
  intents: () => Promise<Awaited<ReturnType<typeof listDurableIntents>>>
  /** The client's own sync store, for cursor/cache assertions. */
  syncStore: ReturnType<typeof import('../../../../src/stores/sync').useSyncStore>
  /**
   * Restarts the client the way closing and reopening the tab would: a new
   * Pinia, a fresh sync store, the same IndexedDB. This is the only way to
   * exercise `init()`, which is guarded against running twice.
   */
  reboot: () => Promise<State>
  cleanup: () => void
}

/**
 * Yields to the event loop so the stores' floating enqueues (the
 * fire-and-forget per-entity intentions) can reach the outbox. It is a turn
 * of the loop, not a wait on the clock: no timer, so it keeps working under
 * fake timers.
 */
async function yieldToEventLoop(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/** Fixed instant for every row the harness writes (rule 4: no wall clock). */
const HARNESS_NOW = '2026-06-15T10:00:00.000Z'

/** Per-process counter: every round trip gets its own deterministic, unique user. */
let userSequence = 0

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/**
 * Boots a client (Pinia + IndexedDB + sync store) wired to a fresh database.
 * Call inside `beforeEach`; call `cleanup()` in `afterEach`.
 */
export async function startRoundTrip(
  /**
   * Rows to create *before* the client boots — use it for anything that must
   * already be on the server, since the local cache only learns about
   * pre-existing rows through the initial bootstrap.
   */
  seed?: (db: TestDatabase['db'], userId: string) => Promise<void>,
): Promise<RoundTrip> {
  const testDb = createTestDb()
  const now = HARNESS_NOW
  userSequence += 1
  const [user] = await testDb.db
    .insert(users)
    .values({
      email: `round-trip-${userSequence}@example.com`,
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  vi.stubGlobal('navigator', { onLine: true })
  setActivePinia(createTestPinia())

  let offline = false
  const sentBatches: unknown[][] = []
  let syncGate: Promise<void> | null = null
  let releaseSyncGate: (() => void) | null = null
  let enterSyncGate: (() => void) | null = null
  let syncGateMatches: ((commands: unknown[]) => boolean) | null = null
  let loseResponse = false
  let syncCrashing = false
  let rejectCommand: { commandId: string; message: string } | null = null
  let expireSession = false
  let changesFailing = false
  let failChangesAfterSync = false

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input)
      if (offline) {
        throw new TypeError('Failed to fetch')
      }
      if (expireSession) {
        expireSession = false
        return json({ error: 'Sesión expirada.' }, 401)
      }
      if (url.startsWith('/api/bootstrap')) {
        return json(await runWithDb(testDb.db, buildBootstrapPayload(user.id)))
      }
      if (url.startsWith('/api/changes')) {
        if (changesFailing) throw new TypeError('Failed to fetch')
        const since = Number(new URL(url, 'https://test.local').searchParams.get('since') ?? 0)
        const changes = await runWithDb(testDb.db, listChangesSince(user.id, since))
        return json({ revision: changes.at(-1)?.revision ?? since, changes })
      }
      if (url === '/api/sync') {
        const { commands } = JSON.parse(String(init?.body)) as {
          commands: Array<{ commandId: string; action: string }>
        }
        sentBatches.push(commands)
        if (syncCrashing) {
          const [head] = commands
          if (!(await runWithDb(testDb.db, getCommand(user.id, head.commandId)))) {
            await runWithDb(
              testDb.db,
              createCommand(user.id, {
                id: head.commandId,
                commandType: head.action,
                payload: JSON.stringify(head),
                status: 'processing',
              }),
            )
          }
          return json({ error: 'Error interno del servidor.' }, 500)
        }
        if (syncGate && (!syncGateMatches || syncGateMatches(commands))) {
          enterSyncGate?.()
          enterSyncGate = null
          await syncGate
        }
        if (
          rejectCommand &&
          commands.some((command) => command.commandId === rejectCommand!.commandId)
        ) {
          // The rejected command never reaches the server; the rest of the
          // batch is applied for real, so a test can observe one step staying
          // unapplied next to one that landed.
          const rejection = rejectCommand
          rejectCommand = null
          const applied = await runWithDb(
            testDb.db,
            applySyncBatch(
              user.id,
              commands.filter((command) => command.commandId !== rejection.commandId) as never,
            ),
          )
          const byId = new Map(applied.results.map((result) => [result.commandId, result]))
          return json({
            results: commands.map((command) =>
              command.commandId === rejection.commandId
                ? {
                    commandId: command.commandId,
                    status: 'rejected',
                    message: rejection.message,
                  }
                : byId.get(command.commandId),
            ),
            revision: applied.revision,
            halted: applied.halted,
          })
        }
        const result = await runWithDb(testDb.db, applySyncBatch(user.id, commands as never))
        if (loseResponse) {
          loseResponse = false
          throw new TypeError('Failed to fetch')
        }
        if (failChangesAfterSync) {
          failChangesAfterSync = false
          changesFailing = true
        }
        return json(result)
      }
      throw new Error(`unexpected fetch ${url}`)
    }),
  )

  if (seed) {
    await seed(testDb.db, user.id)
  }

  const { useSyncStore } = await import('../../../../src/stores/sync')
  let syncStore = useSyncStore()
  await syncStore.init(user.id)

  /** Waits until the outbox stops changing and, when online, has drained. */
  async function quiesce(): Promise<void> {
    const { count: countOutbox, openStorage } = await import('../../../helpers/client-storage')
    const db = await openStorage(user.id)
    try {
      let last = -1
      let stable = 0
      for (let round = 0; round < 400 && stable < 3; round += 1) {
        await yieldToEventLoop()
        if (!offline) await syncStore.syncNow()
        const count = await countOutbox(db)
        stable = count === last && (offline || count === 0) ? stable + 1 : 0
        last = count
      }
      if (stable < 3) throw new Error(`El cliente no se estabilizó (${last} pendientes).`)
    } finally {
      db.close()
    }
  }

  /** Closes and reopens the client: new Pinia, new stores, same IndexedDB. */
  async function reboot(): Promise<State> {
    // An F5 unloads the page: the previous client stops and its IndexedDB
    // connections close (the browser does that on unload).
    await syncStore.dispose()
    setActivePinia(createTestPinia())
    const { useSyncStore: freshSyncStore } = await import('../../../../src/stores/sync')
    syncStore = freshSyncStore()
    await syncStore.init(user.id)
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    return useFinancialStateStore().state
  }

  return {
    userId: user.id,
    testDb,
    pending: async () => {
      const { listAll, openStorage } = await import('../../../helpers/client-storage')
      const db = await openStorage(user.id)
      try {
        return await listAll(db)
      } finally {
        db.close()
      }
    },
    get syncStore() {
      return syncStore
    },
    reboot,
    setOffline: (next: boolean) => {
      offline = next
    },
    commandBatches: () => sentBatches,
    loseNextResponse: () => {
      loseResponse = true
    },
    setSyncCrashing: (crashing) => {
      syncCrashing = crashing
    },
    rejectSyncCommand: (commandId, message) => {
      rejectCommand = { commandId, message }
    },
    expireSessionOnce: () => {
      expireSession = true
    },
    failChangesAfterNextSync: () => {
      failChangesAfterSync = true
    },
    setChangesFailing: (failing: boolean) => {
      changesFailing = failing
      if (!failing) failChangesAfterSync = false
    },
    intents: async () => {
      const { listDurableIntents, openStorage } = await import('../../../helpers/client-storage')
      const storage = await openStorage(user.id)
      try {
        return await listDurableIntents(storage)
      } finally {
        storage.close()
      }
    },
    holdSync: (matches) => {
      if (!syncGate) {
        syncGate = new Promise<void>((resolve) => {
          releaseSyncGate = resolve
        })
      }
      syncGateMatches = matches ?? null
      const entered = new Promise<void>((resolve) => {
        enterSyncGate = resolve
      })
      return {
        entered,
        release: () => {
          const release = releaseSyncGate
          syncGate = null
          releaseSyncGate = null
          enterSyncGate = null
          syncGateMatches = null
          release?.()
        },
      }
    },
    asOtherDevice: async (commands) => {
      await runWithDb(testDb.db, applySyncBatch(user.id, commands as never))
    },
    reloadOffline: async () => {
      await quiesce()
      return reboot()
    },
    reload: async () => {
      // Store mutations enqueue their commands from floating promises
      // (the `void`-published intentions), so wait until the client is
      // quiet — the queue stable and, online, drained — instead of a fixed
      // number of ticks, which is not enough under full-suite load.
      await quiesce()
      // Then do what an F5 does: a brand-new client that re-reads everything
      // through the app's own bootstrap path. Projecting the payload by hand
      // here would skip exactly the code under test.
      return reboot()
    },
    cleanup: () => {
      testDb.close()
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    },
  }
}

/** Ids of the investment asset and the broker cash account of the link scenario. */
export const LINK_ASSET_ID = 'link-asset'
export const LINK_CASH_ID = 'link-broker'

/**
 * The seed every instrument-link scenario shares: an investment asset, a broker
 * cash account and one old purchase of `LINK` that Vincular has to pick up.
 */
export async function seedLinkMovement(db: TestDatabase['db'], userId: string): Promise<void> {
  await runWithDb(
    db,
    accountsRepository.create(userId, {
      id: LINK_ASSET_ID,
      name: 'Link Asset',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const cash = await runWithDb(
    db,
    accountsRepository.create(userId, {
      id: LINK_CASH_ID,
      name: 'Broker',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const category = await runWithDb(
    db,
    accountsRepository.createCategory(userId, { name: 'Link Asset', kind: 'investment' }),
  )
  // Dos catálogos con el mismo símbolo visible en distinto mercado: la
  // compra antigua apunta al de Londres; el instrumento que se configura
  // (sin mercado) es el de identidad (LINK, '') y la vinculación lo recoge.
  await runWithDb(
    db,
    marketRepository.createInstrument({
      symbol: 'LINK',
      market: '',
      type: 'etf',
      provider: 'yahoo',
      currency: 'EUR',
    }),
  )
  const catalog = await runWithDb(
    db,
    marketRepository.createInstrument({
      symbol: 'LINK',
      market: 'XLON',
      type: 'etf',
      provider: 'yahoo',
      currency: 'EUR',
    }),
  )
  await runWithDb(db, marketRepository.createUserInstrument(userId, { instrumentId: catalog.id }))
  await runWithDb(
    db,
    transactionsRepository.create(userId, {
      accountId: cash.id,
      destinationAccountId: LINK_ASSET_ID,
      categoryId: category.id,
      type: 'investment',
      date: '2026-01-15',
      amount: -201,
      currency: 'EUR',
      description: 'Compra antigua',
      operation: { instrumentId: catalog.id, side: 'buy', units: 2, unitPrice: 100, fee: 1 },
    }),
  )
}

/** Configures the `LINK` quote of the seeded asset and returns its local instrument id. */
export async function addLinkInstrument(): Promise<string> {
  const { useMarketStore } = await import('../../../../src/stores/market')
  const market = useMarketStore()
  expect(
    market.addInstrument({
      type: 'etf',
      symbol: 'LINK',
      market: '',
      currency: 'EUR',
      provider: 'yahoo',
    }),
  ).toBe(true)
  const instrument = market.instruments.find((item) => item.symbol === 'LINK' && item.market === '')
  if (!instrument) throw new Error('No se configuró el instrumento')
  return instrument.id
}

/** Polls the durable intents until one satisfies `predicate`, and returns it. */
export async function waitForIntent(
  trip: RoundTrip,
  predicate: (view: Awaited<ReturnType<RoundTrip['intents']>>[number]) => boolean,
  timeout = 5000,
) {
  return vi.waitFor(
    async () => {
      const view = (await trip.intents()).find(predicate)
      expect(view).toBeDefined()
      return view!
    },
    { timeout },
  )
}

/**
 * The monthly rent pending shared by the recurring confirmation scenarios: a
 * cash account, the `Vivienda` category, an open rule and its 2026-02-01
 * occurrence, all ready for the first bootstrap.
 */
export async function seedRentPending(
  db: TestDatabase['db'],
  userId: string,
  cashAccountId: string,
): Promise<{ accountId: string; categoryId: string; ruleId: string; pendingId: string }> {
  const account = await runWithDb(
    db,
    accountsRepository.create(userId, {
      id: cashAccountId,
      name: 'Cuenta',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 1000,
    }),
  )
  const category = await runWithDb(
    db,
    accountsRepository.createCategory(userId, { name: 'Vivienda', kind: 'expense' }),
  )
  const rule = await runWithDb(
    db,
    recurringRulesRepository.create(userId, {
      id: 'rule-rent',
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
  const pending = await runWithDb(
    db,
    pendingRepository.create(userId, {
      id: 'pending-rent',
      recurringRuleId: rule.id,
      accountId: account.id,
      categoryId: category.id,
      amount: 900,
      currency: 'EUR',
      dueDate: '2026-02-01',
      type: 'expense',
      description: 'Alquiler',
      status: 'pending',
    }),
  )
  return {
    accountId: account.id,
    categoryId: category.id,
    ruleId: rule.id,
    pendingId: pending.id,
  }
}

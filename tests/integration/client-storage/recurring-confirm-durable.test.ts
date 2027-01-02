import { makeState } from '../../helpers/state'
import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { createTestPinia } from '../../helpers/pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/scripts/demo-mode', () => ({ isDemoMode: vi.fn(() => false) }))

import {
  commitDurableIntentCommands,
  listAll,
  listDurableIntents,
  openStorage,
  readMovementPublications,
  wipeIdbCache,
  wipeOutbox,
} from '../../helpers/client-storage'
import { resumePendingConfirmations } from '../../../src/lib/client/recurring-write'
import { useFinancialStateStore } from '../../../src/stores/financial-state'
import { useRecurringStore } from '../../../src/stores/recurring'
import { useSyncStore } from '../../../src/stores/sync'
import type { PendingMovement } from '../../../src/domain/model'

const USER_ID = 'user-recurring-confirm-durable'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only store handle, closed in afterEach
let activeStore: any = null

function expensePending(overrides: Partial<PendingMovement> = {}): PendingMovement {
  return {
    id: 'srv-pending',
    occurrenceKey: 'srv-rule:2024-02-01',
    ruleId: 'srv-rule',
    occurrenceDate: '2024-02-01',
    type: 'expense',
    accountId: 'srv-account',
    categoryId: 'srv-cat-vivienda',
    description: 'Alquiler',
    amount: 900,
    // The version this device saw (#624): the pending update bases on it.
    version: 1,
    status: 'pending',
    createdAt: '2024-02-01T00:00:00.000Z',
    updatedAt: '2024-02-01T00:00:00.000Z',
    transactionId: null,
    ...overrides,
  }
}

function setupState(pendingMovements: PendingMovement[]) {
  setActivePinia(createTestPinia())
  const financialStore = useFinancialStateStore()
  financialStore.replaceState(
    makeState({
      year: 2024,
      currency: 'EUR',
      accounts: [{ kind: 'cash', id: 'srv-account', name: 'Cuenta', openingBalance: 1000 }],
      categories: [
        { id: 'srv-cat-vivienda', kind: 'expense', name: 'Vivienda', sortOrder: 0 },
        { id: 'srv-cat-ocio', kind: 'expense', name: 'Ocio', sortOrder: 1 },
      ],
      transactions: [],
      wealthSnapshots: [],
      budgetCells: [],
      goals: [],
      contributions: [],
      recurringRules: [],
      pendingMovements,
      instruments: [],
      quotes: {},
    }),
  )
  return { financialStore, recurringStore: useRecurringStore() }
}

async function startSync(): Promise<ReturnType<typeof useSyncStore>> {
  const syncStore = useSyncStore()
  await syncStore.init(USER_ID)
  syncStore.connection = 'offline'
  activeStore = syncStore
  return syncStore
}

/**
 * Forces the next queue-DB transaction matching `matches` to fail, the way a
 * real storage error does. Returns a restore function.
 */
function failNextQueueTransaction(
  matches: (stores: string[], mode: IDBTransactionMode) => boolean,
): () => void {
  const prototype = IDBDatabase.prototype
  const real = prototype.transaction
  const spy = vi.spyOn(prototype, 'transaction').mockImplementation(function (
    this: IDBDatabase,
    stores: string | string[],
    mode?: IDBTransactionMode,
    options?: IDBTransactionOptions,
  ) {
    const names = Array.isArray(stores) ? stores : [stores]
    if (this.name.startsWith('finance-tracker-outbox') && matches(names, mode ?? 'readonly')) {
      spy.mockRestore()
      throw new DOMException('fallo de almacenamiento simulado', 'AbortError')
    }
    return real.call(this, stores, mode, options)
  } as typeof prototype.transaction)
  return () => spy.mockRestore()
}

async function readCommands() {
  const db = await openStorage(USER_ID)
  try {
    return await listAll(db)
  } finally {
    db.close()
  }
}

async function readIntents() {
  const db = await openStorage(USER_ID)
  try {
    return await listDurableIntents(db)
  } finally {
    db.close()
  }
}

describe('confirmPending — aceptación durable y recuperable (#492)', () => {
  beforeEach(async () => {
    await wipeIdbCache(USER_ID)
    await wipeOutbox(USER_ID)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    if (activeStore) {
      await activeStore.logout({ discardPending: true })
      activeStore = null
    }
    await wipeIdbCache(USER_ID)
    await wipeOutbox(USER_ID)
  })

  it('no comunica como guardada una confirmación cuya aceptación local falla', async () => {
    setupState([expensePending()])
    await startSync()

    // The reservation is written before the optimistic confirmation: if that
    // write fails, nothing is projected and the pending stays open.
    const restore = failNextQueueTransaction(
      (stores, mode) =>
        mode === 'readwrite' && stores.includes('intents') && stores.includes('commands'),
    )
    let outcome
    try {
      outcome = await useRecurringStore().confirmPending('srv-pending')
    } finally {
      restore()
    }

    expect(outcome).toMatchObject({ accepted: false, reason: 'storage' })
    expect(useFinancialStateStore().transactions).toHaveLength(0)
    expect(useRecurringStore().openPendingMovements).toHaveLength(1)
    expect(await readIntents()).toHaveLength(0)
  })

  it('guarda la edición y su movimiento en un solo comando, y olvida la reserva cuando el servidor contesta', async () => {
    const { financialStore, recurringStore } = setupState([expensePending()])
    await startSync()

    const outcome = await recurringStore.confirmPending('srv-pending', {
      date: '2024-02-03',
      accountId: 'srv-account',
      categoryId: 'srv-cat-ocio',
      description: 'Alquiler ajustado',
      amount: 925,
    })

    expect(outcome).toMatchObject({ accepted: true })
    if (!outcome.accepted) throw new Error('No se aceptó la confirmación')
    const transaction = financialStore.transactions[0]
    expect(transaction).toMatchObject({
      id: outcome.transactionId,
      type: 'expense',
      date: '2024-02-03',
      accountId: 'srv-account',
      categoryId: 'srv-cat-ocio',
      description: 'Alquiler ajustado',
      amount: 925,
    })
    expect(recurringStore.pendingMovements[0]).toMatchObject({
      status: 'confirmed',
      transactionId: outcome.transactionId,
      description: 'Alquiler ajustado',
      amount: 925,
    })

    const [entry] = await readCommands()
    expect(entry.command).toMatchObject({
      action: 'confirmOccurrence',
      occurrenceId: 'srv-pending',
      recurringRuleId: 'srv-rule',
      dueDate: '2024-02-01',
      occurrence: { amount: 925, categoryId: 'srv-cat-ocio', description: 'Alquiler ajustado' },
      transaction: {
        id: outcome.transactionId,
        type: 'expense',
        date: '2024-02-03',
        amount: 925,
        description: 'Alquiler ajustado',
      },
    })

    // The movement carries its publication record from the first moment (#489):
    // link recovery never has to treat it as an implicit generation 0.
    const storage = await openStorage(USER_ID)
    try {
      const publications = await readMovementPublications(storage, [outcome.transactionId])
      expect(publications.get(outcome.transactionId)).toMatchObject({
        id: outcome.transactionId,
        generation: 1,
        status: 'active',
        type: 'expense',
        origin: 'movement',
        instrumentId: null,
      })
    } finally {
      storage.close()
    }

    const queueDb = await openStorage(USER_ID)
    try {
      await commitDurableIntentCommands(queueDb, {
        plainSeqs: [],
        outcomes: [{ entry, status: 'confirmed' }],
      })
    } finally {
      queueDb.close()
    }
    await useSyncStore().runEffect(resumePendingConfirmations())
    expect(await readIntents()).toEqual([])
    expect(await readCommands()).toEqual([])
  })

  it('un cambio de usuario no reanuda ni cuenta el trabajo de la sesión anterior', async () => {
    const otherUser = `${USER_ID}-other`
    await wipeIdbCache(otherUser)
    await wipeOutbox(otherUser)
    setupState([expensePending()])
    const syncStore = await startSync()

    const outcome = await useRecurringStore().confirmPending('srv-pending', { amount: 910 })
    expect(outcome.accepted).toBe(true)
    await vi.waitFor(
      async () => {
        expect(await readCommands()).toHaveLength(1)
      },
      { timeout: 5000, interval: 20 },
    )

    await syncStore.init(otherUser)
    expect(syncStore.intents).toHaveLength(0)
    expect(syncStore.pendingCount).toBe(0)

    // The previous user's work is still isolated in its own database.
    const previous = await openStorage(USER_ID)
    try {
      expect(await listDurableIntents(previous)).toHaveLength(1)
    } finally {
      previous.close()
    }
    await syncStore.logout({ discardPending: true })
    activeStore = null
    await wipeIdbCache(otherUser)
    await wipeOutbox(otherUser)
  })

  it('marca fallida una confirmación cuyo payload ya no se puede leer, en vez de saltarla siempre', async () => {
    setupState([expensePending()])
    const syncStore = await startSync()

    await syncStore.runEffect(
      syncStore.acceptIntentEffect({
        id: 'pendingConfirmation:srv-pending',
        kind: 'pendingConfirmation',
        ownerUserId: USER_ID,
        targetIds: ['srv-pending'],
        payload: { basura: 1 },
        steps: ['confirm'],
      }),
    )

    await syncStore.runEffect(resumePendingConfirmations())

    expect(syncStore.intents[0].intent.failure).toBe('No se pudo leer el cambio guardado.')
    expect(syncStore.intents[0].intent.state).toBe('failed')
  })
})

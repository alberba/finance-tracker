import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/scripts/demo-mode', () => ({ isDemoMode: vi.fn(() => false) }))

import { enqueue, openStorage, wipeIdbCache, wipeOutbox } from '../../helpers/client-storage'
import { createTestPinia } from '../../helpers/pinia'
import { useBitvavoImport } from '../../../src/composables/useBitvavoImport'
import { useSyncStore } from '../../../src/stores/sync'

const USER_ID = 'user-bitvavo-confirm-flush'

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

const CONNECTION = {
  id: 'connection-1',
  provider: 'bitvavo',
  accountId: 'account-1',
  settings: { startDate: '2019-01-01', timeZone: 'Europe/Madrid' },
  cursor: null,
  lastAttemptAt: null,
  lastAttemptStatus: null,
  lastError: null,
  lastSuccessAt: null,
  lastCounts: null,
  needsAttention: false,
  imported: false,
  skipped: [],
}

const PREVIEW = {
  id: 'preview-1',
  connectionId: 'connection-1',
  connectionVersion: 1,
  provider: 'bitvavo',
  accountId: 'account-1',
  from: 0,
  to: 1,
  operations: [
    {
      externalId: 'ext-occurrence',
      executedAt: '2020-01-01T00:00:00.000Z',
      timeZone: 'Europe/Madrid',
      side: 'buy',
      instrumentId: null,
      symbol: 'BTC',
      quantity: '1',
      unitPrice: '10',
      fee: '0',
      amount: '10',
      currency: 'EUR',
      compatibility: 'compatible',
      compatibilityReason: null,
      candidates: [
        { id: 'occ-1', description: 'Compra BTC', date: '2020-01-01', kind: 'recurringOccurrence' },
      ],
      alreadyImported: false,
    },
    {
      externalId: 'ext-manual',
      executedAt: '2020-01-02T00:00:00.000Z',
      timeZone: 'Europe/Madrid',
      side: 'buy',
      instrumentId: null,
      symbol: 'BTC',
      quantity: '1',
      unitPrice: '10',
      fee: '0',
      amount: '10',
      currency: 'EUR',
      compatibility: 'compatible',
      compatibilityReason: null,
      candidates: [
        {
          id: 'tx-manual',
          description: 'Compra manual',
          date: '2020-01-02',
          kind: 'manualMovement',
        },
      ],
      alreadyImported: false,
    },
  ],
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('useBitvavoImport — confirmación tras el flush local (#663)', () => {
  let calls: string[]
  let confirmedBody: unknown
  let syncedCommands: Array<Record<string, unknown>>
  let fetchMock: ReturnType<typeof vi.fn>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only store handle, closed in afterEach
  let activeStore: any = null

  beforeEach(async () => {
    calls = []
    confirmedBody = undefined
    syncedCommands = []
    vi.stubGlobal('navigator', { onLine: true })
    setActivePinia(createTestPinia())
    await wipeOutbox(USER_ID)
    await wipeIdbCache(USER_ID)
    fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/bootstrap') {
        calls.push('bootstrap')
        return json(EMPTY_BOOTSTRAP)
      }
      if (url.startsWith('/api/changes')) {
        calls.push('changes')
        return json({ revision: 0, changes: [] })
      }
      if (url === '/api/sync') {
        calls.push('sync-page')
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          commands: Array<Record<string, unknown>>
        }
        syncedCommands.push(...body.commands)
        return json({
          results: body.commands.map((command) => ({
            commandId: command.commandId,
            status: 'noop',
          })),
          revision: 0,
          halted: false,
        })
      }
      if (url === '/api/integrations/bitvavo') {
        if (method === 'GET') {
          calls.push('bitvavo:get')
          return json({
            configured: true,
            destinations: [],
            instruments: [],
            connection: CONNECTION,
          })
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string }
        calls.push(`bitvavo:${body.action}`)
        if (body.action === 'preview') return json(PREVIEW)
        if (body.action === 'confirm') {
          confirmedBody = body
          return json({
            imported: 2,
            counts: { created: 2, updated: 0, unchanged: 0, skipped: 0 },
          })
        }
      }
      throw new Error(`unexpected fetch ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(async () => {
    if (activeStore) {
      await activeStore.logout({ discardPending: true })
      activeStore = null
    }
    vi.unstubAllGlobals()
    await wipeOutbox(USER_ID)
    await wipeIdbCache(USER_ID)
  })

  it('flushes queued local movements before confirming, sends common resolutions and refreshes state', async () => {
    const sync = useSyncStore()
    await sync.init(USER_ID)
    activeStore = sync
    const bitvavo = useBitvavoImport()
    await bitvavo.load()
    await bitvavo.generatePreview()
    bitvavo.resolutions['ext-occurrence'] = 'occ-1'
    bitvavo.resolutions['ext-manual'] = 'tx-manual'

    const storage = await openStorage(USER_ID)
    try {
      await enqueue(storage, {
        action: 'create',
        entityType: 'transaction',
        data: {
          id: 'local-movement',
          accountId: 'account-1',
          type: 'expense',
          date: '2020-01-03',
          amount: -5,
          currency: 'EUR',
        },
      })
    } finally {
      storage.close()
    }
    calls = []
    await bitvavo.confirm()

    expect(bitvavo.error.value).toBe('')
    expect(bitvavo.notice.value).toContain('2 movimientos importados')
    expect(bitvavo.preview.value).toBeNull()
    expect(syncedCommands).toEqual([
      expect.objectContaining({
        action: 'create',
        entityType: 'transaction',
        data: expect.objectContaining({ id: 'local-movement' }),
      }),
    ])
    expect(calls.indexOf('sync-page')).toBeGreaterThanOrEqual(0)
    expect(calls.indexOf('bitvavo:confirm')).toBeGreaterThan(calls.indexOf('sync-page'))
    expect(calls.indexOf('bootstrap')).toBeGreaterThan(calls.indexOf('bitvavo:confirm'))
    expect(calls.lastIndexOf('bitvavo:get')).toBeGreaterThan(calls.indexOf('bitvavo:confirm'))
    expect(confirmedBody).toMatchObject({
      action: 'confirm',
      previewId: 'preview-1',
      resolutions: expect.arrayContaining([
        { externalId: 'ext-manual', transactionId: 'tx-manual' },
        { externalId: 'ext-occurrence', occurrenceId: 'occ-1' },
      ]),
    })
    expect((confirmedBody as { resolutions: unknown[] }).resolutions).toHaveLength(2)
  })
})

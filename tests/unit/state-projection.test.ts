import { describe, expect, it } from 'vitest'

import { buildInvestmentToday } from '../../src/domain/investment/positions'
import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import { accountsOfKind } from '../../src/lib/accounts'
import { projectSyncState, type SyncBootstrap } from '../../src/lib/client/state-projection'

function bootstrap(): SyncBootstrap {
  return {
    revision: 7,
    settings: { currency: 'USD' },
    accounts: [
      {
        id: 'server-account',
        name: 'Cuenta',
        kind: 'cash',
        openingBalance: 250,
      },
    ],
    categories: [
      {
        id: 'server-category',
        name: 'Nómina',
        kind: 'income',
        sortOrder: 0,
      },
    ],
    transactions: [
      {
        id: 'server-transaction',
        accountId: 'server-account',
        categoryId: 'server-category',
        destinationAccountId: null,
        type: 'income',
        date: '2026-01-10',
        description: 'Nómina',
        amount: 1500,
        currency: 'EUR',
        time: null,
        declared: false,
        accountingMonth: null,
      },
    ],
    subscriptions: [],
    recurringRules: [],
    pendingMovements: [],
    budgetEntries: [],
    goals: [],
    wealthSnapshots: [],
    contributions: [],
    userInstruments: [],
    stockeventsSymbolMappings: [],
    stockeventsCashSyncEntries: [],
    integrationConnections: [],
    providerOperations: [],
    movementLinks: [],
  }
}

describe('projectSyncState', () => {
  it('accounts and transactions keep the server id; other entities keep their current model', () => {
    const state = projectSyncState(bootstrap())

    expect(state.currency).toBe('USD')
    expect(state.accounts).toEqual([
      { id: 'server-account', kind: 'cash', name: 'Cuenta', openingBalance: 250 },
    ])
    expect(state.categories).toEqual([
      expect.objectContaining({ id: 'server-category', kind: 'income', name: 'Nómina' }),
    ])
    expect(state.transactions).toEqual([
      expect.objectContaining({
        id: 'server-transaction',
        accountId: 'server-account',
        categoryId: 'server-category',
        month: 1,
      }),
    ])
  })

  it('marks an archived investment account but keeps it, so its history still resolves', () => {
    const b = bootstrap()
    b.accounts.push(
      {
        id: 'server-etf',
        name: 'ETF',
        kind: 'investment',
        openingBalance: 0,
        archived: true,
      },
      {
        id: 'server-tr',
        name: 'Trade Republic',
        kind: 'investment',
        openingBalance: 0,
      },
    )

    const state = projectSyncState(b)

    expect(accountsOfKind(state.accounts, 'investment')).toEqual([
      { id: 'server-etf', kind: 'investment', name: 'ETF', openingBalance: 0, archived: true },
      { id: 'server-tr', kind: 'investment', name: 'Trade Republic', openingBalance: 0 },
    ])
  })

  it('keeps every year’s snapshots in one collection by id, balances per account (#610)', () => {
    const data = bootstrap()
    data.wealthSnapshots = [2026, 2025].map((year) => ({
      id: `snapshot-${year}`,
      year,
      month: 1,
      balances: [{ accountId: 'server-account', balance: year }],
    }))

    const state = projectSyncState(data, 2026)

    expect(state.wealthSnapshots).toEqual([
      { id: 'snapshot-2025', year: 2025, month: 1, balances: { 'server-account': 2025 } },
      { id: 'snapshot-2026', year: 2026, month: 1, balances: { 'server-account': 2026 } },
    ])
    expect('historicalSnapshots' in state).toBe(false)
  })

  it('hands the UI a normalized state: currency cleaned and only the stored goals, by id (#612)', () => {
    const b = bootstrap()
    b.settings = { currency: 'usd' }
    b.goals = [
      {
        id: 'goal-short',
        key: 'short',
        categoryId: null,
        name: 'Mi objetivo',
        targetYear: 2027,
        targetMonth: null,
        monthlyAmount: null,
        targetAmount: 5000,
      },
    ]

    const state = projectSyncState(b, 2026)

    expect(state.currency).toBe('USD')
    // No slot is invented: a goal the server does not store does not exist (#612).
    expect(state.goals).toEqual([
      {
        id: 'goal-short',
        key: 'short',
        categoryId: null,
        name: 'Mi objetivo',
        targetYear: 2027,
        targetAmount: 5000,
      },
    ])
    expect('savingGoals' in state).toBe(false)
  })

  it('keeps contributions by the server id, allocations included (#612)', () => {
    const b = bootstrap()
    b.contributions = [
      {
        id: 'contrib-server',
        date: '2026-01-31',
        amount: 300,
        portfolioDate: '2026-01-31',
        portfolioValue: 15000,
        flow: 300,
        allocations: [{ accountId: 'server-account', amount: 300 }],
      },
    ]

    const state = projectSyncState(b, 2026)

    expect(state.contributions).toEqual([
      expect.objectContaining({
        id: 'contrib-server',
        flowAllocations: [{ accountId: 'server-account', amount: 300 }],
        flowSource: 'allocations',
      }),
    ])
  })

  it('does not accept an impossible calendar date as a subscription start', () => {
    const b = bootstrap()
    b.subscriptions = [
      {
        id: 'sub-1',
        name: 'Streaming',
        amount: 10,
        accountId: 'server-account',
        categoryId: 'server-category',
        frequency: 'monthly',
        active: true,
        // 30 de febrero no existe: la única validación ISO (utils) lo rechaza
        // y la proyección cae a la fecha de creación, como con cualquier
        // valor que no sea una fecha.
        startDate: '2026-02-30',
        createdAt: '2026-01-15T10:00:00.000Z',
        nextChargeDate: '2026-03-01',
      },
    ]

    const state = projectSyncState(b, 2026)

    expect(state.subscriptions).toEqual([
      expect.objectContaining({
        id: 'sub-1',
        startDate: '2026-01-15',
        nextChargeDate: '2026-03-01',
      }),
    ])
  })

  it('counts a movement in its persisted accounting month, else in the month of its date', () => {
    const b = bootstrap()
    b.transactions[0] = { ...b.transactions[0], date: '2026-01-31', accountingMonth: 2 }

    expect(projectSyncState(b).transactions[0].month).toBe(2)
    b.transactions[0] = { ...b.transactions[0], accountingMonth: null }
    expect(projectSyncState(b).transactions[0].month).toBe(1)
  })

  it('projects pending movements including investment operation fields and investment accounts', () => {
    const b = bootstrap()
    b.accounts.push({
      id: 'server-asset',
      name: 'Broker',
      kind: 'investment',
      openingBalance: 0,
    })
    b.categories.push({
      id: 'server-inv-cat',
      name: 'Acciones',
      kind: 'investment',
      sortOrder: 0,
    })
    b.recurringRules.push({
      id: 'server-rule',
      description: 'Regla',
      type: 'investment',
      accountId: 'server-asset',
      destinationAccountId: null,
      categoryId: null,
      amount: 500,
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-01-01',
      endDate: null,
      active: true,
      lastExecutionDate: null,
      nextOccurrenceDate: null,
      instrumentId: 'catalog-aapl',
    })
    b.pendingMovements = [
      {
        id: 'server-pm-inv',
        occurrenceKey: 'server-rule:2026-02-15',
        ruleId: 'server-rule',
        occurrenceDate: '2026-02-15',
        accountingMonth: null,
        accountId: 'server-asset',
        destinationAccountId: null,
        categoryId: 'server-inv-cat',
        type: 'investment',
        description: '',
        transactionId: null,
        createdAt: '',
        updatedAt: '',
        amount: 500,
        instrumentId: 'catalog-aapl',
        side: 'buy',
        units: 3,
        unitPrice: 166.66,
        fee: 0.02,
        time: '14:30',
        status: 'pending',
      },
    ]

    const state = projectSyncState(b)
    // Rules and pendings keep the server's own ids (#613), and the occurrence
    // key is built from the rule's server id like the domain generator does.
    expect(state.recurringRules).toEqual([expect.objectContaining({ id: 'server-rule' })])
    expect(state.pendingMovements).toHaveLength(1)
    expect(state.pendingMovements[0]).toEqual(
      expect.objectContaining({
        id: 'server-pm-inv',
        occurrenceKey: 'server-rule:2026-02-15',
        ruleId: 'server-rule',
        type: 'investment',
        accountId: 'server-asset',
        categoryId: 'server-inv-cat',
        instrumentId: 'catalog-aapl',
        side: 'buy',
        units: 3,
        unitPrice: 166.66,
        fee: 0.02,
        time: '14:30',
        status: 'pending',
      }),
    )
  })

  it('projects a catalog instrument without quote config by its server id, quotes included (#613)', () => {
    const b = bootstrap()
    b.userInstruments = [
      {
        id: 'tracking-1',
        instrumentId: 'catalog-1',
        symbol: null,
        market: null,
        type: null,
        currency: null,
        provider: null,
        quoteSymbol: null,
      },
    ]
    b.instruments = [
      {
        id: 'catalog-1',
        symbol: 'VUSA',
        type: 'etf',
        market: 'XETRA',
        currency: 'EUR',
        provider: 'yahoo',
        userInstrument: { id: 'tracking-1' },
        quotes: [
          { id: 'quote-1', price: 42.5, currency: 'EUR', quotedAt: '2026-01-10T10:00:00.000Z' },
        ],
      },
    ]
    b.transactions[0] = {
      ...b.transactions[0],
      type: 'investment',
      instrumentId: 'catalog-1',
      side: 'buy',
      units: 2,
      unitPrice: 40,
      fee: 0,
    }

    const state = projectSyncState(b)

    // The row's dormant alias no longer projects (ADR-0012).
    expect(state.instruments).toEqual([
      expect.objectContaining({
        id: 'catalog-1',
        symbol: 'VUSA',
      }),
    ])
    expect(state.instruments[0]).not.toHaveProperty('investmentAssetId')
    expect(state.quotes['catalog-1']).toEqual(
      expect.objectContaining({ instrumentId: 'catalog-1', price: 42.5 }),
    )
    expect(state.quotes['local-catalog']).toBeUndefined()
    expect(state.transactions[0].instrumentId).toBe('catalog-1')
  })

  it('projects generic provider provenance from the movement link (#659)', () => {
    const b = bootstrap()
    b.providerOperations = [
      {
        id: 'operation-1',
        connectionId: 'connection-1',
        provider: 'broker-x',
        externalId: 'ext-1',
        executedAt: '2026-01-10T09:00:00.000Z',
        timeZone: 'Europe/Madrid',
        side: 'buy',
        instrumentId: null,
        symbol: 'ABC',
        quantity: '2.5',
        unitPrice: '12.34',
        fee: '0.5',
        amount: '31.35',
        currency: 'EUR',
        compatibility: 'compatible',
        compatibilityReason: null,
        version: 1,
      },
    ]
    b.movementLinks = [
      {
        id: 'link-1',
        provider: 'broker-x',
        connectionId: 'connection-1',
        providerOperationId: 'operation-1',
        transactionId: 'server-transaction',
        role: 'origin',
        reason: 'Enlace automático',
        confidence: 'high',
        linkedAt: '2026-01-10T10:00:00.000Z',
        version: 1,
      },
    ]

    const state = projectSyncState(b)

    expect(state.transactions[0].provenance).toEqual({
      provider: 'broker-x',
      connectionId: 'connection-1',
      providerOperationId: 'operation-1',
      externalId: 'ext-1',
      role: 'origin',
      reason: 'Enlace automático',
      confidence: 'high',
      linkedAt: '2026-01-10T10:00:00.000Z',
      compatibility: 'compatible',
      recurring: false,
    })
  })

  it('marks recurring provenance from a confirmed occurrence even without a provider link (#659)', () => {
    const b = bootstrap()
    const pending = {
      id: 'pending-1',
      occurrenceKey: 'rule-1:2026-01-10',
      ruleId: 'rule-1',
      occurrenceDate: '2026-01-10',
      accountingMonth: null,
      accountId: 'server-account',
      destinationAccountId: null,
      categoryId: null,
      type: 'expense' as const,
      description: '',
      transactionId: 'server-transaction',
      createdAt: '',
      updatedAt: '',
      amount: 100,
      status: 'pending' as const,
    }
    b.pendingMovements = [pending]

    expect(projectSyncState(b).transactions[0].provenance).toBeUndefined()
    expect(projectSyncState(b).transactions[0].occurrenceId).toBeUndefined()
    b.pendingMovements = [{ ...pending, status: 'confirmed' as const }]
    const state = projectSyncState(b)
    expect(state.transactions[0].provenance).toEqual({ recurring: true })
    // El Movimiento conoce su ocurrencia (#656).
    expect(state.transactions[0].occurrenceId).toBe('pending-1')
  })
})

describe('la cartera de la TWR, desde lo que guarda el servidor', () => {
  /** 10.000 € en «ING» y 10 títulos comprados a 100 € desde ella, que hoy cotizan a 120 €. */
  function twrToday(marked: string[]) {
    const data = bootstrap()
    data.settings = { currency: 'EUR' }
    data.accounts = [
      { id: 'ing', name: 'ING', kind: 'cash', openingBalance: 10000 },
      { id: 'fund', name: 'Fondos', kind: 'investment', openingBalance: 0 },
    ]
    data.twrLiquidityAccounts = marked.map((accountId) => ({ accountId }))
    data.transactions = [
      {
        ...data.transactions[0],
        id: 'buy',
        type: 'investment',
        accountId: 'ing',
        destinationAccountId: 'fund',
        categoryId: null,
        date: '2026-01-10',
        amount: 1000,
        side: 'buy',
        units: 10,
        unitPrice: 100,
        instrumentId: 'vwce',
      },
    ]
    const state = projectSyncState(data, 2026)
    state.instruments = [
      {
        id: 'vwce',
        type: 'etf',
        symbol: 'VWCE',
        market: 'XETRA',
        currency: 'EUR',
        provider: 'yahoo',
        active: true,
      },
    ]
    state.quotes = {
      vwce: {
        instrumentId: 'vwce',
        price: 120,
        currency: 'EUR',
        timestamp: '2026-03-20T10:00:00Z',
        fetchedAt: '2026-03-20T10:00:00Z',
        dataType: 'unknown',
        source: 'yahoo',
        status: 'fresh',
        isStale: false,
        previousClose: null,
        changePercent: null,
      },
    }
    const today = buildInvestmentToday(state, { date: '2026-03-20' })
    return buildInvestmentDashboardViewModel(state, 3, 'twr', today)
  }

  it('una cuenta «ING» sin marcar no entra en la cartera por su nombre', () => {
    const vm = twrToday([])
    expect(vm.portfolioValue).toBe(1200)
    expect(vm.displayReturn).toBeCloseTo(20, 6)
  })

  it('una cuenta marcada como liquidez entra en la cartera con su saldo', () => {
    const vm = twrToday(['ing'])
    expect(vm.portfolioValue).toBe(10200)
    expect(vm.displayReturn).toBeCloseTo(2, 6)
  })
})

import { ALL_MONTHS, monthFromDate, type Month } from '../lib/month'
import type {
  Account,
  Contribution,
  State,
  Subscription,
  Transaction,
  WealthSnapshot,
} from '../scripts/types'
import { round2 } from '../lib/number'

/**
 * Datos sintéticos para el modo demo. Se generan de forma determinista
 * (PRNG con semilla fija) y relativos a la fecha actual, para que la demo
 * siempre muestre un año en curso con movimientos verosímiles sin exponer
 * ningún dato real. Se importa tanto en el servidor (siembra del namespace
 * `demo` en la base) como en el cliente (seed base cuando el modo demo está activo).
 */

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function iso(year: number, month: Month, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

function toISODate(date: Date): string {
  return iso(date.getFullYear(), monthFromDate(date), date.getDate())
}

export function buildDemoSeed(now: Date = new Date()): State {
  const random = mulberry32(20260101)
  const year = now.getFullYear()
  const currentMonth = now.getMonth()
  const today = toISODate(now)
  const generatedAt = now.toISOString()

  const between = (min: number, max: number): number => round2(min + random() * (max - min))

  const accounts: Account[] = [
    { id: 'cuenta-corriente', kind: 'cash', name: 'Cuenta Corriente', openingBalance: 1850.75 },
    { id: 'cuenta-ahorro', kind: 'cash', name: 'Cuenta Ahorro', openingBalance: 9500 },
    { id: 'efectivo', kind: 'cash', name: 'Efectivo', openingBalance: 120 },
    {
      id: 'fondos-indexados',
      kind: 'investment',
      name: 'Fondos Indexados',
      openingBalance: 14200,
    },
    { id: 'criptomonedas', kind: 'investment', name: 'Criptomonedas', openingBalance: 1650 },
    { id: 'prestamo-coche', kind: 'liability', name: 'Préstamo Coche', openingBalance: 5400 },
  ]

  const transactions: Transaction[] = []
  let txCounter = 0
  const pushTx = (tx: Omit<Transaction, 'id'>): void => {
    txCounter += 1
    if (tx.date > today) {
      return
    }
    transactions.push({ id: `demo-tx-${String(txCounter).padStart(3, '0')}`, ...tx })
  }

  const groceryStores = ['Supermercado Norte', 'Mercado Central', 'Hiper Ahorro']
  const leisureItems = ['Cena con amigos', 'Cine', 'Concierto', 'Escapada fin de semana', 'Libros']

  // Apertura (#622): lo que ya se tenía antes del año de la demo.
  pushTx({
    date: iso(year - 1, ALL_MONTHS[0], 15),
    month: ALL_MONTHS[0],
    type: 'investment',
    accountId: 'fondos-indexados',
    destinationAccountId: 'fondos-indexados',
    categoryId: 'demo-category-investment-1',
    description: 'Apertura SWDA',
    amount: 0,
    symbol: 'SWDA',
    instrumentId: 'fondo-msci-world',
    side: 'opening',
    unitPrice: 92,
    units: 152.4,
  })
  pushTx({
    date: iso(year - 1, ALL_MONTHS[1], 15),
    month: ALL_MONTHS[1],
    type: 'investment',
    accountId: 'criptomonedas',
    destinationAccountId: 'criptomonedas',
    categoryId: 'demo-category-investment-2',
    description: 'Apertura BTC',
    amount: 0,
    symbol: 'BTC',
    instrumentId: 'btc',
    side: 'opening',
    unitPrice: 56000,
    units: 0.026,
  })

  for (let slot = 0; slot <= currentMonth; slot += 1) {
    const month = ALL_MONTHS[slot]
    pushTx({
      date: iso(year, month, 1),
      month,
      type: 'income',
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-income-1',
      description: 'Nómina mensual',
      amount: 2350,
    })
    pushTx({
      date: iso(year, month, 2),
      month,
      type: 'expense',
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-1',
      description: 'Alquiler',
      amount: 875,
    })
    pushTx({
      date: iso(year, month, 5),
      month,
      type: 'expense',
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-3',
      description: 'Abono transporte',
      amount: 42.5,
    })
    pushTx({
      date: iso(year, month, 6),
      month,
      type: 'expense',
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-1',
      description: 'Cuota préstamo coche',
      amount: 185,
    })

    for (let i = 0; i < 4; i += 1) {
      pushTx({
        date: iso(year, month, 4 + i * 7),
        month,
        type: 'expense',
        accountId: 'cuenta-corriente',
        categoryId: 'demo-category-expense-2',
        description: groceryStores[Math.floor(random() * groceryStores.length)],
        amount: between(38, 96),
      })
    }

    for (let i = 0; i < 2; i += 1) {
      pushTx({
        date: iso(year, month, 9 + i * 9),
        month,
        type: 'expense',
        accountId: 'cuenta-corriente',
        categoryId: 'demo-category-expense-4',
        description: leisureItems[Math.floor(random() * leisureItems.length)],
        amount: between(14, 62),
      })
    }

    if (slot % 3 === 1) {
      pushTx({
        date: iso(year, month, 17),
        month,
        type: 'expense',
        accountId: 'cuenta-corriente',
        categoryId: 'demo-category-expense-6',
        description: 'Farmacia',
        amount: between(12, 34),
      })
    }

    pushTx({
      date: iso(year, month, 3),
      month,
      type: 'investment',
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-investment-1',
      description: 'Aportación mensual fondo indexado',
      destinationAccountId: 'fondos-indexados',
      amount: 300,
      symbol: 'SWDA',
      instrumentId: 'fondo-msci-world',
      side: 'buy',
      unitPrice: round2(92 + slot * 0.8 + random() * 2),
      units: round2(300 / (92 + slot * 0.8)),
      declared: true,
    })

    if (slot % 2 === 0) {
      const btcPrice = round2(56000 + slot * 450)
      pushTx({
        date: iso(year, month, 15),
        month,
        type: 'investment',
        accountId: 'cuenta-corriente',
        categoryId: 'demo-category-investment-2',
        description: 'Compra periódica BTC',
        destinationAccountId: 'criptomonedas',
        amount: 50,
        symbol: 'BTC',
        instrumentId: 'btc',
        side: 'buy',
        unitPrice: btcPrice,
        units: Math.round((50 / btcPrice) * 1e8) / 1e8,
        declared: true,
      })
    }

    // Criptomonedas holds two instruments: ETH is bought on the other months.
    if (slot % 2 === 1) {
      const ethPrice = round2(2700 + slot * 40)
      pushTx({
        date: iso(year, month, 16),
        month,
        type: 'investment',
        accountId: 'cuenta-corriente',
        categoryId: 'demo-category-investment-2',
        description: 'Compra periódica ETH',
        destinationAccountId: 'criptomonedas',
        amount: 30,
        symbol: 'ETH',
        instrumentId: 'eth',
        side: 'buy',
        unitPrice: ethPrice,
        units: Math.round((30 / ethPrice) * 1e8) / 1e8,
        declared: true,
      })
    }
  }

  pushTx({
    date: iso(year, ALL_MONTHS[Math.min(4, currentMonth)], 22),
    month: ALL_MONTHS[Math.min(4, currentMonth)],
    type: 'income',
    accountId: 'cuenta-corriente',
    categoryId: 'demo-category-income-2',
    description: 'Venta segunda mano',
    amount: 140,
  })

  const wealthSnapshots: WealthSnapshot[] = []
  for (let slot = 0; slot < currentMonth; slot += 1) {
    const month = ALL_MONTHS[slot]
    wealthSnapshots.push({
      id: `demo-snapshot-${month}`,
      year,
      month,
      balances: {
        'cuenta-corriente': round2(1850 + month * 130 + between(-60, 60)),
        'cuenta-ahorro': round2(9500 + month * 150),
        efectivo: round2(120 - slot * 4),
        'fondos-indexados': round2(14200 + month * 340 + between(-120, 180)),
        criptomonedas: round2(1650 + between(-140, 190)),
        'prestamo-coche': round2(Math.max(0, 5400 - month * 185)),
      },
    })
  }

  const contributions: Contribution[] = []
  for (let slot = 0; slot <= currentMonth; slot += 1) {
    const month = ALL_MONTHS[slot]
    const date = iso(year, month, 3)
    if (date > today) {
      break
    }
    contributions.push({
      id: `demo-contrib-${String(month).padStart(2, '0')}`,
      date,
      amount: 300,
      portfolioDate: date,
      portfolioValue: round2(15850 + slot * 345 + between(-110, 160)),
      flow: 300,
      flowAllocations: [{ accountId: 'cuenta-corriente', amount: 300 }],
      flowSource: 'allocations',
      warnings: [],
    })
  }

  const subscriptions: Subscription[] = [
    {
      id: 'demo-sub-streaming',
      name: 'Streaming Video',
      amount: 13.99,
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-5',
      frequency: 'monthly',
      startDate: iso(year, 1, 8),
      nextChargeDate: toISODate(addDays(now, 8)),
      active: true,
    },
    {
      id: 'demo-sub-musica',
      name: 'Streaming Música',
      amount: 11.99,
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-5',
      frequency: 'monthly',
      startDate: iso(year, 1, 15),
      nextChargeDate: toISODate(addDays(now, 15)),
      active: true,
    },
    {
      id: 'demo-sub-gimnasio',
      name: 'Gimnasio',
      amount: 34.9,
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-5',
      frequency: 'monthly',
      startDate: iso(year, 1, 20),
      nextChargeDate: toISODate(addDays(now, 20)),
      active: true,
    },
  ]

  const budgetCellsOf = (categoryId: string, value: number) =>
    ALL_MONTHS.map((month) => ({ categoryId, year, month, amount: value }))

  const nextMonthFirst = toISODate(new Date(year, currentMonth + 1, 1))
  // El día 1 del mes la "última ejecución" del alquiler (día 2) aún no ocurrió.
  const rentExecuted = now.getDate() >= 2
  const rentLastExecution = rentExecuted
    ? toISODate(new Date(year, currentMonth, 2))
    : toISODate(new Date(year, currentMonth - 1, 2))
  const rentNextOccurrence = rentExecuted
    ? toISODate(new Date(year, currentMonth + 1, 2))
    : toISODate(new Date(year, currentMonth, 2))

  return {
    dashboardLayout: null,
    investmentGrouping: 'account',
    onboardingPresented: false,
    onboardingDismissed: false,
    onboardingCompleted: false,
    onboardingStep: 0,
    tourDesktopSeen: false,
    tourMobileSeen: false,
    theme: null,
    year,
    currency: 'EUR',
    // The bank accounts are not a broker's cash: marking them as TWR liquidity
    // would add them to the portfolio at each month's close but not to the
    // contributions of the 3rd, and the TWR would swing every month.
    twrLiquidityAccountIds: [],
    accounts,
    categories: [
      { id: 'demo-category-income-1', kind: 'income', name: 'Nómina', sortOrder: 0 },
      { id: 'demo-category-income-2', kind: 'income', name: 'Extra', sortOrder: 1 },
      { id: 'demo-category-income-3', kind: 'income', name: 'Intereses', sortOrder: 2 },
      { id: 'demo-category-expense-1', kind: 'expense', name: 'Vivienda', sortOrder: 0 },
      { id: 'demo-category-expense-2', kind: 'expense', name: 'Comida', sortOrder: 1 },
      { id: 'demo-category-expense-3', kind: 'expense', name: 'Transporte', sortOrder: 2 },
      { id: 'demo-category-expense-4', kind: 'expense', name: 'Ocio', sortOrder: 3 },
      { id: 'demo-category-expense-5', kind: 'expense', name: 'Suscripciones', sortOrder: 4 },
      { id: 'demo-category-expense-6', kind: 'expense', name: 'Salud', sortOrder: 5 },
      { id: 'demo-category-expense-7', kind: 'expense', name: 'Otros', sortOrder: 6 },
      { id: 'demo-category-saving-1', kind: 'saving', name: 'Fondo de emergencia', sortOrder: 0 },
      {
        id: 'demo-category-investment-1',
        kind: 'investment',
        name: 'Fondos Indexados',
        sortOrder: 0,
      },
      { id: 'demo-category-investment-2', kind: 'investment', name: 'Criptomonedas', sortOrder: 1 },
    ],
    transactions,
    subscriptions,
    wealthSnapshots,
    budgetCells: [
      ...budgetCellsOf('demo-category-income-1', 2350),
      ...budgetCellsOf('demo-category-income-2', 50),
      ...budgetCellsOf('demo-category-income-3', 10),
      ...budgetCellsOf('demo-category-expense-1', 1060),
      ...budgetCellsOf('demo-category-expense-2', 320),
      ...budgetCellsOf('demo-category-expense-3', 60),
      ...budgetCellsOf('demo-category-expense-4', 120),
      ...budgetCellsOf('demo-category-expense-5', 65),
      ...budgetCellsOf('demo-category-expense-6', 30),
      ...budgetCellsOf('demo-category-expense-7', 50),
      ...budgetCellsOf('demo-category-investment-1', 300),
      ...budgetCellsOf('demo-category-investment-2', 25),
    ],
    goals: [
      {
        id: 'demo-goal-short',
        key: 'short',
        categoryId: null,
        name: 'Fondo de emergencia',
        targetYear: year,
        targetAmount: 12000,
      },
      {
        id: 'demo-goal-medium',
        key: 'medium',
        categoryId: null,
        name: 'Entrada piso',
        targetYear: year + 3,
        targetAmount: 40000,
      },
      {
        id: 'demo-goal-long',
        key: 'long',
        categoryId: null,
        name: 'Libertad financiera',
        targetYear: year + 10,
        targetAmount: 150000,
      },
      {
        id: 'demo-goal-investmentTotal',
        key: 'investmentTotal',
        categoryId: null,
        name: 'Cartera total',
        targetYear: year + 2,
        targetAmount: 25000,
      },
      {
        id: 'demo-goal-investmentFunds',
        key: 'investmentFunds',
        categoryId: null,
        name: 'Fondos indexados',
        targetYear: year + 2,
        targetAmount: 20000,
      },
      {
        id: 'demo-goal-investmentCrypto',
        key: 'investmentCrypto',
        categoryId: null,
        name: 'Criptomonedas',
        targetYear: year + 2,
        targetAmount: 4000,
      },
    ],
    contributions,
    instruments: [
      {
        id: 'fondo-msci-world',
        type: 'fund',
        symbol: 'SWDA',
        market: 'XLON',
        currency: 'EUR',
        provider: 'yahoo',
        active: true,
      },
      {
        id: 'btc',
        type: 'crypto',
        symbol: 'BTC',
        market: 'cripto',
        currency: 'EUR',
        provider: 'coingecko',
        active: true,
      },
      {
        id: 'eth',
        type: 'crypto',
        symbol: 'ETH',
        market: 'cripto',
        currency: 'EUR',
        provider: 'coingecko',
        active: true,
      },
    ],
    quotes: {
      'fondo-msci-world': {
        instrumentId: 'fondo-msci-world',
        price: round2(92 + currentMonth * 0.8),
        currency: 'EUR',
        timestamp: generatedAt,
        fetchedAt: generatedAt,
        dataType: 'unknown',
        source: 'demo',
        status: 'stale',
        isStale: true,
        previousClose: round2(91.4 + currentMonth * 0.8),
        changePercent: 0.42,
      },
      btc: {
        instrumentId: 'btc',
        price: 61250,
        currency: 'EUR',
        timestamp: generatedAt,
        fetchedAt: generatedAt,
        dataType: 'unknown',
        source: 'demo',
        status: 'stale',
        isStale: true,
        previousClose: 60480,
        changePercent: 1.27,
      },
      eth: {
        instrumentId: 'eth',
        price: 3180,
        currency: 'EUR',
        timestamp: generatedAt,
        fetchedAt: generatedAt,
        dataType: 'unknown',
        source: 'demo',
        status: 'stale',
        isStale: true,
        previousClose: 3141,
        changePercent: 1.24,
      },
    },
    recurringRules: [
      {
        id: 'demo-rule-nomina',
        type: 'income',
        accountId: 'cuenta-corriente',
        categoryId: 'demo-category-income-1',
        description: 'Nómina mensual',
        amount: 2350,
        frequency: 'monthly',
        interval: 1,
        startDate: iso(year, 1, 1),
        endDate: null,
        active: true,
        lastExecutionDate: toISODate(new Date(year, currentMonth, 1)),
        nextOccurrenceDate: nextMonthFirst,
      },
      {
        id: 'demo-rule-alquiler',
        type: 'expense',
        accountId: 'cuenta-corriente',
        categoryId: 'demo-category-expense-1',
        description: 'Alquiler',
        amount: 875,
        frequency: 'monthly',
        interval: 1,
        startDate: iso(year, 1, 2),
        endDate: null,
        active: true,
        lastExecutionDate: rentLastExecution,
        nextOccurrenceDate: rentNextOccurrence,
      },
    ],
    pendingMovements: [],
    stockEvents: {
      enabled: false,
      apiKey: '',
      symbolMappings: [],
      cashMappings: [],
      cashSyncEntries: [],
    },
  }
}

export const FINANCE_TRACKER_DEMO_SEED: State = buildDemoSeed()

export default FINANCE_TRACKER_DEMO_SEED

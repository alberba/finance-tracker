import { ALL_MONTHS, monthFromDate, type Month } from '../lib/month'
import type {
  Account,
  Contribution,
  State,
  Subscription,
  Transaction,
  WealthSnapshot,
} from '../scripts/types'
import { round2, round8 } from '../lib/number'

/**
 * Datos sintéticos para el modo demo: el año de `now` hasta ese día y el
 * anterior entero, deterministas (PRNG con semilla fija) y sin ningún dato
 * real. De aquí sale la plantilla `demo-bootstrap.json`
 * (`scripts/generate-demo-bootstrap.ts`); al cargar la demo,
 * `demoBootstrapAt` la lleva a la fecha de hoy.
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

function toISODate(date: Date): string {
  return iso(date.getFullYear(), monthFromDate(date), date.getDate())
}

export function buildDemoSeed(now: Date = new Date()): State {
  const random = mulberry32(20260101)
  const previousRandom = mulberry32(20250101)
  const year = now.getFullYear()
  const currentMonth = now.getMonth()
  const today = toISODate(now)
  const generatedAt = now.toISOString()

  const betweenWith = (draw: () => number, min: number, max: number): number =>
    round2(min + draw() * (max - min))
  const between = (min: number, max: number): number => betweenWith(random, min, max)

  // Lo que valía cada cuenta al empezar el año anterior, el primero con cierres. En las de
  // inversión, lo que costó su apertura.
  const accounts: Account[] = [
    { id: 'cuenta-corriente', kind: 'cash', name: 'Cuenta Corriente', openingBalance: 290.75 },
    { id: 'cuenta-ahorro', kind: 'cash', name: 'Cuenta Ahorro', openingBalance: 7700 },
    { id: 'efectivo', kind: 'cash', name: 'Efectivo', openingBalance: 168 },
    {
      id: 'fondos-indexados',
      kind: 'investment',
      name: 'Fondos Indexados',
      openingBalance: 9146.4,
    },
    { id: 'criptomonedas', kind: 'investment', name: 'Criptomonedas', openingBalance: 1027.18 },
    { id: 'prestamo-coche', kind: 'liability', name: 'Préstamo Coche', openingBalance: 7620 },
  ]

  const transactions: Transaction[] = []
  // `demo-tx` empieza en 003: la cola local de quien ya usó la demo guarda esos ids.
  const txCounters = { 'demo-tx': 2, 'demo-tx-prev': 0 }
  const pushTx = (tx: Omit<Transaction, 'id'>): void => {
    const prefix = tx.date < iso(year, 1, 1) ? 'demo-tx-prev' : 'demo-tx'
    txCounters[prefix] += 1
    if (tx.date > today) {
      return
    }
    transactions.push({ id: `${prefix}-${String(txCounters[prefix]).padStart(3, '0')}`, ...tx })
  }
  /** A monthly movement with an id of its own, so that the counters above do not shift. */
  const pushMonthlyTx = (
    name: string,
    date: string,
    tx: Omit<Transaction, 'id' | 'date' | 'month'>,
  ): void => {
    if (date > today) return
    const month = Number(date.slice(5, 7)) as Month
    const slot = date < iso(year, 1, 1) ? `prev-${month}` : month
    transactions.push({ id: `demo-${name}-${slot}`, date, month, ...tx })
  }

  const groceryStores = ['Supermercado Norte', 'Mercado Central', 'Hiper Ahorro']
  const leisureItems = ['Cena con amigos', 'Cine', 'Concierto', 'Escapada fin de semana', 'Libros']

  // Apertura (#622): lo que ya se tenía al empezar el año anterior.
  pushTx({
    date: iso(year - 1, ALL_MONTHS[0], 1),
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
    unitPrice: 82.4,
    units: 111,
  })
  pushTx({
    date: iso(year - 1, ALL_MONTHS[0], 1),
    month: ALL_MONTHS[0],
    type: 'investment',
    accountId: 'criptomonedas',
    destinationAccountId: 'criptomonedas',
    categoryId: 'demo-category-investment-2',
    description: 'Apertura BTC',
    amount: 0,
    symbol: 'BTC',
    instrumentId: 'btc',
    side: 'opening',
    unitPrice: 50600,
    units: 0.0203,
  })

  /** Los movimientos de un mes; los precios suben sin saltos de un año al otro. */
  const pushMonth = (txYear: number, slot: number, draw: () => number): void => {
    const month = ALL_MONTHS[slot]
    const priceSlot = slot + (txYear - year) * 12
    pushTx({
      date: iso(txYear, month, 1),
      month,
      type: 'income',
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-income-1',
      description: 'Nómina mensual',
      amount: 2350,
    })
    pushTx({
      date: iso(txYear, month, 2),
      month,
      type: 'expense',
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-1',
      description: 'Alquiler',
      amount: 875,
    })
    pushTx({
      date: iso(txYear, month, 5),
      month,
      type: 'expense',
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-3',
      description: 'Abono transporte',
      amount: 42.5,
    })
    pushTx({
      date: iso(txYear, month, 6),
      month,
      type: 'expense',
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-1',
      description: 'Cuota préstamo coche',
      amount: 185,
    })

    for (let i = 0; i < 4; i += 1) {
      pushTx({
        date: iso(txYear, month, 4 + i * 7),
        month,
        type: 'expense',
        accountId: 'cuenta-corriente',
        categoryId: 'demo-category-expense-2',
        description: groceryStores[Math.floor(draw() * groceryStores.length)],
        amount: betweenWith(draw, 38, 96),
      })
    }

    for (let i = 0; i < 2; i += 1) {
      pushTx({
        date: iso(txYear, month, 9 + i * 9),
        month,
        type: 'expense',
        accountId: 'cuenta-corriente',
        categoryId: 'demo-category-expense-4',
        description: leisureItems[Math.floor(draw() * leisureItems.length)],
        amount: betweenWith(draw, 14, 62),
      })
    }

    if (slot % 3 === 1) {
      pushTx({
        date: iso(txYear, month, 17),
        month,
        type: 'expense',
        accountId: 'cuenta-corriente',
        categoryId: 'demo-category-expense-6',
        description: 'Farmacia',
        amount: betweenWith(draw, 12, 34),
      })
    }

    const fundPrice = round2(92 + priceSlot * 0.8 + draw() * 2)
    pushTx({
      date: iso(txYear, month, 3),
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
      unitPrice: fundPrice,
      units: round8(300 / fundPrice),
      declared: true,
    })

    if (slot % 2 === 0) {
      const btcPrice = round2(56000 + priceSlot * 450)
      pushTx({
        date: iso(txYear, month, 15),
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

    // Criptomonedas holds two instruments: ETH is bought on the other
    // months, since this year.
    if (txYear === year && slot % 2 === 1) {
      const ethPrice = round2(2700 + priceSlot * 40)
      pushTx({
        date: iso(txYear, month, 16),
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

  for (let slot = 0; slot < 12; slot += 1) pushMonth(year - 1, slot, previousRandom)
  for (let slot = 0; slot <= currentMonth; slot += 1) pushMonth(year, slot, random)

  pushTx({
    date: iso(year, ALL_MONTHS[Math.min(4, currentMonth)], 22),
    month: ALL_MONTHS[Math.min(4, currentMonth)],
    type: 'income',
    accountId: 'cuenta-corriente',
    categoryId: 'demo-category-income-2',
    description: 'Venta segunda mano',
    amount: 140,
  })

  const wealthSnapshots: WealthSnapshot[] = ALL_MONTHS.map((month) => {
    // Meses que faltan para el cierre de diciembre, de donde parte el año de la demo.
    const left = 12 - month
    return {
      id: `demo-snapshot-prev-${month}`,
      year: year - 1,
      month,
      balances: {
        'cuenta-corriente': round2(1850 - left * 130 + betweenWith(previousRandom, -60, 60)),
        'cuenta-ahorro': round2(9500 - left * 150),
        efectivo: round2(124 + left * 4),
        'fondos-indexados': round2(14200 - left * 420 + betweenWith(previousRandom, -60, 60)),
        criptomonedas: round2(1650 - left * 45 + betweenWith(previousRandom, -30, 30)),
        'prestamo-coche': round2(5400 + left * 185),
      },
    }
  })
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

  // Solo las de este año: el flujo del anterior sale de sus movimientos.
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

  // What the savings account grows each month in the closes.
  for (const savingYear of [year - 1, year]) {
    for (const month of ALL_MONTHS) {
      pushMonthlyTx('saving', iso(savingYear, month, 2), {
        type: 'saving',
        accountId: 'cuenta-corriente',
        destinationAccountId: 'cuenta-ahorro',
        categoryId: 'demo-category-saving-1',
        description: 'Ahorro mensual',
        amount: 150,
      })
    }
  }

  const nextChargeOn = (day: number): string =>
    toISODate(new Date(year, currentMonth + (now.getDate() < day ? 0 : 1), day))
  const subscriptions: Subscription[] = [
    {
      id: 'demo-sub-streaming',
      name: 'Streaming Video',
      amount: 13.99,
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-5',
      frequency: 'monthly',
      startDate: iso(year - 1, 1, 8),
      nextChargeDate: nextChargeOn(8),
      active: true,
    },
    {
      id: 'demo-sub-musica',
      name: 'Streaming Música',
      amount: 11.99,
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-5',
      frequency: 'monthly',
      startDate: iso(year - 1, 1, 15),
      nextChargeDate: nextChargeOn(15),
      active: true,
    },
    {
      id: 'demo-sub-gimnasio',
      name: 'Gimnasio',
      amount: 34.9,
      accountId: 'cuenta-corriente',
      categoryId: 'demo-category-expense-5',
      frequency: 'monthly',
      startDate: iso(year - 1, 1, 20),
      nextChargeDate: nextChargeOn(20),
      active: true,
    },
  ]

  for (const { id, name, amount, accountId, categoryId, startDate } of subscriptions) {
    for (const chargeYear of [year - 1, year]) {
      for (const month of ALL_MONTHS) {
        const date = iso(chargeYear, month, Number(startDate.slice(8)))
        pushMonthlyTx(id.replace('demo-', ''), date, {
          type: 'expense',
          accountId,
          categoryId,
          description: name,
          amount,
          subscriptionId: id,
          subscriptionChargeDate: date,
        })
      }
    }
  }

  const budgetCellsOf = (categoryId: string, value: number) =>
    ALL_MONTHS.map((month) => ({ categoryId, year, month, amount: value }))

  const budgetCells = [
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
  ]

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
    accounts: accounts.map((account) => ({ ...account, openingYear: year - 1 })),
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
    // El mismo plan los dos años. El del ahorro va al final: el id de cada celda es su
    // posición, y la cola local de quien ya usó la demo guarda esos ids.
    budgetCells: [budgetCells, budgetCellsOf('demo-category-saving-1', 150)].flatMap((cells) => [
      ...cells,
      ...cells.map((cell) => ({ ...cell, year: year - 1 })),
    ]),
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
      {
        id: 'demo-goal-saving-1',
        key: 'saving:demo-goal-saving-1',
        categoryId: 'demo-category-saving-1',
        name: 'Tres meses de gastos',
        targetYear: year + 2,
        targetMonth: 12,
        monthlyAmount: 75,
        targetAmount: 4200,
      },
      {
        id: 'demo-goal-saving-2',
        key: 'saving:demo-goal-saving-2',
        categoryId: 'demo-category-saving-1',
        name: 'Seis meses de gastos',
        monthlyAmount: 75,
        targetAmount: 8400,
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
        startDate: iso(year - 1, 1, 1),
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
        startDate: iso(year - 1, 1, 2),
        endDate: null,
        active: true,
        lastExecutionDate: rentLastExecution,
        nextOccurrenceDate: rentNextOccurrence,
      },
    ],
    pendingMovements: [],
    connectionAttention: [],
    stockEvents: {
      enabled: false,
      apiKey: '',
      symbolMappings: [],
      cashMappings: [],
      cashSyncEntries: [],
    },
  }
}

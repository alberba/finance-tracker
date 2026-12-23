import { accountsOfKind } from '../../lib/accounts'
import { round2, round8 } from '../../lib/number'
import {
  computeInvestmentValue as coreInvestmentValue,
  getLatestSnapshotValue,
  movementBelongsToInvestmentAsset,
  type Entity,
} from '../../lib/finance-core'
import { asMonth, type Month, type MonthOrStart } from '../../lib/month'
import { snapshotsByMonth } from '../../lib/wealth-snapshots'
import type { Instrument, InstrumentType, State, Transaction } from '../../scripts/types'
import { computeInvestedCapitalByAsset, computeInvestmentValue } from './calculations'
import { isTrade } from '../transactions/movement-types'
import { accountingYear } from '../transactions/registry'
import { returnPercent } from './return-percent'
import type { AccountToday, InvestmentToday } from './investment-today'
import { unquotedValues, type AccountMove } from './unquoted-value'
import {
  baseCurrencyOf,
  convertAmount,
  findExchangeRate,
  type ExchangeRate,
  type ExchangeRates,
} from './exchange-rates'
import { currentUnitPrice, quotePrice, type UnitPrice } from './valuation'

// Posiciones (ADR 0011): lo que se tiene de un instrumento en una cuenta de
// inversión. Una cuenta no es un activo y no lleva símbolo; sus posiciones sí.
//
// La clave es (cuenta, instrumento). Este módulo es la base de las vistas por
// cuenta, por instrumento y por tipo: devuelve la lista plana y cada vista
// agrupa o filtra sobre ella. «Cuenta de inversión» es una lectura derivada
// de la colección única de cuentas por su `kind` (#608).

export interface AccountPosition {
  accountId: string
  instrumentId: string
  /** Visible ticker of the instrument. */
  symbol: string
  instrumentType: InstrumentType
  /** Units held at the end of the month, from buys and sells. Always above zero. */
  units: number
  /** Average buy price per unit; null when the position has no buys. */
  averagePrice: number | null
  /** What went in net of sales, from the movements that make the position. */
  invested: number
  /** Units × quote when the instrument has one; otherwise its share of the account's value. */
  value: number
  /** The value comes from a quote. Without it the value is an estimate. */
  priced: boolean
  /** How a price in another currency became `value`; null when it is in the base currency. */
  conversion: PositionConversion | null
  gain: number
  returnPct: number
  /** Share of the value of the account's positions, 0–100. */
  weight: number
  /** ISO date of the latest movement up to the month. */
  lastMovementDate: string
}

/** A position priced in a currency other than the base one. */
export interface PositionConversion {
  currency: string
  /** Units × price, in `currency`. */
  amount: number
  /** The rate applied; null when there is none, and then the value is an estimate. */
  rate: ExchangeRate | null
}

export interface PositionOptions {
  /**
   * Value the accounts as of today, with the instruments' quotes (ADR 0013).
   * Leave it off for a past month: it keeps its closes.
   */
  quotes?: boolean
  fxRates?: ExchangeRates
  /**
   * What one unit of an instrument was worth, in the base currency, by
   * instrument id. It takes the place of the quote, for the instruments it names,
   * so a past month can be valued at its own close.
   */
  unitPrices?: Record<string, number>
  /** Only this account: the others are not computed. */
  accountId?: string
}

/** What an account holds with no instrument: capital and the part of its value that goes with it. */
export interface UninstrumentedHolding {
  accountId: string
  invested: number
  value: number
}

/** Below this many currency units a leftover is rounding dust, not a holding to show. */
const NEGLIGIBLE_AMOUNT = 0.5

interface Holding {
  accountId: string
  instrument: Instrument
  units: number
  boughtUnits: number
  boughtCost: number
  invested: number
  lastMovementDate: string
}

/**
 * The investment account a movement belongs to: its own destination account
 * (#622, ADR 0012) — mandatory on every operation. The rule lives in
 * `movementBelongsToInvestmentAsset`, shared with the account's value.
 */
export function accountOfMovement(state: State, tx: Transaction): string | null {
  const assets = accountsOfKind(state.accounts, 'investment') as Entity[]
  const account = assets.find((asset) => movementBelongsToInvestmentAsset(tx, asset))
  return account?.id ?? null
}

/**
 * The instrument a movement trades: the one it points to (#622). A movement
 * without one forms no position.
 */
export function instrumentOfMovement(state: State, tx: Transaction): Instrument | null {
  if (!tx.instrumentId) return null
  return state.instruments.find((item) => item.id === tx.instrumentId) ?? null
}

/** The instrument whose position a movement moves; null when it has no instrument, side or units. */
function positionInstrument(state: State, tx: Transaction): Instrument | null {
  const units = Number(tx.units)
  if (!tx.side || !Number.isFinite(units) || units <= 0) return null
  return instrumentOfMovement(state, tx)
}

interface AccountMovements {
  holdings: Holding[]
  /** Opening balance plus every investment movement that counts, by account. */
  invested: Map<string, number>
}

/** One pass over the movements that count: what each account holds and what went into it. */
function collectMovements(state: State, counts: (tx: Transaction) => boolean): AccountMovements {
  const invested = new Map<string, number>(
    accountsOfKind(state.accounts, 'investment').map((asset) => [
      asset.id,
      Number(asset.openingBalance || 0),
    ]),
  )
  const owned = state.transactions
    .filter((tx) => isTrade(tx.type) && counts(tx))
    .map((tx) => ({ tx, accountId: accountOfMovement(state, tx) }))
  for (const { tx, accountId } of owned) {
    if (accountId)
      invested.set(accountId, (invested.get(accountId) ?? 0) + (Number(tx.amount) || 0))
  }

  const holdings = new Map<string, Holding>()
  const byDate = owned.toSorted((a, b) => String(a.tx.date).localeCompare(String(b.tx.date)))
  for (const { tx, accountId } of byDate) {
    if (!accountId) continue
    const instrument = positionInstrument(state, tx)
    if (!instrument) continue
    const units = Number(tx.units)
    const key = `${accountId}\u0000${instrument.id}`
    const holding = holdings.get(key) ?? {
      accountId,
      instrument,
      units: 0,
      boughtUnits: 0,
      boughtCost: 0,
      invested: 0,
      lastMovementDate: '',
    }
    holdings.set(key, holding)
    holding.invested += Number(tx.amount) || 0
    holding.lastMovementDate = tx.date
    if (tx.side === 'sell') {
      holding.units -= units
    } else {
      holding.units += units
      holding.boughtUnits += units
      holding.boughtCost += units * Number(tx.unitPrice || 0)
    }
  }
  return {
    holdings: [...holdings.values()].filter((holding) => round8(holding.units) > 0),
    invested,
  }
}

interface AccountBreakdown {
  positions: AccountPosition[]
  other: UninstrumentedHolding
}

interface HoldingPrice {
  /** One unit in the base currency; null without a price or without a rate to convert it. */
  unit: number | null
  conversion: PositionConversion | null
}

function priceInBase(
  price: UnitPrice | null,
  units: number,
  baseCurrency: string,
  fxRates: ExchangeRates | undefined,
): HoldingPrice {
  if (!price) return { unit: null, conversion: null }
  if (price.currency === baseCurrency) return { unit: price.amount, conversion: null }
  const rate = findExchangeRate(price.currency, baseCurrency, fxRates)
  return {
    unit: rate && price.amount * rate.rate,
    conversion: { currency: price.currency, amount: round2(units * price.amount), rate },
  }
}

function toPosition(
  holding: Holding,
  { value, priced, conversion }: Pick<AccountPosition, 'value' | 'priced' | 'conversion'>,
): AccountPosition {
  const gain = round2(value - holding.invested)
  return {
    accountId: holding.accountId,
    instrumentId: holding.instrument.id,
    symbol: holding.instrument.symbol,
    instrumentType: holding.instrument.type,
    units: round8(holding.units),
    averagePrice: holding.boughtUnits > 0 ? holding.boughtCost / holding.boughtUnits : null,
    invested: round2(holding.invested),
    value: round2(value),
    priced,
    conversion,
    gain,
    returnPct: returnPercent(gain, holding.invested),
    weight: 0,
    lastMovementDate: holding.lastMovementDate,
  }
}

/** An account's positions by value, each with its share of them. */
function weighted(positions: AccountPosition[]): AccountPosition[] {
  const total = positions.reduce((sum, position) => sum + position.value, 0)
  return positions
    .map((position) => ({
      ...position,
      weight: total > 0 ? (position.value / total) * 100 : 0,
    }))
    .toSorted((a, b) => b.value - a.value)
}

/**
 * Splits each investment account's value at the close of a month between its
 * positions and what no position explains. A position with a price is worth
 * units × price; the rest share what the priced ones leave of the account's
 * value in proportion to what they cost, and the capital of movements that are
 * no position keeps its own share.
 */
function breakdownAccounts(
  state: State,
  month: MonthOrStart,
  options: PositionOptions,
): AccountBreakdown[] {
  const baseCurrency = baseCurrencyOf(state)
  const { holdings, invested } = collectMovements(state, (tx) => Number(tx.month) <= month)
  const breakdowns: AccountBreakdown[] = []

  for (const account of accountsOfKind(state.accounts, 'investment')) {
    if (options.accountId !== undefined && account.id !== options.accountId) continue
    const own = holdings.filter((holding) => holding.accountId === account.id)

    const prices = own.map(({ instrument, units }) => {
      const given = options.unitPrices?.[instrument.id]
      if (given !== undefined) return { unit: given, conversion: null }
      const price = currentUnitPrice(state, instrument, { quotes: false, accountId: account.id })
      return priceInBase(price, units, baseCurrency, options.fxRates)
    })
    const unitPrices = prices.map(({ unit }) => unit)
    const quotedValue = own.reduce(
      (sum, holding, index) => sum + holding.units * (unitPrices[index] ?? 0),
      0,
    )
    const positionalInvested = own.reduce((sum, holding) => sum + holding.invested, 0)
    // Capital the account carries that no position explains: the opening balance
    // and the movements without instrument or units.
    const otherInvested = (invested.get(account.id) ?? 0) - positionalInvested
    const unquotedInvested = own.reduce(
      (sum, holding, index) =>
        unitPrices[index] === null ? sum + Math.max(0, holding.invested) : sum,
      0,
    )
    const accountValue = computeInvestmentValue(state, account.id, month)
    const estimate = Math.max(0, accountValue - quotedValue)
    const estimateBase = unquotedInvested + Math.max(0, otherInvested)
    const estimated = (capital: number) =>
      estimateBase > 0 ? (estimate * Math.max(0, capital)) / estimateBase : 0

    const rows = own.map((holding, index) => {
      const price = unitPrices[index]
      return toPosition(holding, {
        value: price === null ? estimated(holding.invested) : holding.units * price,
        priced: price !== null,
        conversion: prices[index].conversion,
      })
    })
    breakdowns.push({
      positions: weighted(rows),
      other: {
        accountId: account.id,
        invested: round2(otherInvested),
        value: round2(estimated(otherInvested)),
      },
    })
  }
  return breakdowns
}

/** A movement as `unquotedValues` reads it: placed in the year and with what it cost. */
function accountMove(
  state: State,
  tx: Transaction,
  baseCurrency: string,
  fxRates: ExchangeRates | undefined,
): AccountMove {
  const opening = tx.side === 'opening'
  const amount = Number(tx.amount) || 0
  const instrumentId = positionInstrument(state, tx)?.id ?? null
  const units = Number(tx.units) || 0
  // An opening carries no amount: its cost is its price, in its own currency.
  const openingCost = () =>
    convertAmount(
      units * Number(tx.unitPrice || 0),
      String(tx.movementCurrency || baseCurrency).toUpperCase(),
      baseCurrency,
      fxRates,
    ) ?? 0
  return {
    instrumentId,
    // Units held before the first record, whenever they were written down.
    month: opening || accountingYear(tx) !== state.year ? 0 : Number(tx.month),
    units: tx.side === 'sell' ? -units : units,
    cost: opening ? openingCost() : tx.side === 'sell' ? 0 : amount,
    amount,
  }
}

/**
 * What each investment account is worth today (ADR 0013). What has a quote is
 * worth units × price at today's rate; the rest keeps the value `unquotedValues`
 * gives it, whatever the quoted part does. An account with nothing quoted is
 * worth its close plus the year's later movements.
 *
 * Unlike a past month, it counts every unit bought in earlier years.
 */
function accountsToday(
  state: State,
  month: Month,
  options: Pick<PositionOptions, 'accountId' | 'fxRates'>,
): Map<string, AccountToday> {
  const baseCurrency = baseCurrencyOf(state)
  const yearOf = (tx: Transaction) => accountingYear(tx) ?? state.year
  const counts = (tx: Transaction) =>
    yearOf(tx) < state.year || (yearOf(tx) === state.year && Number(tx.month) <= month)
  const { holdings } = collectMovements(state, counts)
  const snapshots = snapshotsByMonth(state.wealthSnapshots, state.year)
  const thisYear = state.transactions.filter((tx) => yearOf(tx) === state.year)
  const accounts = accountsOfKind(state.accounts, 'investment')
  const result = new Map<string, AccountToday>()

  for (const account of accounts) {
    if (options.accountId !== undefined && account.id !== options.accountId) continue
    const own = holdings
      .filter((holding) => holding.accountId === account.id)
      .map((holding) => ({
        holding,
        price: priceInBase(
          quotePrice(state.quotes[holding.instrument.id], holding.instrument, baseCurrency),
          holding.units,
          baseCurrency,
          options.fxRates,
        ),
      }))
    const quoted = own.some(({ price }) => price.unit !== null)
    const openingBalance = Number(account.openingBalance || 0)
    const rest = unquotedValues({
      openingBalance,
      close: getLatestSnapshotValue(snapshots, account.id, month) ?? {
        month: 0,
        value: openingBalance,
      },
      moves: state.transactions
        .filter(
          (tx) => isTrade(tx.type) && counts(tx) && accountOfMovement(state, tx) === account.id,
        )
        .map((tx) => accountMove(state, tx, baseCurrency, options.fxRates)),
      unquoted: own
        .filter(({ price }) => price.unit === null)
        .map(({ holding }) => holding.instrument.id),
    })
    // With nothing quoted the account's value is the known figure and the parts follow it.
    const book = quoted
      ? null
      : coreInvestmentValue(account.id, month, accounts, thisYear, snapshots)
    const restTotal = [...rest.byInstrument.values()].reduce(
      (sum, value) => sum + value,
      rest.other,
    )
    const scale = book === null ? 1 : restTotal > 0 ? Math.max(0, book) / restTotal : 0

    const positions = own.map(({ holding, price }) =>
      toPosition(holding, {
        value:
          price.unit === null
            ? (rest.byInstrument.get(holding.instrument.id) ?? 0) * scale
            : holding.units * price.unit,
        priced: price.unit !== null,
        conversion: price.conversion,
      }),
    )
    const positionsValue = positions.reduce((sum, position) => sum + position.value, 0)
    const positionsInvested = own.reduce((sum, { holding }) => sum + holding.invested, 0)
    const other = round2(book === null ? rest.other : book - positionsValue)
    result.set(account.id, {
      value: round2(positionsValue + other),
      quoted,
      positions: weighted(positions),
      other: {
        accountId: account.id,
        invested: round2(
          computeInvestedCapitalByAsset(state, account.id, month) - positionsInvested,
        ),
        value: other,
      },
    })
  }
  return result
}

/**
 * The investment of the calendar's month at market: the one figure every
 * section shows for it. `date` is today's ISO day; the active year does not matter.
 */
export function buildInvestmentToday(
  state: State,
  { date, fxRates }: { date: string; fxRates?: ExchangeRates },
): InvestmentToday {
  const year = Number(date.slice(0, 4))
  const month = asMonth(Number(date.slice(5, 7))) ?? 12
  return { year, month, accounts: accountsToday({ ...state, year }, month, { fxRates }) }
}

/** What the accounts hold with no instrument, where it is not negligible. */
export function listUninstrumented(
  breakdowns: Iterable<{ other: UninstrumentedHolding }>,
): UninstrumentedHolding[] {
  return [...breakdowns]
    .map(({ other }) => other)
    .filter(
      (other) =>
        Math.abs(other.invested) >= NEGLIGIBLE_AMOUNT || Math.abs(other.value) >= NEGLIGIBLE_AMOUNT,
    )
}

/**
 * The positions of every investment account at the end of a month, by account
 * in the state's order and by value within it, and what the accounts hold that
 * no position explains.
 *
 * Movements without an instrument or without units add to the account's value
 * and capital but make no position: they come back as `uninstrumented`, for the
 * accounts where it is not negligible (the opening balance counts with them).
 * A position left with no units is not listed.
 */
export function buildAccountHoldings(
  state: State,
  month: MonthOrStart,
  options: PositionOptions = {},
): { positions: AccountPosition[]; uninstrumented: UninstrumentedHolding[] } {
  const currentMonth = options.quotes ? asMonth(month) : null
  const breakdowns = currentMonth
    ? [...accountsToday(state, currentMonth, options).values()]
    : breakdownAccounts(state, month, options)
  return {
    positions: breakdowns.flatMap(({ positions }) => positions),
    uninstrumented: listUninstrumented(breakdowns),
  }
}

/** The positions alone (see `buildAccountHoldings`). */
export function buildAccountPositions(
  state: State,
  month: MonthOrStart,
  options: PositionOptions = {},
): AccountPosition[] {
  return buildAccountHoldings(state, month, options).positions
}

/** What accounts hold with no instrument alone (see `buildAccountHoldings`). */
export function buildUninstrumentedHoldings(
  state: State,
  month: MonthOrStart,
  options: PositionOptions = {},
): UninstrumentedHolding[] {
  return buildAccountHoldings(state, month, options).uninstrumented
}

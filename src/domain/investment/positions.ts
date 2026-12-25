import { accountsOfKind } from '../../lib/accounts'
import { round2, round8 } from '../../lib/number'
import { movementBelongsToInvestmentAsset, type Entity } from '../../lib/finance-core'
import { asMonth, type Month, type MonthOrStart } from '../../lib/month'
import type { CloseParts } from '../../lib/wealth-snapshots'
import type { Instrument, InstrumentType, State, Transaction } from '../../scripts/types'
import {
  ACCOUNT_START,
  accountLedgers,
  bookValue,
  investedCapital,
  investmentLedgers,
  latestClose,
  monthEnd,
  type AccountLedger,
  type AccountLedgers,
  type LedgerClose,
  type LedgerMove,
} from './account-ledger'
import type { UnitPrices } from './month-end-prices'
import { monthAfter, type OpeningBefore } from './opening'
import { accountingYear } from '../transactions/registry'
import { returnPercent } from './return-percent'
import type { AccountToday, InvestmentToday } from './investment-today'
import {
  afterTrade,
  costOfHeld,
  heldAsWritten,
  soldUnwritten,
  sum,
  unquotedValues,
  valuesAtCost,
  type AccountMove,
  type HeldCost,
  type UnquotedValues,
} from './unquoted-value'
import {
  baseCurrencyOf,
  convertAmount,
  findExchangeRate,
  type ExchangeRate,
  type ExchangeRates,
} from './exchange-rates'
import { exchangeRateOf, priceCurrencyOf } from './operation-exchange'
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
  /** Average cost of a unit held, each buy at its own rate; a detail of several positions has none. */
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
  /** The state's ledgers, when the caller already has them. */
  ledgers?: AccountLedgers
}

/** What an account holds with no instrument: capital and the part of its value that goes with it. */
export interface UninstrumentedHolding {
  accountId: string
  invested: number
  value: number
}

/** Below this many currency units a leftover is rounding dust, not a holding to show. */
const NEGLIGIBLE_AMOUNT = 0.5

interface Holding extends HeldCost {
  accountId: string
  instrument: Instrument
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

type InstrumentsById = ReadonlyMap<string, Instrument>

const instrumentsById = (state: State): InstrumentsById =>
  new Map(state.instruments.map((instrument) => [instrument.id, instrument]))

/** The instrument whose position a movement moves; null when it has no instrument, side or units. */
function positionInstrument(instruments: InstrumentsById, tx: Transaction): Instrument | null {
  const units = Number(tx.units)
  if (!tx.side || !Number.isFinite(units) || units <= 0) return null
  return (tx.instrumentId && instruments.get(tx.instrumentId)) || null
}

/** A movement as the cost of what the account holds sees it. */
function accountMove(
  instruments: InstrumentsById,
  baseCurrency: string,
  { tx, at, amount }: LedgerMove,
  fxRates: ExchangeRates | undefined,
): AccountMove {
  const units = Number(tx.units) || 0
  // An opening carries no amount: its cost is its price, at the rate it was
  // saved with. An older one in another currency has none: at today's.
  const openingCost = () => {
    const cost = units * Number(tx.unitPrice || 0)
    if (tx.exchange) return cost * tx.exchange.rate
    return convertAmount(cost, priceCurrencyOf(tx, baseCurrency), baseCurrency, fxRates) ?? cost
  }
  return {
    instrumentId: positionInstrument(instruments, tx)?.id ?? null,
    // An opening was held before any sale, whenever it was written down.
    date: tx.side === 'opening' ? '' : tx.date,
    at,
    units: tx.side === 'sell' ? -units : units,
    cost: tx.side === 'opening' ? openingCost() : tx.side === 'sell' ? 0 : Number(tx.amount) || 0,
    amount,
    unpriced: tx.side !== 'sell' && units > 0 && !Number(tx.unitPrice),
    written: tx.side === 'sell' ? 0 : units * Number(tx.unitPrice || 0) * exchangeRateOf(tx),
  }
}

/** What reading any account needs, prepared once for all of them. */
interface ReadingContext {
  instruments: InstrumentsById
  baseCurrency: string
  fxRates: ExchangeRates | undefined
}

/** ISO dates sort as text. */
const byDate = (a: LedgerMove, b: LedgerMove) =>
  a.tx.date < b.tx.date ? -1 : a.tx.date > b.tx.date ? 1 : 0

/**
 * The order the operations happened in: what was held before the first record,
 * then by date and time, a sale before a purchase of the same moment.
 */
const byTrade = ({ tx: a }: LedgerMove, { tx: b }: LedgerMove) =>
  Number(b.side === 'opening') - Number(a.side === 'opening') ||
  a.date.localeCompare(b.date) ||
  (a.time ?? '').localeCompare(b.time ?? '') ||
  Number(b.side === 'sell') - Number(a.side === 'sell')

interface AccountRecords {
  /** Its movements, with what the account began with as one move per instrument. */
  moves: AccountMove[]
  /** The part of the opening balance no position explains. */
  startingCash: number
  holdings: Holding[]
}

/**
 * What an account holds at a month end. The opening balance is the value of
 * the positions the account began with, shared by their cost; it is money
 * with no instrument only when there was none.
 */
function accountRecords(
  accountId: string,
  ledger: AccountLedger,
  at: number,
  { instruments, baseCurrency, fxRates }: ReadingContext,
): AccountRecords {
  const { openingBalance, startsAtCost } = ledger
  const counted = ledger.moves.filter((move) => move.at <= at).toSorted(byTrade)
  // The parts of an account that starts at cost add up to it only at the rates it was added with.
  const moves = counted.map((move) =>
    accountMove(instruments, baseCurrency, move, startsAtCost ? undefined : fxRates),
  )
  const atStart = (move: AccountMove) => move.at === ACCOUNT_START && move.instrumentId !== null
  const startCosts = costOfHeld(moves, ACCOUNT_START)
  const startWritten = heldAsWritten(moves, ACCOUNT_START)
  const startCost = sum(startCosts.values())
  const shareOf = (cost: number) =>
    openingBalance * (startCost > 0 ? cost / startCost : 1 / startCosts.size)
  const started = new Map([...startCosts].map(([id, cost]) => [id, shareOf(cost)]))

  const holdings = new Map<string, Holding>()
  for (const { tx, amount } of counted) {
    const instrument = positionInstrument(instruments, tx)
    if (!instrument) continue
    const units = Number(tx.units)
    const holding = holdings.get(instrument.id) ?? {
      accountId,
      instrument,
      units: 0,
      cost: 0,
      invested: started.get(instrument.id) ?? 0,
      lastMovementDate: '',
    }
    holdings.set(instrument.id, holding)
    holding.invested += amount
    if (tx.date > holding.lastMovementDate) holding.lastMovementDate = tx.date
    const cost = units * Number(tx.unitPrice || 0) * exchangeRateOf(tx)
    Object.assign(holding, afterTrade(holding, tx.side === 'sell' ? -units : units, cost))
  }
  return {
    moves: [
      ...[...started].map(([instrumentId, cost]) => ({
        instrumentId,
        date: '',
        at: ACCOUNT_START,
        units: sum(
          moves
            .filter((move) => atStart(move) && move.instrumentId === instrumentId)
            .map((move) => move.units),
        ),
        cost,
        amount: cost,
        written: startWritten.get(instrumentId)?.cost ?? 0,
        unpriced: moves.some(
          (move) => atStart(move) && move.instrumentId === instrumentId && move.unpriced,
        ),
      })),
      ...moves.filter((move) => !atStart(move)),
    ],
    startingCash: started.size ? 0 : openingBalance,
    holdings: [...holdings.values()].filter((holding) => round8(holding.units) > 0),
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
    averagePrice: holding.cost / holding.units,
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
  const at = monthEnd(state.year, month)
  const context = { instruments: instrumentsById(state), baseCurrency, fxRates: options.fxRates }
  const breakdowns: AccountBreakdown[] = []

  for (const [accountId, ledger] of investmentLedgers(options.ledgers ?? accountLedgers(state))) {
    if (options.accountId !== undefined && accountId !== options.accountId) continue
    const { holdings: own } = accountRecords(accountId, ledger, at, context)

    const prices = own.map(({ instrument, units }) => {
      const given = options.unitPrices?.[instrument.id]
      if (given !== undefined) return { unit: given, conversion: null }
      const price = currentUnitPrice(state, instrument, { quotes: false, accountId })
      return priceInBase(price, units, baseCurrency, options.fxRates)
    })
    const unitPrices = prices.map(({ unit }) => unit)
    const quotedValue = own.reduce(
      (sum, holding, index) => sum + holding.units * (unitPrices[index] ?? 0),
      0,
    )
    const positionalInvested = own.reduce((sum, holding) => sum + holding.invested, 0)
    // Capital the account carries that no position held explains.
    const otherInvested = investedCapital(ledger, at) - positionalInvested
    const unquotedInvested = own.reduce(
      (sum, holding, index) =>
        unitPrices[index] === null ? sum + Math.max(0, holding.invested) : sum,
      0,
    )
    const accountValue = bookValue(ledger, at)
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
        accountId,
        invested: round2(otherInvested),
        value: round2(estimated(otherInvested)),
      },
    })
  }
  return breakdowns
}

/**
 * The instruments with a quote. A source counts too, so an account does not
 * change rule while its quotes are on their way.
 */
function quotedInstruments(state: State): ReadonlySet<string | null> {
  return new Set(
    state.instruments
      .filter(
        (instrument) =>
          Boolean(instrument.provider) ||
          quotePrice(state.quotes[instrument.id], instrument, baseCurrencyOf(state)) !== null,
      )
      .map(({ id }) => id),
  )
}

/**
 * Whether the account has a close and anything in it has been quoted since:
 * held then or traded later, even if none of it is left.
 */
function quotedSinceClose(
  quoted: ReadonlySet<string | null>,
  moves: readonly AccountMove[],
  { at }: LedgerClose,
): boolean {
  if (at === ACCOUNT_START) return false
  return (
    [...costOfHeld(moves, at).keys()].some((id) => quoted.has(id)) ||
    moves.some((move) => move.at > at && quoted.has(move.instrumentId))
  )
}

interface RecordedValues extends UnquotedValues {
  total: number
  /** What was put into what has no instrument. */
  otherInvested: number
  /** Without a close, what is held of what is quoted at its cost: its value until its price arrives. */
  quotedAtCost: Map<string, number>
  /** What closing at 0 leaves out of the book value: the balance of a close no title explains. */
  leftOut: number
}

/**
 * What an account is worth by its records: without a close, what is left of what went in,
 * leaving out what is quoted; after a close since which nothing has been quoted, its book
 * value shared as `unquotedValues` says. Never below 0. To close the month, what was held
 * at the close before and is all sold is 0.
 */
function recordedValues(
  ledger: AccountLedger,
  at: number,
  { moves: allMoves, startingCash, holdings: allHoldings }: AccountRecords,
  quoted: ReadonlySet<string | null>,
  ignoredClose: number | undefined,
): RecordedValues {
  const close = latestClose(ledger, at, ignoredClose)
  const closed = close.at !== ACCOUNT_START
  const moves = closed ? allMoves : allMoves.filter((move) => !quoted.has(move.instrumentId))
  const holdings = allHoldings.filter(({ instrument }) => !quoted.has(instrument.id))
  const input = { startingCash, moves, unquoted: holdings.map(({ instrument }) => instrument.id) }
  const parts = closed ? unquotedValues({ ...input, close }) : valuesAtCost(input)
  // Never below 0: what was sold does not take away from what the rest cost.
  if (!closed && parts.other > 0)
    parts.other = Math.max(
      0,
      parts.other + soldUnwritten(allMoves, close.at, (id) => quoted.has(id)),
    )
  const known = sum(parts.byInstrument.values()) + parts.other
  const book = closed ? bookValue(ledger, at, ignoredClose) : known
  const closing = ignoredClose !== undefined && !holdings.length
  const total = Math.max(0, closing ? Math.min(known, book) : book)
  // The parts follow the total: what is missing comes out of all of them.
  const positive = sum(parts.byInstrument.values()) + Math.max(0, parts.other)
  const scale = positive > 0 ? total / positive : 0
  const byInstrument = new Map([...parts.byInstrument].map(([id, value]) => [id, value * scale]))
  const quotedHeld = allHoldings.flatMap(({ instrument: { id } }) => (quoted.has(id) ? [id] : []))
  return {
    total,
    byInstrument,
    quotedAtCost: closed
      ? new Map()
      : valuesAtCost({ startingCash, moves: allMoves, unquoted: quotedHeld }).byInstrument,
    other: Math.max(0, total - sum(byInstrument.values())),
    otherInvested: closed
      ? investedCapital(ledger, at) - sum(holdings.map(({ invested }) => invested))
      : parts.other,
    leftOut: Math.max(0, book) - total,
  }
}

interface MarketReadingOptions extends Pick<PositionOptions, 'accountId' | 'fxRates' | 'ledgers'> {
  /**
   * To close the month: the only prices to use, instead of the quotes; an instrument
   * left out has none. It starts from the close before it, as if its own were not
   * saved, and an account that sold all it had is worth nothing.
   */
  closePrices?: UnitPrices
}

/**
 * What each investment account is worth at market at a month end (ADR 0013),
 * today's quotes by default. What has a price is worth units × price; the rest
 * keeps its own value, whatever the quoted part does: the one `unquotedValues` gives
 * it after a close and `recordedValues` without one or when nothing has been quoted.
 */
function accountsAtMarket(
  state: State,
  month: Month,
  options: MarketReadingOptions,
): Map<string, AccountToday & { leftOut: number }> {
  const baseCurrency = baseCurrencyOf(state)
  const at = monthEnd(state.year, month)
  const context = { instruments: instrumentsById(state), baseCurrency, fxRates: options.fxRates }
  const ignoredClose = options.closePrices ? at : undefined
  const priceOf = ({ instrument, units }: Holding): HoldingPrice =>
    options.closePrices
      ? { unit: options.closePrices[instrument.id]?.amount ?? null, conversion: null }
      : priceInBase(
          quotePrice(state.quotes[instrument.id], instrument, baseCurrency),
          units,
          baseCurrency,
          options.fxRates,
        )
  const quoted = quotedInstruments(state)
  const result = new Map<string, AccountToday & { leftOut: number }>()

  for (const [accountId, ledger] of investmentLedgers(options.ledgers ?? accountLedgers(state))) {
    if (options.accountId !== undefined && accountId !== options.accountId) continue
    const records = accountRecords(accountId, ledger, at, context)
    const { moves, startingCash, holdings } = records
    const own = holdings.map((holding) => ({ holding, price: priceOf(holding) }))
    const close = latestClose(ledger, at, ignoredClose)
    const recorded = quotedSinceClose(quoted, moves, close)
      ? null
      : recordedValues(ledger, at, records, quoted, ignoredClose)
    const rest =
      recorded ??
      unquotedValues({
        startingCash,
        close,
        moves,
        unquoted: own
          .filter(({ price }) => price.unit === null)
          .map(({ holding }) => holding.instrument.id),
      })

    const values = own.map(({ holding: { instrument, units }, price }) =>
      price.unit === null
        ? (rest.byInstrument.get(instrument.id) ?? recorded?.quotedAtCost.get(instrument.id) ?? 0)
        : units * price.unit,
    )
    const positions = own.map(({ holding, price }, index) =>
      toPosition(holding, {
        value: values[index],
        priced: price.unit !== null,
        conversion: price.conversion,
      }),
    )
    // The total adds the parts before rounding them: it may be a cent away from what they show.
    const value = sum(values) + rest.other
    // What was sold out left its result in the account's capital, not in money with no instrument.
    const otherInvested =
      recorded?.otherInvested ??
      startingCash +
        sum(moves.filter((move) => move.instrumentId === null).map((move) => move.amount)) +
        soldUnwritten(moves, ACCOUNT_START, () => true)
    result.set(accountId, {
      value: round2(value),
      quoted: own.some(({ price }) => price.unit !== null),
      positions: weighted(positions),
      other: { accountId, invested: round2(otherInvested), value: round2(rest.other) },
      leftOut: recorded?.leftOut ?? 0,
    })
  }
  return result
}

/**
 * What the accounts are worth by their records at the end of a month of the state's year,
 * by id, as if that month were not closed: what is quoted counts at its cost. The ones where
 * something has been quoted since an earlier close are left out.
 */
export function buildRecordedValues(
  state: State,
  month: Month,
  ledgers: AccountLedgers,
  fxRates?: ExchangeRates,
): Map<string, number> {
  const at = monthEnd(state.year, month)
  const context = {
    instruments: instrumentsById(state),
    baseCurrency: baseCurrencyOf(state),
    fxRates,
  }
  const quoted = quotedInstruments(state)
  return new Map(
    investmentLedgers(ledgers).flatMap(([accountId, ledger]) => {
      const records = accountRecords(accountId, ledger, at, context)
      if (quotedSinceClose(quoted, records.moves, latestClose(ledger, at, at))) return []
      const { total, quotedAtCost } = recordedValues(ledger, at, records, quoted, at)
      return [[accountId, round2(total + sum(quotedAtCost.values()))] as const]
    }),
  )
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
  const accounts = accountsAtMarket({ ...state, year }, month, { fxRates })
  return { date, year, month, accounts, fxRates }
}

/**
 * What keeps an account from closing at market by itself (#703). The view gives each
 * one its words and its link; they come in the order they have to be solved in.
 */
export type CloseReason =
  /** Money the account began with, or was closed with before any title, that no opening explains. */
  | {
      kind: 'missing-opening'
      before: OpeningBefore
      /** The one instrument the account has traded; null when there are none or several. */
      instrumentId: string | null
    }
  /** Operations saved with an amount and no units, oldest first. */
  | { kind: 'missing-units'; movementIds: string[]; onlyPurchases: boolean }
  /** Operations with units that point to no instrument, oldest first. */
  | { kind: 'missing-instrument'; movementIds: string[] }
  | { kind: 'no-price-source'; instrumentId: string; symbol: string }
  /** A split after buying what it holds; `movementIds` are its operations, oldest first. */
  | { kind: 'split'; instrumentId: string; symbol: string; movementIds: string[] }
  /** That day's price or rate is missing or may not be right: it is asked for again. */
  | { kind: 'unconfirmed-price'; instrumentId: string; symbol: string }
  /** Part of its balance is in no title, and none of the above says why. */
  | { kind: 'untitled-balance' }

/** What closing a month can write down by itself for an investment account. */
export interface CloseProposal {
  accountId: string
  /**
   * `priced`: everything in it has that day's price. `partial`: something has none, or
   * one that may not be right, so `value` is an estimate to check; or it holds nothing
   * and still keeps balance of its last close that no title explains. `unpriced`:
   * nothing to propose. `empty`: it holds nothing, so it is worth 0 even if its
   * movements add up to the result of what was sold.
   */
  status: 'priced' | 'partial' | 'unpriced' | 'empty'
  /** What to write down; null when nothing it holds has a price. */
  value: number | null
  /** What it holds, to keep with the close. */
  parts: CloseParts
  /** The instruments it holds, to know which prices it is waiting for. */
  instrumentIds: string[]
  /**
   * What it lacks, first the one to solve first. An account left to do always has one,
   * unless it is kept by hand.
   */
  reasons: CloseReason[]
}

/** When the titles an opening has to add were held; null when none is missing. */
function openingBefore(
  ledger: AccountLedger,
  startingCash: number,
  counted: readonly LedgerMove[],
  at: number,
  instruments: InstrumentsById,
): OpeningBefore | null {
  // One that is there and names no instrument is told as that.
  if (counted.some(({ tx }) => tx.side === 'opening' && !instruments.has(tx.instrumentId ?? '')))
    return null
  if (startingCash >= NEGLIGIBLE_AMOUNT) return { year: ledger.firstYear, month: 1 }
  // Closed with a balance before anything was written down: it held something already.
  const close = latestClose(ledger, at, at)
  const known = close.at === ACCOUNT_START || counted.some((move) => move.at <= close.at)
  return !known && close.value >= NEGLIGIBLE_AMOUNT ? monthAfter(close.at) : null
}

/**
 * Whether an account held something before its records, by its opening balance or a close,
 * and no opening says what: titles nobody wrote down are already in that money.
 */
export function hasUnexplainedBalance(
  state: State,
  accountId: string,
  { year, month }: OpeningBefore,
): boolean {
  const ledger = accountLedgers(state).get(accountId)
  if (!ledger) return false
  const at = monthEnd(year, month)
  const instruments = instrumentsById(state)
  const context = { instruments, baseCurrency: baseCurrencyOf(state), fxRates: undefined }
  const { startingCash } = accountRecords(accountId, ledger, at, context)
  const counted = ledger.moves.filter((move) => move.at <= at)
  return openingBefore(ledger, startingCash, counted, at, instruments) !== null
}

/**
 * What each investment account was worth at the end of `month` of the state's
 * year, with the prices of that day. It starts from the close before that month.
 */
export function buildCloseProposals(
  state: State,
  month: Month,
  {
    unitPrices,
    splits,
    fxRates,
  }: {
    unitPrices: UnitPrices
    /** ISO days of each instrument's splits, by id; null when they are not known. */
    splits?: Readonly<Record<string, readonly string[] | null>>
    fxRates?: ExchangeRates
  },
): CloseProposal[] {
  const ledgers = accountLedgers(state)
  const accounts = accountsAtMarket(state, month, { closePrices: unitPrices, fxRates, ledgers })
  const at = monthEnd(state.year, month)
  const instruments = instrumentsById(state)
  const context = { instruments, baseCurrency: baseCurrencyOf(state), fxRates }
  const manual = new Set(state.accounts.filter((item) => item.manualClose).map(({ id }) => id))
  const tradesOf = ({ accountId, instrumentId }: AccountPosition): Transaction[] =>
    state.transactions
      .filter(
        (tx) =>
          tx.instrumentId === instrumentId &&
          tx.destinationAccountId === accountId &&
          monthEnd(accountingYear(tx) ?? state.year, tx.month) <= at,
      )
      .toSorted((a, b) => a.date.localeCompare(b.date))
  /**
   * Prices are in today's units and a split is not a movement: with one after a
   * purchase of what it holds nobody knows whether its units were put up to date.
   */
  const splitSince = (position: AccountPosition): boolean => {
    const days = splits?.[position.instrumentId]
    if (!days) return false
    const since = heldSince(tradesOf(position))
    return since !== null && days.some((day) => day > since)
  }
  /** Its price is not that day's for sure, or nobody knows whether it has split. */
  const unconfirmed = ({ priced, instrumentId }: AccountPosition): boolean =>
    !priced || Boolean(unitPrices[instrumentId]?.doubtful) || splits?.[instrumentId] === null

  const heldBefore = (accountId: string): Record<string, HeldCost> => {
    const ledger = ledgers.get(accountId)
    return ledger
      ? Object.fromEntries(
          heldAsWritten(accountRecords(accountId, ledger, at, context).moves, at - 1),
        )
      : {}
  }

  function reasonsOf(accountId: string, positions: readonly AccountPosition[]): CloseReason[] {
    const ledger = ledgers.get(accountId)
    if (!ledger || manual.has(accountId)) return []
    const { startingCash } = accountRecords(accountId, ledger, at, context)
    const counted = ledger.moves.filter((move) => move.at <= at).toSorted(byDate)
    const traded = new Set(counted.flatMap(({ tx }) => tx.instrumentId ?? []))
    const hasUnits = ({ tx }: LedgerMove) => Number(tx.units) > 0
    const withoutUnits = counted.filter((move) => move.amount !== 0 && !hasUnits(move))
    const withoutInstrument = counted.filter(
      (move) => hasUnits(move) && !instruments.has(move.tx.instrumentId ?? ''),
    )
    const before = openingBefore(ledger, startingCash, counted, at, instruments)
    const sourceless = (position: AccountPosition) =>
      unconfirmed(position) && !instruments.get(position.instrumentId)?.provider
    const named = ({ instrumentId, symbol }: AccountPosition) => ({ instrumentId, symbol })
    const reasons: CloseReason[] = [
      ...(before
        ? [
            {
              kind: 'missing-opening' as const,
              before,
              instrumentId: traded.size === 1 ? [...traded][0] : null,
            },
          ]
        : []),
      ...(withoutUnits.length
        ? [
            {
              kind: 'missing-units' as const,
              movementIds: withoutUnits.map(({ tx }) => tx.id),
              onlyPurchases: withoutUnits.every(({ amount }) => amount > 0),
            },
          ]
        : []),
      ...(withoutInstrument.length
        ? [
            {
              kind: 'missing-instrument' as const,
              movementIds: withoutInstrument.map(({ tx }) => tx.id),
            },
          ]
        : []),
      ...positions
        .filter(sourceless)
        .map((position) => ({ kind: 'no-price-source' as const, ...named(position) })),
      ...positions.filter(splitSince).map((position) => ({
        kind: 'split' as const,
        ...named(position),
        movementIds: tradesOf(position).map(({ id }) => id),
      })),
      ...positions
        .filter((position) => unconfirmed(position) && !sourceless(position))
        .map((position) => ({ kind: 'unconfirmed-price' as const, ...named(position) })),
    ]
    return reasons.length ? reasons : [{ kind: 'untitled-balance' }]
  }
  return [...accounts].map(([accountId, account]) => {
    const { positions, quoted, leftOut } = account
    const other = listUninstrumented([account]).length > 0
    const complete =
      !other && positions.every((position) => !unconfirmed(position) && !splitSince(position))
    const status = quoted
      ? complete
        ? 'priced'
        : 'partial'
      : positions.length || other
        ? 'unpriced'
        : leftOut >= NEGLIGIBLE_AMOUNT
          ? 'partial'
          : 'empty'
    return {
      accountId,
      status,
      value: status === 'unpriced' ? null : account.value,
      parts: {
        holdings: Object.fromEntries(
          positions.map(({ instrumentId, priced, value }) => [instrumentId, priced ? value : null]),
        ),
        ...(account.other.value > 0
          ? { other: status === 'unpriced' ? null : account.other.value }
          : {}),
        before: heldBefore(accountId),
      },
      instrumentIds: positions.map((position) => position.instrumentId),
      reasons: status === 'partial' || status === 'unpriced' ? reasonsOf(accountId, positions) : [],
    }
  })
}

/** The day of the first purchase since the position was last at zero. */
function heldSince(trades: readonly Transaction[]): string | null {
  // A day's sales go first: selling everything and buying again starts another position.
  const ordered = trades.toSorted(
    (a, b) => a.date.localeCompare(b.date) || Number(b.side === 'sell') - Number(a.side === 'sell'),
  )
  let units = 0
  let since: string | null = null
  for (const { side, date, units: traded } of ordered) {
    units = round8(units + (side === 'sell' ? -1 : 1) * (Number(traded) || 0))
    since = units > 0 ? (since ?? date) : null
  }
  return since
}

/** What the accounts hold with no instrument, where it is not negligible. */
export function listUninstrumented(
  breakdowns: Iterable<{ other: UninstrumentedHolding }>,
): UninstrumentedHolding[] {
  return [...breakdowns]
    .map(({ other }) => other)
    .filter(
      // Negative capital with no value is the gain of what was sold, not a holding.
      (other) => other.invested >= NEGLIGIBLE_AMOUNT || Math.abs(other.value) >= NEGLIGIBLE_AMOUNT,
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
    ? [...accountsAtMarket(state, currentMonth, options).values()]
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

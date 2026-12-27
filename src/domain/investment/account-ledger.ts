import type { Month, MonthOrStart } from '../../lib/month'
import { round2, round8 } from '../../lib/number'
import type { CloseParts } from '../../lib/wealth-snapshots'
import { UNDATED_OPENING_YEAR } from '../../lib/year-in-spain'
import type { Account, AccountKind, State, Transaction } from '../../scripts/types'
import { movementType } from '../transactions/movement-types'
import { accountingYear } from '../transactions/registry'
import { exchangeRateOf } from './operation-exchange'

// La línea temporal de una cuenta (ADR 0013), sin cortes entre años: qué
// movimientos cuentan, qué traía ya el saldo inicial y desde qué cierre se
// parte. De aquí salen el saldo del efectivo y de los pasivos, y el valor
// contable y el capital invertido de la inversión.

/**
 * A month end as one number that runs across years, so the start of a year
 * (month 0) is the end of the December before it.
 */
export function monthEnd(year: number, month: MonthOrStart): number {
  return year * 12 + month
}

/** When what the opening balance brings happened: before any month. */
export const ACCOUNT_START = Number.NEGATIVE_INFINITY

export interface LedgerMove {
  tx: Transaction
  /** The month end it counts from; `ACCOUNT_START` when the account began with it. */
  at: number
  /** What it adds to the account; 0 when the opening balance already includes it. */
  amount: number
}

export interface LedgerClose {
  at: number
  value: number
  /** What it held; missing in closes from before it was kept. */
  parts?: CloseParts
}

export interface AccountLedger {
  kind: AccountKind
  /** The one written down or, when it is 0, what the titles the account began with cost. */
  openingBalance: number
  /** It is what the openings cost, as they were saved. */
  startsAtCost: boolean
  /** The year the opening balance is the value at the start of. */
  firstYear: number
  /** Its saved closes, of every year, oldest first. */
  closes: LedgerClose[]
  /** What moves its balance, in the state's order; a liability only has its closes. */
  moves: LedgerMove[]
}

type LedgerState = Pick<State, 'accounts' | 'transactions' | 'wealthSnapshots' | 'year'>

/** A movement and what it adds to the account. */
type AccountEntry = Pick<LedgerMove, 'tx' | 'amount'>

/** What the titles of an opening cost, at the rate it was saved with. */
const openingCost = (tx: Transaction): number =>
  round2((Number(tx.units) || 0) * (Number(tx.unitPrice) || 0) * exchangeRateOf(tx))

const putIn = (moves: readonly LedgerMove[]): number =>
  moves.reduce((sum, move) => sum + move.amount, 0)

/** Whether a close wrote down more units of what an opening brings than `counted` explains. */
function closeNames({ at, parts }: LedgerClose, tx: Transaction, counted: readonly LedgerMove[]) {
  const id = tx.instrumentId
  if (!id) return false
  const known = counted
    .filter((move) => move.at < at && move.tx.instrumentId === id)
    .reduce(
      (sum, { tx: { side, units } }) => sum + (Number(units) || 0) * (side === 'sell' ? -1 : 1),
      0,
    )
  return round8((parts?.before?.[id]?.units ?? 0) - Math.max(0, known)) > 0
}

/** The part of a close's value that `counted` does not explain. */
function unexplained({ at, value, parts }: LedgerClose, counted: readonly LedgerMove[]): number {
  const upTo = counted.filter((move) => move.at <= at)
  if (!parts || !Object.keys(parts.holdings).length) return value - putIn(upTo)
  const costOf = (id: string | undefined) =>
    putIn(upTo.filter(({ tx }) => (tx.instrumentId || undefined) === id))
  const named = Object.entries(parts.holdings).reduce(
    (sum, [id, held]) => sum + (held ?? Math.max(0, costOf(id))),
    0,
  )
  // A balance put right by hand may keep more than its parts say.
  return Math.max(parts.other ?? 0, value - named) - costOf(undefined)
}

/**
 * With an opening balance of 0, what an opening cost is money put in (ADR 0013): from the
 * account's start or, when a month closed before its date did not have it, from its month,
 * as a purchase. A close had all the openings it does not name when what nothing else explains
 * of its value is at least half of what they cost together; if not, the ones that fit in it.
 */
function costedOpenings(
  moves: readonly LedgerMove[],
  closes: readonly LedgerClose[],
  savedMonths: readonly number[],
  monthOf: (tx: Transaction) => number,
): { moves: LedgerMove[]; startCost: number } {
  const closedWithout: LedgerClose = { at: ACCOUNT_START, value: 0 }
  const closeBefore = (tx: Transaction) =>
    closes.findLast(({ at }) => at < monthOf(tx)) ??
    (savedMonths.some((at) => at < monthOf(tx)) ? closedWithout : null)
  const openings = moves
    .filter(({ tx }) => tx.side === 'opening')
    .toSorted((a, b) => monthOf(a.tx) - monthOf(b.tx))
    .map((move) => ({ move, cost: openingCost(move.tx), close: closeBefore(move.tx) }))
  const counted = moves.filter(({ tx }) => tx.side !== 'opening')
  const later = new Map<LedgerMove, LedgerMove>()
  let startCost = 0
  for (const close of new Set(openings.map((opening) => opening.close))) {
    const pending: typeof openings = []
    const fromStart = ({ move, cost }: (typeof openings)[number]) => {
      counted.push({ ...move, amount: cost })
      startCost += cost
    }
    for (const opening of openings.filter((each) => each.close === close)) {
      if (!close || !opening.cost || closeNames(close, opening.move.tx, counted)) fromStart(opening)
      else pending.push(opening)
    }
    if (!close) continue
    let left = unexplained(close, counted)
    const hadAll = left >= pending.reduce((sum, { cost }) => sum + cost, 0) / 2
    for (const opening of pending) {
      const { move, cost } = opening
      if (hadAll || left >= cost / 2) {
        left -= cost
        fromStart(opening)
      } else {
        const bought = { ...move, at: monthOf(move.tx), amount: cost }
        later.set(move, bought)
        counted.push(bought)
      }
    }
  }
  return { moves: moves.map((move) => later.get(move) ?? move), startCost: round2(startCost) }
}

/**
 * The year an account begins: the one its opening balance is from or, when it is earlier,
 * the first one with a close of the account. One cached or queued before that year was kept
 * is from 2026, or from an earlier working year.
 */
function firstYearOf(
  { openingYear }: Account,
  closes: readonly { year: number }[],
  workingYear: number,
): number {
  const opened = openingYear ?? Math.min(workingYear, UNDATED_OPENING_YEAR)
  return Math.min(opened, closes[0]?.year ?? opened)
}

/**
 * The opening balance is the account's value when its first year begins. What
 * moved in earlier years is already in it, unless it is 0.
 */
function accountLedger(
  state: LedgerState,
  account: Account,
  entries: readonly AccountEntry[],
): AccountLedger {
  const openingBalance = Number(account.openingBalance || 0)
  const closes = (state.wealthSnapshots ?? [])
    .flatMap(({ year, month, balances, parts }) => {
      const value = Number(balances[account.id] ?? Number.NaN)
      return Number.isFinite(value)
        ? [{ at: monthEnd(year, month), year, value, parts: parts?.[account.id] }]
        : []
    })
    .toSorted((a, b) => a.at - b.at)
  const firstYear = firstYearOf(account, closes, state.year)
  const monthOf = (tx: Transaction) => monthEnd(accountingYear(tx) ?? state.year, tx.month)
  const moves = entries.map(({ tx, amount }) => {
    const year = accountingYear(tx) ?? state.year
    const included = openingBalance !== 0 && year < firstYear
    return {
      tx,
      // An opening records units held before the first record, whenever it was written down.
      at:
        included || (account.kind === 'investment' && tx.side === 'opening')
          ? ACCOUNT_START
          : monthOf(tx),
      amount: included ? 0 : amount,
    }
  })
  const startsAtCost = account.kind === 'investment' && openingBalance === 0
  const costed = startsAtCost
    ? costedOpenings(
        moves,
        closes,
        (state.wealthSnapshots ?? []).map(({ year, month }) => monthEnd(year, month)),
        monthOf,
      )
    : { moves, startCost: openingBalance }
  return {
    kind: account.kind,
    openingBalance: costed.startCost,
    startsAtCost,
    firstYear,
    closes: closes.map(({ at, value, parts }) => ({ at, value, parts })),
    moves: costed.moves,
  }
}

/** The latest close up to `at`, or the opening balance when there is none. */
export function latestClose(ledger: AccountLedger, at: number, ignoredClose?: number): LedgerClose {
  return (
    ledger.closes.findLast((close) => close.at <= at && close.at !== ignoredClose) ?? {
      at: ACCOUNT_START,
      value: ledger.openingBalance,
    }
  )
}

/**
 * The account's value by its records: the latest close and what moved after
 * it. `ignoredClose` reads it as if the close of that month were not saved.
 */
export function bookValue(ledger: AccountLedger, at: number, ignoredClose?: number): number {
  const close = latestClose(ledger, at, ignoredClose)
  return round2(
    ledger.moves.reduce(
      (sum, move) => (move.at > close.at && move.at <= at ? sum + move.amount : sum),
      close.value,
    ),
  )
}

/** What has been put into the account up to `at`, net of what came out. */
export function investedCapital(ledger: AccountLedger, at: number): number {
  return round2(
    ledger.moves.reduce(
      (sum, move) => (move.at <= at ? sum + move.amount : sum),
      ledger.openingBalance,
    ),
  )
}

/** The ledger of every account, by id. */
export type AccountLedgers = ReadonlyMap<string, AccountLedger>

/**
 * Reads the movements once for all the accounts. It is a reading of the state
 * at this moment: whoever needs it for several months or accounts builds it
 * once and passes it on, and never keeps it for a later state.
 */
export function accountLedgers(state: LedgerState): AccountLedgers {
  const accounts = new Map(
    state.accounts.map((account) => [account.id, { account, entries: [] as AccountEntry[] }]),
  )
  const add = (
    accountId: string | undefined,
    kind: AccountKind,
    tx: Transaction,
    amount: number,
  ) => {
    const target = accountId ? accounts.get(accountId) : undefined
    if (target?.account.kind === kind) target.entries.push({ tx, amount })
  }
  for (const tx of state.transactions) {
    const traits = movementType(tx.type)
    if (!traits) continue
    const amount = Number(tx.amount) || 0
    add(tx.accountId, 'cash', tx, traits.flow === 'in' ? amount : -amount)
    // A saving also lands in its destination account (ADR 0007).
    if (traits.flow === 'transfer') add(tx.destinationAccountId, 'cash', tx, amount)
    // The account of an operation is its destination (`movementBelongsToInvestmentAsset`).
    if (traits.trade) add(tx.destinationAccountId, 'investment', tx, amount)
  }
  return new Map(
    [...accounts].map(([id, { account, entries }]) => [id, accountLedger(state, account, entries)]),
  )
}

/** The ones of the investment accounts, in the accounts' order. */
export function investmentLedgers(ledgers: AccountLedgers): Array<[string, AccountLedger]> {
  return [...ledgers].filter(([, ledger]) => ledger.kind === 'investment')
}

/** What has been put into all the investment accounts together up to `at`. */
export function totalInvestedCapital(ledgers: AccountLedgers, at: number): number {
  return round2(
    investmentLedgers(ledgers).reduce((sum, [, ledger]) => sum + investedCapital(ledger, at), 0),
  )
}

/** The day of `year` a date falls on, 1 being 1 January; 0 for any earlier one. */
export const dayOfYear = (date: string, year: number): number =>
  Math.max(0, (Date.parse(date.slice(0, 10)) - Date.UTC(year, 0, 0)) / 86_400_000)

/** Money put into the investment accounts (positive) or taken out on a day. */
export interface InvestedFlow {
  month: Month
  /** Day of `year` of its date, 1 being 1 January; it may be in another month, and 0 before the year. */
  day: number
  amount: number
}

/** What moved the invested capital (`totalInvestedCapital`) in each month of `year`, by its day. */
export function investedFlows(ledgers: AccountLedgers, year: number): InvestedFlow[] {
  return investmentLedgers(ledgers).flatMap(([, { moves }]) =>
    moves.flatMap(({ tx, at, amount }) => {
      const month = at - monthEnd(year, 0)
      if (!amount || month < 1 || month > 12) return []
      return [{ month: month as Month, day: dayOfYear(tx.date, year), amount }]
    }),
  )
}

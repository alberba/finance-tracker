import type { MonthOrStart } from '../../lib/month'
import { round2 } from '../../lib/number'
import type { CloseParts } from '../../lib/wealth-snapshots'
import type { Account, AccountKind, State, Transaction } from '../../scripts/types'
import { movementType } from '../transactions/movement-types'
import { accountingYear } from '../transactions/registry'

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
  openingBalance: number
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

/**
 * The opening balance is the account's value when its first year begins: the
 * first one with a close of the account or, without closes, the state's. What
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
  const firstYear = closes[0]?.year ?? state.year
  const moves = entries.map(({ tx, amount }) => {
    const year = accountingYear(tx) ?? state.year
    const included = openingBalance !== 0 && year < firstYear
    return {
      tx,
      // An opening records units held before the first record, whenever it was written down.
      at:
        included || (account.kind === 'investment' && tx.side === 'opening')
          ? ACCOUNT_START
          : monthEnd(year, tx.month),
      amount: included ? 0 : amount,
    }
  })
  return {
    kind: account.kind,
    openingBalance,
    firstYear,
    closes: closes.map(({ at, value, parts }) => ({ at, value, parts })),
    moves,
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

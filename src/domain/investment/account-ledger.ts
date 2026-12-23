import { accountsOfKind } from '../../lib/accounts'
import type { MonthOrStart } from '../../lib/month'
import { round2 } from '../../lib/number'
import type { Account, State, Transaction } from '../../scripts/types'
import { isTrade } from '../transactions/movement-types'
import { accountingYear } from '../transactions/registry'

// La línea temporal de una cuenta de inversión (ADR 0013), sin cortes entre
// años: qué movimientos cuentan, qué traía ya el saldo inicial y desde qué
// cierre se parte. El valor contable y el capital invertido salen de aquí.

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
}

export interface AccountLedger {
  openingBalance: number
  /** Its saved closes, of every year, oldest first. */
  closes: LedgerClose[]
  /** Its investment movements, in the state's order. */
  moves: LedgerMove[]
}

type LedgerState = Pick<State, 'transactions' | 'wealthSnapshots' | 'year'>

/**
 * The opening balance is the account's value when its first year begins: the
 * first one with a close of the account or, without closes, the state's. What
 * was traded in earlier years is already in it, unless it is 0.
 */
function accountLedger(
  state: LedgerState,
  account: Account,
  trades: readonly Transaction[],
): AccountLedger {
  const openingBalance = Number(account.openingBalance || 0)
  const closes = (state.wealthSnapshots ?? [])
    .flatMap(({ year, month, balances }) => {
      const value = Number(balances[account.id] ?? Number.NaN)
      return Number.isFinite(value) ? [{ at: monthEnd(year, month), year, value }] : []
    })
    .toSorted((a, b) => a.at - b.at)
  const firstYear = closes[0]?.year ?? state.year
  const moves = trades.map((tx) => {
    const year = accountingYear(tx) ?? state.year
    const included = openingBalance !== 0 && year < firstYear
    return {
      tx,
      // An opening records units held before the first record, whenever it was written down.
      at: included || tx.side === 'opening' ? ACCOUNT_START : monthEnd(year, tx.month),
      amount: included ? 0 : Number(tx.amount) || 0,
    }
  })
  return { openingBalance, closes: closes.map(({ at, value }) => ({ at, value })), moves }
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

/** The ledger of every investment account, by id. */
export type InvestmentLedgers = ReadonlyMap<string, AccountLedger>

/**
 * Reads the movements once for all the accounts. It is a reading of the state
 * at this moment: whoever needs it for several months or accounts builds it
 * once and passes it on, and never keeps it for a later state.
 */
export function investmentLedgers(state: LedgerState & Pick<State, 'accounts'>): InvestmentLedgers {
  // The account of an operation is its destination (`movementBelongsToInvestmentAsset`).
  const trades = new Map<string, Transaction[]>(
    accountsOfKind(state.accounts, 'investment').map((account) => [account.id, []]),
  )
  for (const tx of state.transactions) {
    if (tx.destinationAccountId && isTrade(tx.type)) trades.get(tx.destinationAccountId)?.push(tx)
  }
  return new Map(
    accountsOfKind(state.accounts, 'investment').map((account) => [
      account.id,
      accountLedger(state, account, trades.get(account.id) ?? []),
    ]),
  )
}

/** What has been put into all the accounts together up to `at`. */
export function totalInvestedCapital(ledgers: InvestmentLedgers, at: number): number {
  let total = 0
  for (const ledger of ledgers.values()) total += investedCapital(ledger, at)
  return round2(total)
}

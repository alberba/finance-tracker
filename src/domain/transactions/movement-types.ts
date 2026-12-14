import { isTransactionType, type TransactionType } from '../../scripts/types'

/**
 * What each movement type means to the rest of the app, declared once per
 * type (#629). Everything that decides by type reads a trait from here, or
 * keeps its own `Record<TransactionType, …>` (labels, tones), instead of
 * comparing against a type literal: a new type does not compile until it has
 * an entry, and the lint rule `movement-type/no-type-literal-comparison`
 * rejects comparisons with a type literal anywhere else.
 */
export interface MovementTypeTraits {
  /**
   * How the money moves: `in` adds to the account and the net, `out` leaves
   * it, `transfer` moves it from the account to its destination and leaves
   * the net alone.
   */
  flow: 'in' | 'out' | 'transfer'
  /**
   * The destination account it needs: `cash` (a saving names the cash
   * account it goes to, chosen in the form), `investment` (an investment
   * names the investment account it buys into, #622) or `none` (any
   * destination is dropped).
   */
  destination: 'cash' | 'investment' | 'none'
  /**
   * Whether it trades an instrument: it carries an operation (buy or sell),
   * a symbol and units, its categories mirror the assets, and positions,
   * valuation and the investment section read it.
   */
  trade: boolean
  /** Whether it is spending: what the expense budgets and the spending pace compare against. */
  spending: boolean
  /** Whether its budget is a target to reach (`floor`) or a ceiling not to pass. */
  budget: 'floor' | 'ceiling'
  /** Whether its categories are the ones savings goals sum. */
  savingsGoal: boolean
  /** Whether a recurring rule of this type generates pending movements. */
  generatesPendings: boolean
}

export const MOVEMENT_TYPES: Readonly<Record<TransactionType, MovementTypeTraits>> = {
  income: {
    flow: 'in',
    destination: 'none',
    trade: false,
    spending: false,
    budget: 'floor',
    savingsGoal: false,
    generatesPendings: true,
  },
  expense: {
    flow: 'out',
    destination: 'none',
    trade: false,
    spending: true,
    budget: 'ceiling',
    savingsGoal: false,
    generatesPendings: true,
  },
  saving: {
    flow: 'transfer',
    destination: 'cash',
    trade: false,
    spending: false,
    budget: 'ceiling',
    savingsGoal: true,
    generatesPendings: true,
  },
  // Repeating purchases live in Inversión, not in the pending list.
  investment: {
    flow: 'out',
    destination: 'investment',
    trade: true,
    spending: false,
    budget: 'ceiling',
    savingsGoal: false,
    generatesPendings: false,
  },
}

/** The traits of a type; an unknown one (a string from the wire or storage) has none. */
export function movementType(type: string | null | undefined): MovementTypeTraits | undefined {
  return type && isTransactionType(type) ? MOVEMENT_TYPES[type] : undefined
}

/** Whether a movement of this type trades an instrument (see `MovementTypeTraits.trade`). */
export function isTrade(type: string | null | undefined): boolean {
  return movementType(type)?.trade ?? false
}

/** Whether a movement of this type is a transfer between two of the user's accounts. */
export function isTransfer(type: string | null | undefined): boolean {
  return movementType(type)?.flow === 'transfer'
}

/** Whether a movement of this type is spending (see `MovementTypeTraits.spending`). */
export function isSpending(type: string | null | undefined): boolean {
  return movementType(type)?.spending ?? false
}

/** Whether a movement of this type keeps a destination account at all. */
export function carriesDestination(type: string | null | undefined): boolean {
  const destination = movementType(type)?.destination
  return destination !== undefined && destination !== 'none'
}

/** Whether the form asks for a cash account as destination (see `MovementTypeTraits.destination`). */
export function hasCashDestination(type: string | null | undefined): boolean {
  return movementType(type)?.destination === 'cash'
}

/**
 * How the type moves the net: +1 for money in, −1 for money out, 0 for a
 * transfer. An unknown type counts as money out.
 */
export function netSign(type: string | null | undefined): 1 | -1 | 0 {
  const flow = movementType(type)?.flow
  return flow === 'in' ? 1 : flow === 'transfer' ? 0 : -1
}

/**
 * An ordered list of every movement type: one that leaves a type out does
 * not compile, so a new type cannot go missing from a list of all of them.
 */
export function everyMovementType<const T extends readonly TransactionType[]>(
  order: T & (Exclude<TransactionType, T[number]> extends never ? unknown : never),
): readonly TransactionType[] {
  return order
}

/** The types as options, in the order the labels record lists them. */
export function movementTypeOptions(
  labels: Readonly<Record<TransactionType, string>>,
): ReadonlyArray<{ value: TransactionType; label: string }> {
  return (Object.keys(labels) as TransactionType[]).map((value) => ({
    value,
    label: labels[value],
  }))
}

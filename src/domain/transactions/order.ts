import type { Transaction } from '../../scripts/types'

/**
 * The order movements were written in within each date. One the server has not confirmed yet (no
 * `version`; in the demo, all of them) goes after the confirmed ones, where the server's creation
 * time will leave it, and among several their place in the State, which is the queue's, decides.
 */
export function oldestFirst(a: Transaction, b: Transaction): number {
  const byDate = a.date.localeCompare(b.date)
  if (byDate) return byDate
  if (a.version === undefined || b.version === undefined) {
    return Number(a.version === undefined) - Number(b.version === undefined)
  }
  return (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id)
}

/** The movements from the last one written to the first, as the lists show them. */
export function latestFirst(transactions: readonly Transaction[]): Transaction[] {
  return transactions.toSorted(oldestFirst).reverse()
}

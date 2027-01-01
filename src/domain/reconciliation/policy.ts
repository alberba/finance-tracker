/**
 * Versioned reconciliation policy (#662).
 *
 * Window and tolerances are domain data, shared by preview, sync and any
 * provider adapter. Bump the version whenever a value changes so persisted
 * decisions and future previews can explain which policy produced them.
 */

export const RECONCILIATION_POLICY_VERSION = 1

export interface ReconciliationPolicy {
  version: number
  /** Natural days around an occurrence due date, before clamping to neighbours. */
  occurrenceWindowDays: number
  /** Maximum absolute cash-amount difference for a manual Movement candidate. */
  manualAmountTolerance: number
  /** Maximum difference in units, as a share of them, between what is typed and what was executed. */
  typedUnitsTolerance: number
  /** Accept the historical manual sale amount (gross + fee = net + 2 × fee). */
  manualSaleGrossFeeTolerance: boolean
}

export const DEFAULT_RECONCILIATION_POLICY: ReconciliationPolicy = {
  version: RECONCILIATION_POLICY_VERSION,
  occurrenceWindowDays: 3,
  manualAmountTolerance: 0.02,
  typedUnitsTolerance: 0.001,
  manualSaleGrossFeeTolerance: true,
}

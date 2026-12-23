import { asMonth, type Month } from '../../lib/month'

/**
 * The start of the month an opening has to come before: its titles are those held
 * then. January stands for the whole year («antes de 2026»).
 */
export interface OpeningBefore {
  year: number
  month: Month
}

/** The month that follows a month end (`monthEnd`). */
export function monthAfter(at: number): OpeningBefore {
  return { year: Math.floor(at / 12), month: asMonth((at % 12) + 1)! }
}

/**
 * The day to write an opening down with: 1 January, when no market opens, or the last
 * day of the month before. It counts from the account's start whatever its date, but a
 * split is only told apart when it comes after it.
 */
export function openingDate({ year, month }: OpeningBefore): string {
  if (month === 1) return `${year}-01-01`
  return new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10)
}

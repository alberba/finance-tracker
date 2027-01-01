import { accountingYear } from '../../domain/transactions/registry'
import { formatMonthName, formatMonthYear } from '../../lib/format'
import { ALL_MONTHS, type Month } from '../../lib/month'
import { keepUntouched } from '../../lib/changed-fields'
import type { OpeningBefore } from '../../domain/investment/opening'
import { movementTypeOptions } from '../../domain/transactions/movement-types'
import { monthFromISO } from '../../scripts/utils'

/** The movement types in the order the entry sheet offers them (DESIGN.md, Segmentado). */
export const ENTRY_TYPES = movementTypeOptions({
  expense: 'Gasto',
  income: 'Ingreso',
  saving: 'Ahorro',
  investment: 'Inversión',
})

/** The year that month counts in, or null when it is the date's own. */
export function otherAccountingYear(date: string, month: Month): number | null {
  const year = accountingYear({ date, month })
  return year === Number(date.slice(0, 4)) ? null : year
}

/** «Diciembre», or «Enero 2027» when that month counts in another year than the date's. */
export function accountingMonthLabel(date: string, month: Month): string {
  const year = otherAccountingYear(date, month)
  return year === null ? formatMonthName(month) : formatMonthYear(month, year)
}

/** The twelve months a movement of that date can count in, oldest first («Cuenta en el mes»). */
export function accountingMonthOptions(date: string): { value: Month; label: string }[] {
  const yearOf = (month: Month) => accountingYear({ date, month }) ?? 0
  return ALL_MONTHS.toSorted((a, b) => yearOf(a) - yearOf(b) || a - b).map((month) => ({
    value: month,
    label: accountingMonthLabel(date, month),
  }))
}

/**
 * The accounting month after a date change: it follows the new date only when
 * it was following the previous one, so an explicitly chosen month survives
 * later date edits in any order (#573).
 */
export function nextAccountingMonth(
  previousDate: string,
  previousMonth: Month,
  nextDate: string,
): Month {
  return previousMonth === monthFromISO(previousDate)
    ? (monthFromISO(nextDate) ?? previousMonth)
    : previousMonth
}

/**
 * `keepUntouched` for a form with a day and the month it counts in: a month that only follows its
 * day is not a change, so it neither replaces a chosen one nor stays behind when the day moves.
 */
export function keepUntouchedDated<T extends { date: string; month: Month }>(
  typed: T,
  opened: T,
  current: T,
  groups: readonly (readonly (keyof T & string)[])[],
): T {
  const chosen = (form: T) => ({
    ...form,
    month: form.month === monthFromISO(form.date) ? null : form.month,
  })
  const kept = keepUntouched(chosen(typed), chosen(opened), chosen(current), groups)
  return { ...kept, month: kept.month ?? monthFromISO(kept.date) ?? typed.month }
}

/** The account icon of the entry pickers. */
export const ACCOUNT_ICON =
  'M4 6h14a2 2 0 0 1 2 2v2M4 6a1 1 0 0 0-1 1v11a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-2M4 6l12-3 1 3M16 10h5v6h-5a3 3 0 0 1 0-6ZM16 13h.01'

/** A text field of the entry sheet, and its label: a tonal box that shows its focus in the border. */
export const ENTRY_FIELD_CLASS =
  'min-w-0 bg-panel2 border-transparent text-text focus-visible:border-accent/65 aria-invalid:border-loss rounded-[16px] min-h-12 w-full border px-group text-[16px] font-bold outline-2 outline-transparent'
export const ENTRY_LABEL_CLASS = 'text-muted grid min-w-0 gap-item text-[13px] font-bold'

/** «2026» or «noviembre de 2026»: what the titles of an opening come before. */
export function openingBeforeLabel({ year, month }: OpeningBefore): string {
  return month === 1 ? String(year) : `${formatMonthName(month).toLowerCase()} de ${year}`
}

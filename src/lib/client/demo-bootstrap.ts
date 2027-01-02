import type demoTemplate from '../../data/demo-bootstrap.json'
import { nextOccurrenceDate } from '../../domain/recurring/occurrences'
import { getFirstUpcomingChargeDate } from '../../scripts/subscriptions'
import type { RecurringFrequency, SubscriptionFrequency } from '../../scripts/types'
import { todayISO } from '../../scripts/utils'

export type DemoBootstrap = typeof demoTemplate

/**
 * El bootstrap de ejemplo, al día en `now`. La plantilla trae dos años
 * naturales completos: se mueve por años enteros hasta que el segundo es el de
 * `now`, así cada fecha conserva su día y su mes, y se quita lo que aún no ha
 * pasado. El año anterior queda siempre entero.
 */
export function demoBootstrapAt(template: DemoBootstrap, now: Date): DemoBootstrap {
  const today = todayISO(now)
  const currentYear = now.getFullYear()
  const templateYear = Math.max(...template.budgetEntries.map((entry) => entry.year))
  const years = currentYear - templateYear
  const moved = (date: string) => `${Number(date.slice(0, 4)) + years}${date.slice(4)}`
  const thisMonth = today.slice(0, 7)

  return {
    ...structuredClone(template),
    accounts: template.accounts.map((row) => ({ ...row, openingYear: row.openingYear + years })),
    transactions: template.transactions
      .map((row) => ({
        ...row,
        date: moved(row.date),
        subscriptionChargeDate: row.subscriptionChargeDate && moved(row.subscriptionChargeDate),
      }))
      .filter((row) => row.date <= today) as DemoBootstrap['transactions'],
    contributions: template.contributions
      .map((row) => ({ ...row, date: moved(row.date), portfolioDate: moved(row.portfolioDate) }))
      .filter((row) => row.date <= today),
    // Un mes se cierra cuando ha terminado.
    wealthSnapshots: template.wealthSnapshots
      .map((row) => ({ ...row, year: row.year + years, snapshotDate: moved(row.snapshotDate) }))
      .filter((row) => row.snapshotDate.slice(0, 7) < thisMonth),
    // El plan y los plazos sí miran al futuro.
    budgetEntries: template.budgetEntries.map((row) => ({ ...row, year: row.year + years })),
    goals: template.goals.map((row) => ({
      ...row,
      targetYear: row.targetYear && row.targetYear + years,
    })) as DemoBootstrap['goals'],
    recurringRules: template.recurringRules.map((row) => {
      const startDate = moved(row.startDate)
      return { ...row, startDate, ...ruleCalendar({ ...row, startDate }, today) }
    }),
    subscriptions: template.subscriptions.map((row) => {
      const startDate = moved(row.startDate)
      return { ...row, startDate, nextChargeDate: nextCharge({ ...row, startDate }, today) }
    }),
    instruments: template.instruments.map((row) => ({
      ...row,
      // La del mes en curso, recién consultada.
      quotes: row.quotes
        .filter((quote) => moved(quote.quotedAt).slice(0, 7) === thisMonth)
        .map((quote) => ({ ...quote, quotedAt: now.toISOString() })),
    })),
  }
}

/** La última vez que tocó la regla y la siguiente, ya después de `today`. */
function ruleCalendar(
  row: Pick<DemoBootstrap['recurringRules'][number], 'frequency' | 'interval' | 'startDate'>,
  today: string,
): { lastExecutionDate: string; nextRunDate: string } {
  const rule = { ...row, frequency: row.frequency as RecurringFrequency }
  let lastExecutionDate = rule.startDate
  let nextRunDate = nextOccurrenceDate(rule, lastExecutionDate)
  while (nextRunDate <= today) {
    lastExecutionDate = nextRunDate
    nextRunDate = nextOccurrenceDate(rule, lastExecutionDate)
  }
  return { lastExecutionDate, nextRunDate }
}

/** El primer cargo después de `today`: el de hoy ya habría generado su movimiento. */
function nextCharge(
  row: Pick<DemoBootstrap['subscriptions'][number], 'frequency' | 'startDate'>,
  today: string,
): string {
  const tomorrow = new Date(`${today}T00:00:00Z`)
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
  return getFirstUpcomingChargeDate(
    {
      frequency: row.frequency as SubscriptionFrequency,
      startDate: row.startDate,
      nextChargeDate: row.startDate,
    },
    tomorrow.toISOString().slice(0, 10),
  )
}

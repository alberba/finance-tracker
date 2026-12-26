/** The year of every opening balance from before accounts kept it (migration 0018). */
export const UNDATED_OPENING_YEAR = 2026

const YEAR = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Madrid', year: 'numeric' })

/** The calendar year of an instant in Spain, whatever the zone of the server. */
export function yearInSpain(instant: string): number {
  return Number(YEAR.format(new Date(instant)))
}

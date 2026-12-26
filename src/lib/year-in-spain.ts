const YEAR = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Madrid', year: 'numeric' })

/** The calendar year of an instant in Spain, whatever the zone of the server. */
export function yearInSpain(instant: string): number {
  return Number(YEAR.format(new Date(instant)))
}

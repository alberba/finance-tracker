/**
 * Pure local-date helpers for reconciliation (#662).
 *
 * The operation's execution date is the local date of its instant in its own
 * IANA zone, never the server clock. Calendar-day arithmetic uses UTC days so
 * DST changes never add or drop a day from a policy window.
 */

const DAY_MS = 86_400_000
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

export interface LocalDateTime {
  date: string
  time: string
}

/** Local date and time (`YYYY-MM-DD`, `HH:mm:ss`) of an instant in an IANA zone. */
export function localExecutionDateTime(
  executedAt: string | null | undefined,
  timeZone: string | null | undefined,
): LocalDateTime | null {
  if (!executedAt || !timeZone) return null
  const instant = Date.parse(executedAt)
  if (!Number.isFinite(instant)) return null
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(instant))
  } catch {
    return null
  }
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? ''
  const year = part('year')
  const month = part('month')
  const day = part('day')
  if (!year || !month || !day) return null
  return {
    date: `${year}-${month}-${day}`,
    time: `${part('hour')}:${part('minute')}:${part('second')}`,
  }
}

/** Whether a string is a real calendar date in `YYYY-MM-DD` form. */
export function isValidISODate(value: string | null | undefined): value is string {
  if (!value) return false
  const match = ISO_DATE.exec(value)
  if (!match) return false
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  return date.toISOString().slice(0, 10) === value
}

/** Days since the Unix epoch for a valid ISO date. */
export function isoDayNumber(value: string): number {
  const [year, month, day] = value.split('-').map(Number)
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS)
}

/** ISO date for a number of days since the Unix epoch. */
export function isoDateFromDayNumber(dayNumber: number): string {
  return new Date(dayNumber * DAY_MS).toISOString().slice(0, 10)
}

export function addISODays(value: string, days: number): string {
  return isoDateFromDayNumber(isoDayNumber(value) + days)
}

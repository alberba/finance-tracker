import { asMonth, type Month } from '../lib/month'
import { round2 } from '../lib/number'

export { round2 }

export function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}-${Date.now().toString(36)}`
}

/** Whether two names say the same: only case and spaces do not tell them apart. */
export function isSameName(a: string, b: string): boolean {
  const written = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
  return written(a) === written(b)
}

export function parseFloatSafe(value: unknown, fallback: number): number {
  const n = parseFloat(String(value ?? '').replace(',', '.'))
  return Number.isFinite(n) ? n : fallback
}

export function monthFromISO(value: unknown): Month | null {
  if (!value || typeof value !== 'string') {
    return null
  }

  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) {
    return null
  }

  return asMonth(Number(match[2]))
}

export function parseISODate(value: unknown): Date | null {
  const match = typeof value === 'string' ? value.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null
  if (!match) {
    return null
  }
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date
    : null
}

export function isValidISODate(value: unknown): boolean {
  return parseISODate(value) !== null
}

export function todayISO(now = new Date()): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

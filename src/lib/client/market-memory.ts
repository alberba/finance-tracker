import type { Quote } from '../../scripts/types'

/**
 * The last market data this device saw, per user: what the screens draw at once
 * while the provider answers. Only a head start: the fresh answer always
 * replaces it. It names the user's instruments, so logout forgets it.
 */

/** A quote and the source it was read from; another source makes it useless. */
export interface RememberedQuote {
  source: string
  quote: Quote
}

const PREFIX = 'finance-market:'

function read(userId: string, key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(`${PREFIX}${userId}:${key}`) ?? 'null')
  } catch {
    return null // Storage blocked or an unreadable entry: wait for the provider.
  }
}

function write(userId: string, key: string, value: unknown): void {
  try {
    localStorage.setItem(`${PREFIX}${userId}:${key}`, JSON.stringify(value))
  } catch {
    // Not remembered; the next visit waits for the provider.
  }
}

/** The month closes last seen under `key`; null when there are none. */
export function recallCloses(userId: string | null, key: string): number[] | null {
  const closes = userId ? read(userId, `closes:${key}`) : null
  return Array.isArray(closes) && closes.length > 0 && closes.every(Number.isFinite)
    ? (closes as number[])
    : null
}

export function rememberCloses(userId: string | null, key: string, closes: number[]): void {
  if (userId && closes.length) write(userId, `closes:${key}`, closes)
}

function isRememberedQuote(value: unknown): value is RememberedQuote {
  const { source, quote } = (value ?? {}) as Partial<RememberedQuote>
  return (
    typeof source === 'string' &&
    Number.isFinite(quote?.price) &&
    typeof quote?.currency === 'string' &&
    typeof quote.timestamp === 'string'
  )
}

/** The last quote of each instrument, by instrument id. */
export function recallQuotes(userId: string | null): Record<string, RememberedQuote> {
  const stored = userId ? read(userId, 'quotes') : null
  if (!stored || typeof stored !== 'object') return {}
  return Object.fromEntries(Object.entries(stored).filter(([, value]) => isRememberedQuote(value)))
}

export function rememberQuotes(
  userId: string | null,
  quotes: Record<string, RememberedQuote>,
): void {
  if (userId) write(userId, 'quotes', quotes)
}

/** Deletes everything remembered for a user who signs out. */
export function forgetMarket(userId: string): void {
  try {
    const own = `${PREFIX}${userId}:`
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(own)) localStorage.removeItem(key)
    }
  } catch {
    // Storage blocked: nothing was remembered either.
  }
}

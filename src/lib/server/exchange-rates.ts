/**
 * Exchange rates between any two currencies (#504).
 *
 * Every currency is kept against the euro and a pair is the cross of two of
 * them, so one saved row per currency and day serves every user whatever their
 * base currency. Yahoo first, the ECB behind it and, when neither answers, the
 * last saved rate, marked as stale. Never a made-up one: no rate is null.
 */

import { Deferred, Effect } from 'effect'

import * as exchangeRatesRepository from '../../db/repositories/exchange-rates'
import type { Database, DatabaseError } from '../../db/database'
import {
  isCurrencyCode,
  ratePair,
  type ExchangeRate,
  type ExchangeRates,
} from '../../domain/investment/exchange-rates'
import {
  addDays,
  ecbRates,
  isoDay,
  yahooRateAt,
  yahooRates,
  type EurRate,
} from './exchange-rate-sources'
import type { Http } from './http'

const PIVOT = 'EUR'
const SOURCES = [yahooRates, ecbRates]
/** The longest a market stays closed: an older rate is not that day's. */
const MAX_GAP_DAYS = 10
const TTL_MS = 2 * 60 * 1000
/** An operation this recent is priced with the live rate. */
const LIVE_MS = 5 * 60 * 1000

interface EurValue extends EurRate {
  stale: boolean
}

type RateEffect<A> = Effect.Effect<A, DatabaseError, Database | Http>

const liveCache = new Map<string, { expiresAt: number; value: EurValue }>()

const inFlight = new Map<string, Deferred.Deferred<EurValue | null, DatabaseError>>()

/** Forgets the live rates (tests). */
export function clearExchangeRateCache(): void {
  liveCache.clear()
}

/** Today's rate of each currency in `to`. A currency with no known rate is left out. */
export function loadCurrentRates(
  currencies: readonly string[],
  to: string,
): RateEffect<ExchangeRates> {
  return Effect.gen(function* () {
    const today = isoDay(Date.now())
    const pairs = yield* Effect.all(
      currencies
        .filter((from) => from !== to)
        .map((from) =>
          loadRatesOn(from, to, [today]).pipe(
            Effect.map(([rate]) => (rate ? [[ratePair(from, to), rate] as const] : [])),
          ),
        ),
      { concurrency: 'unbounded' },
    )
    return Object.fromEntries(pairs.flat())
  })
}

/**
 * The rate of a pair on each day, in the same order: the live one for today,
 * the closing one for a past day (the last with a market, on a weekend). Null
 * where it is not known, and for a day still to come.
 */
export function loadRatesOn(
  from: string,
  to: string,
  days: readonly string[],
): RateEffect<Array<ExchangeRate | null>> {
  return Effect.gen(function* () {
    const [source, target] = yield* Effect.all([eurValuesOn(from, days), eurValuesOn(to, days)], {
      concurrency: 'unbounded',
    })
    return days.map((day) => {
      const one = source.get(day)
      const other = target.get(day)
      if (!one || !other) return null
      return {
        rate: one.value / other.value,
        // The euro has every day: the older one is the day of the other currency.
        date: one.day < other.day ? one.day : other.day,
        stale: one.stale || other.stale,
      }
    })
  })
}

/**
 * The rates of a year's monthly closes, in their layout: the previous
 * December's first. Each month takes its last day's, and the current one today's.
 */
export function loadMonthEndRates(
  from: string,
  to: string,
  year: number,
  count: number,
): RateEffect<Array<ExchangeRate | null>> {
  return Effect.suspend(() => {
    const today = isoDay(Date.now())
    const days = Array.from({ length: count }, (_, month) => {
      const lastDay = isoDay(Date.UTC(year, month, 0))
      return lastDay < today ? lastDay : today
    })
    return loadRatesOn(from, to, days)
  })
}

/**
 * The rate to propose for an operation (#694): the nearest to its instant or,
 * without intraday prices, its day's. Without a known time there is only the
 * day. Null when it is not known; a late one is not proposed either, because
 * it would be saved for good as if it were the operation's.
 */
export function loadOperationRate(
  from: string,
  to: string,
  { day, instant }: { day: string; instant: number | null },
): RateEffect<ExchangeRate | null> {
  return Effect.gen(function* () {
    const now = Date.now()
    if (instant !== null && now - instant > LIVE_MS) {
      const [source, target] = yield* Effect.all(
        [eurValueAt(from, instant), eurValueAt(to, instant)],
        { concurrency: 'unbounded' },
      )
      if (source && target) {
        return {
          rate: source.value / target.value,
          date: source.day < target.day ? source.day : target.day,
          stale: false,
        }
      }
    }
    // The rates go by UTC days: past midnight, whoever asks may already be in the
    // next one, whose rate comes after the operation.
    const utcDay = instant === null ? day : isoDay(instant)
    const known = utcDay < day ? utcDay : day
    const [rate] = yield* loadRatesOn(from, to, [known])
    return rate && !rate.stale ? rate : null
  })
}

function eurValueAt(currency: string, instant: number): Effect.Effect<EurRate | null> {
  if (!isCurrencyCode(currency)) return Effect.succeed(null)
  if (currency === PIVOT) return Effect.succeed({ day: isoDay(instant), value: 1 })
  return yahooRateAt(currency, instant).pipe(Effect.catch(() => Effect.succeed(null)))
}

function eurValuesOn(
  currency: string,
  days: readonly string[],
): RateEffect<ReadonlyMap<string, EurValue>> {
  return Effect.gen(function* () {
    // The only door to the sources: nothing but a currency code goes through it.
    if (!isCurrencyCode(currency)) return new Map()
    if (currency === PIVOT) {
      return new Map(days.map((day) => [day, { day, value: 1, stale: false }]))
    }
    const today = isoDay(Date.now())
    const values = new Map(
      yield* closedValues(currency, [...new Set(days.filter((day) => day < today))]),
    )
    if (days.includes(today)) {
      const live = yield* liveValue(currency, today)
      if (live) values.set(today, live)
    }
    return values
  })
}

/**
 * Today's value, from memory or loaded once for everyone asking at the same
 * time. The load runs on its own: whoever started it can be interrupted
 * without leaving the others waiting.
 */
function liveValue(currency: string, today: string): RateEffect<EurValue | null> {
  return Effect.suspend(() => {
    const cached = liveCache.get(currency)
    if (cached && cached.expiresAt > Date.now()) return Effect.succeed(cached.value)
    const pending = inFlight.get(currency)
    if (pending) return Deferred.await(pending)

    const shared = Deferred.makeUnsafe<EurValue | null, DatabaseError>()
    inFlight.set(currency, shared)
    const load = loadLiveValue(currency, today).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          inFlight.delete(currency)
          Deferred.doneUnsafe(shared, exit)
        }),
      ),
    )
    return Effect.forkDetach(load, { startImmediately: true }).pipe(
      Effect.andThen(Deferred.await(shared)),
    )
  })
}

/** Today's value from a source or, when none answers, the last saved. */
function loadLiveValue(currency: string, today: string): RateEffect<EurValue | null> {
  return Effect.gen(function* () {
    let found: EurRate | null = null
    for (const source of SOURCES) {
      const answer = yield* source.latest(currency).pipe(Effect.catch(() => Effect.succeed(null)))
      found = answer && rateFor([answer], today)
      if (found) break
    }
    if (found) {
      yield* exchangeRatesRepository.save({
        currency,
        day: today,
        eurValue: found.value,
        quotedOn: found.day,
        final: false,
      })
    }
    const saved = found ? null : yield* exchangeRatesRepository.getLatest(currency, today)
    const value: EurValue | null = found
      ? { ...found, stale: false }
      : saved
        ? { day: saved.quotedOn, value: saved.eurValue, stale: true }
        : null
    if (value) liveCache.set(currency, { expiresAt: Date.now() + TTL_MS, value })
    return value
  })
}

/** The values of days already over: the saved ones, and only the rest from the sources. */
function closedValues(
  currency: string,
  days: readonly string[],
): RateEffect<Map<string, EurValue>> {
  return Effect.gen(function* () {
    const values = new Map<string, EurValue>()
    if (!days.length) return values
    for (const row of yield* exchangeRatesRepository.listFinal(currency, [...days])) {
      values.set(row.day, { day: row.quotedOn, value: row.eurValue, stale: false })
    }

    const late = new Map<string, EurRate>()
    for (const source of SOURCES) {
      const missing = days.filter((day) => !values.has(day)).toSorted()
      if (!missing.length) return values
      const rates = yield* source
        .history(currency, addDays(missing[0], -MAX_GAP_DAYS), missing.at(-1)!)
        .pipe(Effect.catch(() => Effect.succeed<EurRate[]>([])))
      for (const day of missing) {
        const found = rateFor(rates, day)
        if (!found) continue
        if (found.day < lastMarketDay(day)) {
          // The source still lacks that day's: the next request may have it.
          if (found.day > (late.get(day)?.day ?? '')) late.set(day, found)
          continue
        }
        yield* exchangeRatesRepository.save({
          currency,
          day,
          eurValue: found.value,
          quotedOn: found.day,
          final: true,
        })
        values.set(day, { ...found, stale: false })
      }
    }

    for (const day of days.filter((candidate) => !values.has(candidate))) {
      const saved = yield* exchangeRatesRepository.getLatest(currency, day)
      const known = [
        ...(saved ? [{ day: saved.quotedOn, value: saved.eurValue }] : []),
        ...(late.has(day) ? [late.get(day)!] : []),
      ].toSorted((a, b) => a.day.localeCompare(b.day))
      const found = rateFor(known, day)
      if (found) values.set(day, { ...found, stale: true })
    }
    return values
  })
}

/** The last day up to one with a currency market: not on weekends, Christmas or New Year. */
function lastMarketDay(day: string): string {
  let last = day
  while ([0, 6].includes(new Date(last).getUTCDay()) || /-(12-25|01-01)$/.test(last)) {
    last = addDays(last, -1)
  }
  return last
}

/** The last rate up to a day, unless it is too old to be that day's. */
function rateFor(rates: readonly EurRate[], day: string): EurRate | null {
  const last = rates.filter((rate) => rate.day <= day).at(-1)
  return last && last.day >= addDays(day, -MAX_GAP_DAYS) ? last : null
}

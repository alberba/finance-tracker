import { Effect } from 'effect'

import type { Database, DatabaseError } from '../../db/database'
import type { Benchmark, BenchmarkCloses } from '../../domain/investment/benchmarks'
import { yahooQuoteSymbol } from '../../domain/investment/symbol-matching'
import type { InstrumentQuoteSource } from '../../scripts/types'
import { loadRatesOn } from './exchange-rates'
import type { Http } from './http'
import { MarketQuoteError } from './market-data'
import { fetchMorningstarCloses, morningstarId, type MorningstarId } from './morningstar'
import { providerCurrency } from './provider-currency'
import { yahooFinance } from './yahoo-finance'

// Closes of a market index or an instrument for one year: the close of
// the previous December (the year's opening point), then each month close up to
// the current month, whose close is the latest price. They change at most once a
// day for past months, so they are kept in memory for a few hours.

const TTL_MS = 6 * 60 * 60 * 1000
/** A month end still without its last price: it comes out within hours or days. */
const UNSETTLED_TTL_MS = 10 * 60 * 1000
/** Splits of years ago do not change, and the year's own come with its prices. */
const SPLITS_TTL_MS = 24 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
/** The longest an exchange stays closed. */
const MAX_CLOSED_MS = 10 * DAY_MS
const benchmarkCache = new Map<string, { at: number; series: BenchmarkSeries }>()
const instrumentCache = new Map<string, { at: number; series: CloseSeries }>()
const splitsCache = new Map<string, { at: number; ratios: SplitRatios }>()

/** Each split by its ISO day, as titles after to titles before: «10:1», or «1:10» for a reverse one. */
type SplitRatios = Record<string, string>

export interface BenchmarkSeries extends BenchmarkCloses {
  /** A rate is missing or late: ask again soon. */
  unsettled?: true
}

/** Monthly closes and the currency they are in, pence already turned into pounds. */
export interface CloseSeries {
  /**
   * The previous December first; null where the month has no price. In today's
   * units: restated for every later split, never for dividends.
   */
  closes: Array<number | null>
  currency: string
  /** Positions in `closes` whose price may not be that of the month's last session. */
  lateCloses?: number[]
  /** ISO days of every split it has had; null when they could not be read. */
  splits: string[] | null
  /** What each of those splits was; apart, so that a tab from before it was sent still reads the days. */
  splitRatios?: SplitRatios
  /** A price at the turn of a month is still to come: ask again soon. */
  unsettled?: true
}

/** Forgets every cached close (tests). */
export function clearClosesCache(): void {
  benchmarkCache.clear()
  instrumentCache.clear()
  splitsCache.clear()
}

/**
 * An index's prices of a year in `base`, each at its day's rate. Dividends included: they are read
 * as a return, not as a price.
 */
export function loadBenchmarkCloses(
  benchmark: Benchmark,
  year: number,
  base: string,
): Effect.Effect<BenchmarkSeries, MarketQuoteError | DatabaseError, Database | Http> {
  return Effect.gen(function* () {
    const key = `${benchmark.symbol}:${year}:${base}`
    const hit = benchmarkCache.get(key)
    if (hit && Date.now() - hit.at < (hit.series.unsettled ? UNSETTLED_TTL_MS : TTL_MS)) {
      return hit.series
    }
    const { meta, quotes } = yield* yahooChart(benchmark.symbol, benchmark.name, {
      period1: `${year - 1}-12-01`,
      period2: `${year + 1}-01-01`,
      interval: '1d',
    })
    const { code: currency, scale } = providerCurrency(meta?.currency, 'EUR')
    const dayOf = dayIn(meta?.exchangeTimezoneName)
    const sessions = quotes.map(({ date, close, adjclose }) => ({
      day: dayOf(date),
      close: adjclose ?? close,
    }))
    // The newest session has no close of its own for hours: the last price stands for it.
    if (meta?.regularMarketTime && meta.regularMarketPrice !== undefined) {
      sessions.push({ day: dayOf(meta.regularMarketTime), close: meta.regularMarketPrice })
    }
    const days = benchmarkDays(sessions, year, isoDay(new Date()))
    const rates =
      currency === base
        ? null
        : yield* loadRatesOn(
            currency,
            base,
            days.map(({ day }) => day),
          )
    const series: BenchmarkSeries = {
      ...benchmarkSeries(
        days.map(({ day, close }, index) => {
          const rate = rates ? (rates[index]?.rate ?? null) : 1
          return { day, close: close === null || rate === null ? null : close * scale * rate }
        }),
        year,
      ),
      ...(rates?.some((rate) => !rate || rate.stale) ? { unsettled: true as const } : {}),
    }
    benchmarkCache.set(key, { at: Date.now(), series })
    return series
  })
}

/**
 * Every day from the previous 31 December to `today`, with the last close up to it. A month
 * without any price ends the list, unless it has just begun and no market has opened in it yet.
 */
function benchmarkDays(sessions: readonly Session[], year: number, today: string): Session[] {
  const closes = new Map<string, number>()
  for (const { day, close } of sessions) {
    if (close !== null && Number.isFinite(close)) closes.set(day, close)
  }
  const months = new Set([...closes.keys()].map((day) => monthIndex(day, year)))
  const newest = [...closes.keys()]
    .filter((day) => day <= today)
    .toSorted()
    .at(-1)
  if (newest && Date.parse(today) - Date.parse(newest) <= MAX_CLOSED_MS) {
    months.add(monthIndex(today, year))
  }
  let count = 0
  while (count <= 12 && months.has(count)) count++
  if (!count) return []

  const opening = monthEndDay(year, 0)
  const before = [...closes.keys()].filter((day) => day <= opening).toSorted()
  let last = closes.get(before.at(-1)!)!
  const end = monthEndDay(year, count - 1)
  const until = end < today ? end : today
  const days: Session[] = []
  for (let index = 0; ; index++) {
    const day = isoDay(new Date(Date.UTC(year, 0, index)))
    if (day > until) return days
    last = closes.get(day) ?? last
    days.push({ day, close: last })
  }
}

/** The month ends of those days, up to the first one without a price, and the days up to it. */
function benchmarkSeries(days: readonly Session[], year: number): BenchmarkCloses {
  const closes: number[] = []
  while (closes.length <= 12) {
    const end = monthEndDay(year, closes.length)
    const close = (days.find(({ day }) => day === end) ?? days.at(-1))?.close
    if (close === null || close === undefined) break
    closes.push(close)
    if (!days.some(({ day }) => day > end)) break
  }
  return {
    closes,
    // Seven figures are plenty for a ratio and halve what is sent.
    daily: days.map(({ close }) => (close === null ? null : Number(close.toPrecision(7)))),
  }
}

/**
 * What one unit of an instrument was worth on each month end, from its daily
 * prices. Yahoo first; a fund takes from Morningstar the months Yahoo does not
 * know for sure, or all of them.
 */
export function loadInstrumentCloses(
  instrument: InstrumentQuoteSource,
  year: number,
): Effect.Effect<CloseSeries, MarketQuoteError, Http> {
  return Effect.suspend(() => {
    const now = new Date()
    const ticker = yahooQuoteSymbol(instrument)
    const key = `${ticker}:${instrument.type}:${instrument.currency}:${year}`
    const hit = instrumentCache.get(key)
    if (hit && now.getTime() - hit.at < (hit.series.unsettled ? UNSETTLED_TTL_MS : TTL_MS)) {
      return Effect.succeed(hit.series)
    }

    const fund = morningstarId(instrument)
    const fromYahoo = yahooSeries(instrument, ticker, year, now)
    const series = fund
      ? fromYahoo.pipe(
          Effect.catch(() => Effect.succeed(null)),
          Effect.flatMap((yahoo) => {
            // The month in progress is the only one that can be missing its last price.
            const elapsed = Math.min(13, monthIndex(isoDay(now), year))
            if (yahoo && knownMonths(yahoo) >= elapsed) return Effect.succeed(yahoo)
            return morningstarSeries(fund, year, now).pipe(
              Effect.map((other) => (yahoo ? mergeFund(yahoo, other) : other)),
              // Morningstar may answer next time.
              Effect.catch((error) =>
                yahoo
                  ? Effect.succeed<CloseSeries>({ ...yahoo, unsettled: true })
                  : Effect.fail(error),
              ),
            )
          }),
        )
      : fromYahoo
    return series.pipe(
      Effect.tap((loaded) =>
        Effect.sync(() => instrumentCache.set(key, { at: now.getTime(), series: loaded })),
      ),
    )
  })
}

/** Months with a price that is surely their last. */
const knownMonths = ({ closes, lateCloses = [] }: CloseSeries) =>
  closes.filter((close, index) => close !== null && !lateCloses.includes(index)).length

/** A fund's two series: month by month, Morningstar's price where only it is sure. */
function mergeFund(yahoo: CloseSeries, other: CloseSeries): CloseSeries {
  if (yahoo.currency !== other.currency) {
    return knownMonths(yahoo) >= knownMonths(other) ? yahoo : other
  }
  const isSure = ({ closes, lateCloses = [] }: CloseSeries, index: number) =>
    (closes[index] ?? null) !== null && !lateCloses.includes(index)
  const length = Math.max(yahoo.closes.length, other.closes.length)
  const months = Array.from({ length }, (_, index) => index)
  const lateCloses = months.filter((index) => !isSure(yahoo, index) && !isSure(other, index))
  const closes = months.map((index) => {
    const [first, second] =
      !isSure(yahoo, index) && isSure(other, index) ? [other, yahoo] : [yahoo, other]
    return first.closes[index] ?? second.closes[index] ?? null
  })
  const late = lateCloses.filter((index) => closes[index] !== null)
  return {
    closes,
    currency: yahoo.currency,
    splits: yahoo.splits,
    splitRatios: yahoo.splitRatios,
    ...(late.length ? { lateCloses: late } : {}),
    // Morningstar's months are the ones that decide whether something is still to come.
    ...(yahoo.splits === null || other.unsettled ? { unsettled: true as const } : {}),
  }
}

function yahooSeries(
  instrument: InstrumentQuoteSource,
  ticker: string,
  year: number,
  now: Date,
): Effect.Effect<CloseSeries, MarketQuoteError> {
  // Some days into the next year: a later session tells which one was the last.
  const daily = yahooChart(ticker, instrument.symbol, {
    period1: `${year - 1}-12-01`,
    period2: `${year + 1}-01-11`,
    interval: '1d',
  })
  return Effect.all(
    [daily, instrument.type === 'crypto' ? Effect.succeed({}) : loadSplits(instrument, ticker)],
    { concurrency: 'unbounded' },
  ).pipe(
    Effect.map(([{ meta, quotes, events }, splits]) => {
      const { code: currency, scale } = providerCurrency(meta?.currency, instrument.currency)
      const dayOf = dayIn(meta?.exchangeTimezoneName)
      const sessions = quotes.map(({ date, close }) => ({ day: dayOf(date), close }))
      // The newest session has no close of its own for hours: the last price stands for it.
      const { regularMarketTime: lastTradeAt, regularMarketPrice: lastPrice } = meta ?? {}
      if (lastTradeAt && lastPrice !== undefined) {
        sessions.push({ day: dayOf(lastTradeAt), close: lastPrice })
      }
      const session = meta?.currentTradingPeriod?.regular
      const today = dayOf(now)
      const isOver = (day: string) =>
        day < today ||
        (session !== undefined &&
          (dayOf(session.start) > day || now.getTime() >= session.end.getTime() + QUOTE_DELAY_MS))
      return toSeries(sessions, {
        year,
        today,
        isOver,
        currency,
        scale,
        everyDay: instrument.type === 'crypto',
        // It lists funds on a German exchange, closed on days the fund does have a price.
        ownCalendar: instrument.type !== 'fund',
        splits: splits && { ...splits, ...ratiosByDay(events?.splits, dayOf) },
      })
    }),
  )
}

/** Exchanges reach Yahoo up to 20 minutes late: only then is the last price the close. */
const QUOTE_DELAY_MS = 30 * 60 * 1000

/** Every split of a ticker, in one request; null when Yahoo does not answer. */
function loadSplits(
  instrument: InstrumentQuoteSource,
  ticker: string,
): Effect.Effect<SplitRatios | null> {
  const hit = splitsCache.get(ticker)
  if (hit && Date.now() - hit.at < SPLITS_TTL_MS) return Effect.succeed(hit.ratios)
  return yahooChart(ticker, instrument.symbol, { period1: '1970-01-01', interval: '3mo' }).pipe(
    Effect.map(({ meta, events }) => {
      const ratios = ratiosByDay(events?.splits, dayIn(meta?.exchangeTimezoneName))
      splitsCache.set(ticker, { at: Date.now(), ratios })
      return ratios
    }),
    Effect.catch(() => Effect.succeed(null)),
  )
}

const ratiosByDay = (
  splits: ReadonlyArray<{ date: Date; numerator: number; denominator: number }> = [],
  dayOf: (date: Date) => string,
): SplitRatios =>
  Object.fromEntries(
    splits.map(({ date, numerator, denominator }) => [dayOf(date), `${numerator}:${denominator}`]),
  )

function morningstarSeries(
  fund: MorningstarId,
  year: number,
  now: Date,
): Effect.Effect<CloseSeries, MarketQuoteError, Http> {
  return fetchMorningstarCloses(fund, `${year - 1}-12-01`, 'daily').pipe(
    Effect.map((points) =>
      toSeries(
        points.map(({ t, close }) => ({ day: isoDay(new Date(t)), close })),
        {
          year,
          today: isoDay(now),
          // A net asset value is only published once its day is over.
          isOver: () => true,
          currency: 'EUR',
          scale: 1,
          everyDay: false,
          ownCalendar: true,
          splits: {},
        },
      ),
    ),
    Effect.mapError((error) => new MarketQuoteError({ message: error.message })),
  )
}

/** A day the market opened, in its own calendar; `close` is null when Yahoo lacks its price. */
interface Session {
  day: string
  close: number | null
}

/**
 * Each month's last known price, and which of them may not be the month's
 * close: a session without a price came after it, it is not over yet, or no
 * later session proves it was the last.
 */
function toSeries(
  sessions: readonly Session[],
  {
    year,
    today,
    isOver,
    currency,
    scale,
    everyDay,
    ownCalendar,
    splits,
  }: {
    year: number
    today: string
    isOver: (day: string) => boolean
    currency: string
    scale: number
    /** It trades on weekends too. */
    everyDay: boolean
    /** The days without a session are its own holidays, not those of another market. */
    ownCalendar: boolean
    splits: SplitRatios | null
  },
): CloseSeries {
  const lastSession = new Map<number, string>()
  const lastPrice = new Map<number, { day: string; close: number }>()
  for (const { day, close } of sessions) {
    const index = monthIndex(day, year)
    if (day >= (lastSession.get(index) ?? '')) lastSession.set(index, day)
    if (close === null || !Number.isFinite(close)) continue
    if (day >= (lastPrice.get(index)?.day ?? '')) lastPrice.set(index, { day, close })
  }
  const newest = Math.max(-1, ...lastSession.keys())

  const isClose = (index: number, day: string) => {
    if (day !== lastSession.get(index) || !isOver(day)) return false
    const lastPossible = lastTradingDay(year, index, everyDay)
    if (day >= lastPossible) return true
    // It closed on the last days of the month; much longer without a price is a halt.
    return ownCalendar && newest > index && Date.parse(lastPossible) - Date.parse(day) <= 7 * DAY_MS
  }

  const count = Math.max(-1, ...[...lastPrice.keys()].filter((index) => index <= 12)) + 1
  const closes: Array<number | null> = []
  const lateCloses: number[] = []
  for (let index = 0; index < count; index++) {
    const price = lastPrice.get(index)
    closes.push(price ? price.close * scale : null)
    if (price && !isClose(index, price.day)) lateCloses.push(index)
  }
  // Around the turn of the month the answer changes within hours.
  const current = monthIndex(today, year)
  const turning =
    current <= 12 && Date.parse(monthEndDay(year, current)) - Date.parse(today) <= 3 * DAY_MS
  const recent = lateCloses.includes(current - 1)
  // A month already over with no price, once it had begun to have them.
  const first = Math.max(
    0,
    closes.findIndex((close) => close !== null),
  )
  const missing = Array.from({ length: Math.min(13, current) }, (_, index) => index).some(
    (index) => index >= first && (closes[index] ?? null) === null,
  )
  return {
    closes,
    currency,
    splits: splits && Object.keys(splits).toSorted(),
    ...(splits && { splitRatios: splits }),
    ...(lateCloses.length ? { lateCloses } : {}),
    ...(splits === null || recent || missing || (turning && lateCloses.includes(current))
      ? { unsettled: true as const }
      : {}),
  }
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10)

const monthEndDay = (year: number, index: number) => isoDay(new Date(Date.UTC(year, index, 0)))

/** The last day of a month a market can open. */
function lastTradingDay(year: number, index: number, everyDay: boolean): string {
  const end = new Date(Date.UTC(year, index, 0))
  while (!everyDay && (end.getUTCDay() === 0 || end.getUTCDay() === 6)) {
    end.setUTCDate(end.getUTCDate() - 1)
  }
  return isoDay(end)
}

/** The calendar day of an instant where the exchange is. */
function dayIn(timeZone = 'UTC'): (date: Date) => string {
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone })
  return (date) => format.format(date)
}

/** Months since the previous December. */
function monthIndex(day: string, year: number): number {
  return (Number(day.slice(0, 4)) - year) * 12 + Number(day.slice(5, 7))
}

function yahooChart(
  ticker: string,
  name: string,
  options: { period1: string; period2?: string; interval: '1d' | '3mo' },
) {
  return Effect.tryPromise({
    try: () => yahooFinance.chart(ticker, options),
    catch: () => new MarketQuoteError({ message: `No se pudo consultar ${name}.` }),
  })
}

/**
 * Where exchange rates come from (#504): Yahoo, which already serves the
 * quotes, and the European Central Bank behind it. Both answer what one unit of
 * a currency is worth in euros, day by day. Only the currency code leaves the
 * server.
 */

import { Data, Effect } from 'effect'

import { Http } from './http'
import { yahooFinance } from './yahoo-finance'

/** What one unit of a currency was worth in euros on a day. */
export interface EurRate {
  /** ISO day. */
  day: string
  value: number
}

export class ExchangeRateError extends Data.TaggedError('ExchangeRateError')<{
  message: string
}> {}

export interface ExchangeRateSource {
  /** The rate right now or, in the ECB's case, the last one published. */
  latest(currency: string): Effect.Effect<EurRate, ExchangeRateError, Http>
  /** The daily rates between two days, both included, in order. */
  history(
    currency: string,
    from: string,
    to: string,
  ): Effect.Effect<EurRate[], ExchangeRateError, Http>
}

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const ECB_TIMEOUT_MS = 5_000
const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref'
/** Days back the short ECB file surely covers; before them, the full one (some MB). */
const ECB_SHORT_FILE_DAYS = 80

export const isoDay = (instant: number | Date): string =>
  new Date(instant).toISOString().slice(0, 10)

export const addDays = (day: string, days: number): string =>
  isoDay(Date.parse(day) + days * DAY_MS)

const yahooTicker = (currency: string) => `${currency}EUR=X`
const yahooError = (currency: string) => () =>
  new ExchangeRateError({ message: `Yahoo no dio el cambio de ${currency} a EUR.` })

const isRate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

export const yahooRates: ExchangeRateSource = {
  latest: (currency) =>
    Effect.tryPromise({
      try: () => yahooFinance.quote(yahooTicker(currency)),
      catch: yahooError(currency),
    }).pipe(
      Effect.flatMap((quote) => {
        const value = quote?.regularMarketPrice
        const time = quote?.regularMarketTime
        return isRate(value) && time instanceof Date
          ? Effect.succeed({ day: isoDay(time), value })
          : Effect.fail(yahooError(currency)())
      }),
    ),
  history: (currency, from, to) =>
    Effect.tryPromise({
      try: () =>
        yahooFinance.chart(yahooTicker(currency), {
          period1: from,
          period2: addDays(to, 1),
          interval: '1d',
        }),
      catch: yahooError(currency),
    }).pipe(
      Effect.map(({ quotes }) =>
        quotes.flatMap((bar) =>
          // A day's bar starts at midnight in London, which in summer is still
          // the day before in UTC: half a day forward puts it back in its day.
          isRate(bar.close)
            ? [{ day: isoDay(bar.date.getTime() + DAY_MS / 2), value: bar.close }]
            : [],
        ),
      ),
    ),
}

/** How far back Yahoo keeps each intraday interval, finest first, with some margin. */
const INTRADAY = [
  { interval: '1m', days: 7 },
  { interval: '5m', days: 58 },
  { interval: '1h', days: 728 },
] as const
/** Without a price for longer than this, the market was closed: the next one comes after reopening. */
const MAX_INTRADAY_GAP_MS = HOUR_MS

/**
 * The rate nearest to an instant (#694) or, with the market closed, the last one
 * before it. Fails without one in the hour before: it had been closed for longer,
 * or the instant is older than what Yahoo keeps.
 */
export function yahooRateAt(
  currency: string,
  instant: number,
): Effect.Effect<EurRate, ExchangeRateError> {
  return Effect.gen(function* () {
    const age = Date.now() - instant
    const source = INTRADAY.find(({ days }) => age < days * DAY_MS)
    if (!source) return yield* Effect.fail(yahooError(currency)())
    const { quotes } = yield* Effect.tryPromise({
      try: () =>
        yahooFinance.chart(yahooTicker(currency), {
          period1: new Date(instant - 2 * HOUR_MS),
          period2: new Date(instant + 2 * HOUR_MS),
          interval: source.interval,
        }),
      catch: yahooError(currency),
    })
    // A bar's opening price is the one at its own instant.
    const prices = quotes
      .flatMap(({ date, open }) => (isRate(open) ? [{ time: date.getTime(), value: open }] : []))
      .toSorted((a, b) => a.time - b.time)
    const previous = prices.findLast(({ time }) => time <= instant)
    const next = prices.find(({ time }) => time > instant)
    if (!previous || instant - previous.time > MAX_INTRADAY_GAP_MS) {
      return yield* Effect.fail(yahooError(currency)())
    }
    const nearest = next && next.time - instant < instant - previous.time ? next : previous
    return { day: isoDay(nearest.time), value: nearest.value }
  })
}

export const ecbRates: ExchangeRateSource = {
  latest: (currency) =>
    fetchEcb('eurofxref-daily.xml').pipe(
      Effect.flatMap((xml) => {
        const last = parseEcbRates(xml, currency).at(-1)
        return last
          ? Effect.succeed(last)
          : Effect.fail(new ExchangeRateError({ message: `El BCE no publica ${currency}.` }))
      }),
    ),
  history: (currency, from, to) =>
    fetchEcb(
      from >= addDays(isoDay(Date.now()), -ECB_SHORT_FILE_DAYS)
        ? 'eurofxref-hist-90d.xml'
        : 'eurofxref-hist.xml',
    ).pipe(
      Effect.map((xml) =>
        parseEcbRates(xml, currency).filter((rate) => rate.day >= from && rate.day <= to),
      ),
    ),
}

/** The ECB gives units of each currency per euro, one block per day: here inverted and in order. */
function parseEcbRates(xml: string, currency: string): EurRate[] {
  const entry = new RegExp(`currency=["']${currency}["']\\s+rate=["']([\\d.]+)["']`)
  return xml
    .split(/<Cube\s+time=/)
    .slice(1)
    .flatMap((block) => {
      const day = block.match(/^["'](\d{4}-\d{2}-\d{2})["']/)?.[1]
      const perEuro = Number(block.match(entry)?.[1])
      return day && isRate(perEuro) ? [{ day, value: 1 / perEuro }] : []
    })
    .toSorted((a, b) => a.day.localeCompare(b.day))
}

function fetchEcb(file: string): Effect.Effect<string, ExchangeRateError, Http> {
  const failed = () => new ExchangeRateError({ message: 'No se pudo consultar el BCE.' })
  return Effect.gen(function* () {
    const http = yield* Http
    return yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await http.request(`${ECB_URL}/${file}`, { signal })
        if (!response.ok) throw new Error(`El BCE respondió ${response.status}`)
        return response.text()
      },
      catch: failed,
    }).pipe(
      Effect.timeout(`${ECB_TIMEOUT_MS} millis`),
      Effect.catchTag('TimeoutError', () => Effect.fail(failed())),
    )
  })
}

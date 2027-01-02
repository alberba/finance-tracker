import { Effect } from 'effect'

import type { BenchmarkCloses } from '../domain/investment/benchmarks'
import type { ExchangeRate, ExchangeRates } from '../domain/investment/exchange-rates'
import type { InstrumentCloses } from '../domain/investment/month-end-prices'
import type { PriceHistory, PriceRange } from '../domain/investment/price-history'
import type { SymbolCandidate } from '../domain/investment/ticker-suggestion'
import type { Instrument, InstrumentQuoteSource, Quote } from '../scripts/types'
import { isDemoMode } from '../scripts/demo-mode'
import { requestApiJson } from '../lib/client/api-client'
import { ApiClientError } from '../lib/client/api-error'
import type { ClientHttp } from '../lib/client/http'

/** The most instruments `/api/market/quotes` answers in one request. */
const QUOTES_PER_REQUEST = 50

/** The quotes of the instruments with a source; fails only when no request is answered. */
export const fetchMarketQuotes = (
  instruments: Instrument[],
  fallbackQuotes: Record<string, Quote>,
): Effect.Effect<Record<string, Quote>, ApiClientError, ClientHttp> => {
  if (!instruments.length) return Effect.succeed({})
  if (isDemoMode()) return Effect.succeed(fallbackQuotes)
  // Sin fuente no hay cotización que pedir (#622): se valora a la última operación.
  const sourced = instruments.filter((instrument) => instrument.provider)
  if (!sourced.length) return Effect.succeed({})

  const batches: Instrument[][] = []
  for (let start = 0; start < sourced.length; start += QUOTES_PER_REQUEST) {
    batches.push(sourced.slice(start, start + QUOTES_PER_REQUEST))
  }
  return Effect.partition(batches, (batch) => requestQuotes(batch, fallbackQuotes), {
    concurrency: 'unbounded',
  }).pipe(
    Effect.flatMap(([answered, failed]) =>
      answered.length ? Effect.succeed(Object.assign({}, ...answered)) : Effect.fail(failed[0]),
    ),
  )
}

function requestQuotes(
  instruments: Instrument[],
  fallbackQuotes: Record<string, Quote>,
): Effect.Effect<Record<string, Quote>, ApiClientError, ClientHttp> {
  const own = instruments.flatMap(({ id }) =>
    fallbackQuotes[id] ? [[id, fallbackQuotes[id]] as const] : [],
  )
  return requestApiJson<{ quotes?: Record<string, Quote> }>('/api/market/quotes', {
    method: 'POST',
    body: { instruments, fallbackQuotes: Object.fromEntries(own) },
    fallbackMessage: 'No se pudieron cargar las cotizaciones',
  }).pipe(Effect.map((body) => body.quotes || {}))
}

/** Today's rate of each currency in `to`; a pair with no known rate is missing. None in demo mode. */
export const fetchExchangeRates = (
  from: readonly string[],
  to: string,
): Effect.Effect<ExchangeRates, ApiClientError, ClientHttp> => {
  if (!from.length || isDemoMode()) return Effect.succeed({})

  const params = new URLSearchParams({ from: from.join(','), to })
  return requestApiJson<{ rates?: ExchangeRates }>(
    `/api/market/exchange-rates?${params.toString()}`,
    { fallbackMessage: 'No se pudieron cargar los tipos de cambio' },
  ).pipe(Effect.map((body) => body.rates ?? {}))
}

/**
 * What one unit of `from` was worth in `to` when an operation was made, by its
 * local date and time; null when it is not known. None in demo mode.
 */
export const fetchOperationRate = (
  from: string,
  to: string,
  { date, time }: { date: string; time: string },
): Effect.Effect<ExchangeRate | null, ApiClientError, ClientHttp> => {
  if (isDemoMode()) return Effect.succeed(null)

  const params = new URLSearchParams({ from, to, day: date })
  const instant = new Date(`${date}T${time}`)
  if (time && Number.isFinite(instant.getTime())) params.set('at', instant.toISOString())
  return requestApiJson<{ rate?: ExchangeRate | null }>(
    `/api/market/operation-rate?${params.toString()}`,
    { fallbackMessage: 'No se pudo cargar el tipo de cambio' },
  ).pipe(Effect.map((body) => body.rate ?? null))
}

/** The query naming an instrument for a market lookup, plus what the lookup asks for. */
function instrumentParams(
  instrument: InstrumentQuoteSource,
  extra: Record<string, string>,
): URLSearchParams {
  const params = new URLSearchParams({
    symbol: instrument.symbol,
    type: instrument.type,
    currency: instrument.currency,
    ...extra,
  })
  if (instrument.quoteSymbol) params.set('quoteSymbol', instrument.quoteSymbol)
  return params
}

/** An index's prices of `year` in `base`; none in demo mode. */
export const fetchBenchmarkCloses = (
  id: string,
  year: number,
  base: string,
): Effect.Effect<BenchmarkCloses, ApiClientError, ClientHttp> => {
  if (isDemoMode()) return Effect.succeed({ closes: [], daily: [] })

  const params = new URLSearchParams({ id, year: String(year), base })
  return requestApiJson<Partial<BenchmarkCloses>>(`/api/market/benchmark?${params.toString()}`, {
    fallbackMessage: 'No se pudo cargar el índice',
  }).pipe(Effect.map(({ closes = [], daily = [] }) => ({ closes, daily })))
}

/**
 * An instrument's previous December close and then each month close of `year`,
 * with the rate to `base` of each one; no closes in demo mode.
 */
export const fetchInstrumentCloses = (
  instrument: InstrumentQuoteSource,
  year: number,
  base: string,
): Effect.Effect<InstrumentCloses, ApiClientError, ClientHttp> => {
  if (isDemoMode()) return Effect.succeed({ closes: [], currency: instrument.currency })

  const params = instrumentParams(instrument, { year: String(year), base })
  return requestApiJson<Partial<InstrumentCloses>>(`/api/market/closes?${params.toString()}`, {
    fallbackMessage: 'No se pudo cargar el histórico',
  }).pipe(
    Effect.map(
      ({
        closes = [],
        currency = instrument.currency,
        lateCloses,
        splits,
        splitRatios,
        rates,
        lateRates,
      }) => ({
        closes,
        currency,
        lateCloses,
        splits,
        splitRatios,
        rates,
        lateRates,
      }),
    ),
  )
}

/** A symbol's closes over `range`, for its quote chart; null in demo mode. */
export const fetchPriceHistory = (
  instrument: InstrumentQuoteSource,
  range: PriceRange,
): Effect.Effect<PriceHistory | null, ApiClientError, ClientHttp> => {
  if (isDemoMode()) return Effect.succeed(null)

  const params = instrumentParams(instrument, { range })
  return requestApiJson<{ history?: PriceHistory }>(`/api/market/history?${params.toString()}`, {
    fallbackMessage: 'No se pudo cargar la cotización',
  }).pipe(Effect.map((body) => body.history ?? null))
}

/** Yahoo's search for `query`: each result's ticker and kind; none in demo mode. */
export const fetchSymbolCandidates = (
  query: string,
): Effect.Effect<SymbolCandidate[], ApiClientError, ClientHttp> => {
  if (isDemoMode() || !query.trim()) return Effect.succeed([])

  const params = new URLSearchParams({ q: query.trim() })
  return requestApiJson<{ results?: SymbolCandidate[] }>(
    `/api/market/search?${params.toString()}`,
    { fallbackMessage: 'No se pudieron buscar símbolos' },
  ).pipe(Effect.map((body) => body.results ?? []))
}

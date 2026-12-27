import type { APIRoute } from 'astro'

import { getDb } from '../../../db/client'
import { isCurrencyCode } from '../../../domain/investment/exchange-rates'
import { requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { loadInstrumentCloses } from '../../../lib/server/benchmark-history'
import { loadMonthEndRates } from '../../../lib/server/exchange-rates'
import { createJsonResponse } from '../../../lib/server/json-response'
import { isMarketYear, parseInstrumentQuery } from '../../../lib/server/market-params'
import { runHttp, runServer } from '../../../lib/server/runtime'

const json = createJsonResponse('private, max-age=3600')
/** A price or a rate is missing or late: the next request may have it. */
const provisional = createJsonResponse('private, max-age=30')

// GET /api/market/closes?symbol=MSFT&type=stock&currency=USD&year=2026&base=EUR
// → { closes, currency, lateCloses, splits, splitRatios, rates, lateRates }: the instrument's previous
// December close, then each month close of the year (null without a price), in `currency`,
// which of them may not be that month's last price, and the days it was split, with
// each one's ratio («10:1»). `rates` is what
// one unit of `currency` was worth in `base` at each close (null where it is not known) and
// `lateRates` which of those are late. No `rates` when both are the same.
export const GET: APIRoute = async ({ url, locals }) =>
  withApiErrorHandling('/api/market/closes', async () => {
    requirePrincipal(locals)
    const instrument = parseInstrumentQuery(url.searchParams)
    const year = Number(url.searchParams.get('year'))
    const base = url.searchParams.get('base') ?? 'EUR'
    if (!instrument || !isMarketYear(year) || !isCurrencyCode(base)) {
      return json({ error: 'Símbolo, tipo, año o divisa no válido' }, 400)
    }
    try {
      const { unsettled, ...series } = await runHttp(loadInstrumentCloses(instrument, year))
      const { closes, currency } = series
      if (currency === base) return (unsettled ? provisional : json)(series)
      const rates = await runServer(
        getDb(locals),
        loadMonthEndRates(currency, base, year, closes.length),
      )
      const settled = !unsettled && rates.every((rate) => rate && !rate.stale)
      return (settled ? json : provisional)({
        ...series,
        rates: rates.map((rate) => rate?.rate ?? null),
        lateRates: rates.flatMap((rate, month) => (rate?.stale ? [month] : [])),
      })
    } catch (error) {
      console.error('[market/closes] History lookup failed', error)
      return json({ error: `No se pudo consultar ${instrument.symbol}` }, 502)
    }
  })

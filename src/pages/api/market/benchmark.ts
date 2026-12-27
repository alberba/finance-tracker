import type { APIRoute } from 'astro'

import { getDb } from '../../../db/client'
import { findBenchmark } from '../../../domain/investment/benchmarks'
import { isCurrencyCode } from '../../../domain/investment/exchange-rates'
import { requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { loadBenchmarkCloses } from '../../../lib/server/benchmark-history'
import { createJsonResponse } from '../../../lib/server/json-response'
import { isMarketYear } from '../../../lib/server/market-params'
import { runServer } from '../../../lib/server/runtime'

const json = createJsonResponse('private, max-age=3600')
/** A rate is missing or late: the next request may have it. */
const provisional = createJsonResponse('private, max-age=30')

// GET /api/market/benchmark?id=msci-world&year=2026&base=EUR → { closes, daily }: the
// index's previous December close, then each month close of the year, and its last close on
// each day since the previous 31 December (null where it is not known), both in `base`.
export const GET: APIRoute = async ({ url, locals }) =>
  withApiErrorHandling('/api/market/benchmark', async () => {
    requirePrincipal(locals)
    const benchmark = findBenchmark(url.searchParams.get('id') ?? '')
    const year = Number(url.searchParams.get('year'))
    const base = url.searchParams.get('base') ?? 'EUR'
    if (!benchmark || !isMarketYear(year) || !isCurrencyCode(base)) {
      return json({ error: 'Índice, año o divisa no válido' }, 400)
    }
    try {
      const { unsettled, ...series } = await runServer(
        getDb(locals),
        loadBenchmarkCloses(benchmark, year, base),
      )
      return (unsettled ? provisional : json)(series)
    } catch (error) {
      console.error('[market/benchmark] History lookup failed', error)
      return json({ error: `No se pudo consultar ${benchmark.name}` }, 502)
    }
  })

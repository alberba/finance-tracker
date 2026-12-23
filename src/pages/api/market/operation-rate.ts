import type { APIRoute } from 'astro'

import { getDb } from '../../../db/client'
import { isCurrencyCode } from '../../../domain/investment/exchange-rates'
import { requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { loadOperationRate } from '../../../lib/server/exchange-rates'
import { createJsonResponse } from '../../../lib/server/json-response'
import { isMarketDay } from '../../../lib/server/market-params'
import { runServer } from '../../../lib/server/runtime'

const json = createJsonResponse('private, max-age=30')

// GET /api/market/operation-rate?from=USD&to=EUR&day=2026-12-21&at=2026-12-21T15:30:00.000Z
// → { rate: { rate, date, stale } | null }: what one unit of `from` was worth in
// `to` at that instant or, without `at`, that day. Null when nobody knows it.
export const GET: APIRoute = async ({ url, locals }) =>
  withApiErrorHandling('/api/market/operation-rate', async () => {
    requirePrincipal(locals)
    const from = url.searchParams.get('from')
    const to = url.searchParams.get('to')
    const day = url.searchParams.get('day')
    const at = url.searchParams.get('at')
    const instant = at === null ? null : Date.parse(at)
    if (
      !isCurrencyCode(from) ||
      !isCurrencyCode(to) ||
      !isMarketDay(day) ||
      Number.isNaN(instant)
    ) {
      return json({ error: 'Divisa, día u hora no válidos' }, 400)
    }
    return json({
      rate: await runServer(getDb(locals), loadOperationRate(from, to, { day, instant })),
    })
  })

import type { APIRoute } from 'astro'

import { getDb } from '../../../db/client'
import { requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { loadCurrentRates } from '../../../lib/server/exchange-rates'
import { createJsonResponse } from '../../../lib/server/json-response'
import { isCurrencyCode } from '../../../lib/server/market-params'
import { runServer } from '../../../lib/server/runtime'

const json = createJsonResponse('private, max-age=30')
const MAX_CURRENCIES = 20

// GET /api/market/exchange-rates?from=USD,GBP&to=EUR
// → { rates: { 'USD/EUR': { rate, date, stale } } }: today's; a pair without a
// known rate is left out.
export const GET: APIRoute = async ({ url, locals }) =>
  withApiErrorHandling('/api/market/exchange-rates', async () => {
    requirePrincipal(locals)
    const to = url.searchParams.get('to')
    const from = [...new Set((url.searchParams.get('from') ?? '').split(','))]
    if (!isCurrencyCode(to) || !from.every(isCurrencyCode) || from.length > MAX_CURRENCIES) {
      return json({ error: 'Divisa no válida' }, 400)
    }
    return json({ rates: await runServer(getDb(locals), loadCurrentRates(from, to)) })
  })

import type { APIRoute } from 'astro'

import { getDb } from '../../../db/client'
import { isCurrencyCode } from '../../../domain/investment/exchange-rates'
import { requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { loadCurrentRates } from '../../../lib/server/exchange-rates'
import { createJsonResponse } from '../../../lib/server/json-response'
import { runServer } from '../../../lib/server/runtime'

const json = createJsonResponse('private, max-age=30')
/** More than the currencies there are: it only bounds the work of one request. */
const MAX_CURRENCIES = 200

// GET /api/market/exchange-rates?from=USD,GBP&to=EUR
// → { rates: { 'USD/EUR': { rate, date, stale } } }: today's; a pair without a
// known rate, or that is not a currency, is left out.
export const GET: APIRoute = async ({ url, locals }) =>
  withApiErrorHandling('/api/market/exchange-rates', async () => {
    requirePrincipal(locals)
    const to = url.searchParams.get('to')
    if (!isCurrencyCode(to)) {
      return json({ error: 'Divisa no válida' }, 400)
    }
    const requested = (url.searchParams.get('from') ?? '').split(',').filter(isCurrencyCode)
    const from = [...new Set(requested)].slice(0, MAX_CURRENCIES)
    return json({ rates: await runServer(getDb(locals), loadCurrentRates(from, to)) })
  })

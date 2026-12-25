/**
 * Outbound HTTP as a service (ADR-0006).
 *
 * Every server provider (integration, market data, GitHub issues)
 * receives the request function through this service instead of importing
 * `fetch` or taking a `fetchImpl` parameter, so tests inject a fake service and
 * the endpoint runtime owns the real one.
 */

import { Context } from 'effect'

export class Http extends Context.Service<Http, { readonly request: typeof fetch }>()(
  'finance/http/Http',
) {}

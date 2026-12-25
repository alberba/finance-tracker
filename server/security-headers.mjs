// @ts-check
/** Browser protections for every response. A header the app sets itself replaces the one here. */

const HEADERS = {
  // No `script-src`: the pages carry inline scripts that would need a hash each.
  'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
}

const THIRTY_DAYS = 30 * 24 * 60 * 60

/**
 * @param {string | undefined} publicUrl where people open the app; HTTPS is only enforced if it
 * already uses it.
 * @returns {Map<string, string>}
 */
export function securityHeaders(publicUrl) {
  const headers = new Map(Object.entries(HEADERS))
  if (publicUrl?.startsWith('https://')) {
    headers.set('Strict-Transport-Security', `max-age=${THIRTY_DAYS}`)
  }
  return headers
}

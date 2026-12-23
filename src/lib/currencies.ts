/**
 * The currency codes a form offers: the usual ones and those in use first, then
 * every other one in alphabetical order.
 */
export function currencyCodes(inUse: readonly string[]): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : []
  return [...new Set(['EUR', 'USD', ...inUse.filter(Boolean), ...all])]
}

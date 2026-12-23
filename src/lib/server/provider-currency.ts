/**
 * The currency a provider quotes in and what to multiply its prices by:
 * London quotes in pence (`GBp`, `GBX`), which are a hundredth of a pound.
 */
export function providerCurrency(raw: unknown, fallback: string): { code: string; scale: number } {
  const currency = String(raw || fallback)
  if (currency === 'GBp' || currency === 'GBX') return { code: 'GBP', scale: 0.01 }
  return { code: currency.toUpperCase().slice(0, 3), scale: 1 }
}

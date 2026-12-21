/**
 * Provider-specific defaults keyed by the local account name (data, never a
 * branch in domain/stores): a crypto broker account defaults to its crypto
 * category when the person has one. Generic provider UX/catalog (#664) can
 * replace this table with the provider registry.
 */
export interface ProviderAccountRule {
  accountName: string
  categoryName: string
}

const RULES: readonly ProviderAccountRule[] = [{ accountName: 'bitvavo', categoryName: 'Crypto' }]

export function providerAccountRuleFor(
  accounts: readonly { id: string; name: string }[],
  accountId: string,
): ProviderAccountRule | undefined {
  const account = accounts.find((candidate) => candidate.id === accountId)
  const name = account?.name.trim().toLowerCase() ?? ''
  return RULES.find((rule) => rule.accountName === name)
}

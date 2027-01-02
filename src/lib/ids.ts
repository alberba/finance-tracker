/**
 * Identity the client mints for a new entity (ADR 0001).
 *
 * Its own `id` — the entity's primary key on the server too — so nothing correlates
 * the local row with the server one afterwards. Web Crypto's `randomUUID` is
 * present in every browser the app targets and in Node, which runs the tests.
 */
export function newId(): string {
  return crypto.randomUUID()
}

/** An id that says what it is («tx-…»): movements and pendings made on this device carry one. */
export function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}-${Date.now().toString(36)}`
}

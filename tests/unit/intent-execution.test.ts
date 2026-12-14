import { describe, expect, it } from 'vitest'

import {
  decodeIntentRequest,
  encodeIntentRequest,
  hasIntentEnvelope,
} from '../../src/lib/client/intent-execution'

describe('intent payload envelope', () => {
  it('round-trips a structured request', () => {
    const payload = encodeIntentRequest({ ruleId: 'r1', pendings: [{ id: 'p1' }] })
    expect(payload.v).toBe(1)
    expect(decodeIntentRequest(payload)).toEqual({ ruleId: 'r1', pendings: [{ id: 'p1' }] })
  })

  it('earlier shapes carry no marker, so their readers still run', () => {
    // Flat scalars (confirmations), a data blob (rule writes) and a
    // stringified quoteConfig (links) must not be mistaken for envelopes.
    expect(hasIntentEnvelope({ pendingId: 'p1', amount: 925 })).toBe(false)
    expect(hasIntentEnvelope({ ruleId: 'r1', action: 'create', data: '{}' })).toBe(false)
    expect(decodeIntentRequest({ data: '{}' })).toBeNull()
  })

  it('a corrupt envelope decodes to null instead of falling through', () => {
    expect(hasIntentEnvelope({ v: 1, data: '{roto' })).toBe(true)
    expect(decodeIntentRequest({ v: 1, data: '{roto' })).toBeNull()
    expect(decodeIntentRequest({ v: 1, data: '42' })).toBeNull()
  })
})

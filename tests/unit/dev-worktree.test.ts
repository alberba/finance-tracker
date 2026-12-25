import { describe, expect, it } from 'vitest'
import { requestedPort } from '../../scripts/dev-worktree.mjs'

describe('requestedPort', () => {
  it('accepts a valid PORT', () => {
    expect(requestedPort('4400')).toBe(4400)
  })

  it.each([undefined, '', 'abc', '0', '-1', '1.5', '70000'])('ignores %j', (value) => {
    expect(requestedPort(value)).toBeNull()
  })
})

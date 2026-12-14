import { describe, expect, it } from 'vitest'
import { lanAddress, requestedPort, upsertEnvVar } from '../../scripts/dev-worktree.mjs'

describe('upsertEnvVar', () => {
  it('replaces an existing value and keeps the other lines', () => {
    const content = 'A=1\nBETTER_AUTH_URL=http://localhost:4321\nB=2\n'
    expect(upsertEnvVar(content, 'BETTER_AUTH_URL', 'http://localhost:23456')).toBe(
      'A=1\nBETTER_AUTH_URL=http://localhost:23456\nB=2\n',
    )
  })

  it('appends the variable when it is missing, with or without a trailing newline', () => {
    expect(upsertEnvVar('A=1\n', 'K', 'v')).toBe('A=1\nK=v\n')
    expect(upsertEnvVar('A=1', 'K', 'v')).toBe('A=1\nK=v\n')
    expect(upsertEnvVar('', 'K', 'v')).toBe('K=v\n')
  })

  it('does not touch variables that merely start with the same name', () => {
    expect(upsertEnvVar('K_OTHER=1\n', 'K', 'v')).toBe('K_OTHER=1\nK=v\n')
  })
})

describe('requestedPort', () => {
  it('accepts a valid PORT', () => {
    expect(requestedPort('4400')).toBe(4400)
  })

  it.each([undefined, '', 'abc', '0', '-1', '1.5', '70000'])('ignores %j', (value) => {
    expect(requestedPort(value)).toBeNull()
  })
})

describe('lanAddress', () => {
  const address = (value: string, internal = false) => ({
    address: value,
    family: 'IPv4' as const,
    internal,
    netmask: '255.255.255.0',
    mac: '00:00:00:00:00:00',
    cidr: null,
  })

  it('picks the Wi-Fi address a phone on the same network reaches, not a Docker bridge or VPN', () => {
    expect(
      lanAddress({
        lo0: [address('127.0.0.1', true)],
        bridge100: [address('192.168.139.3')],
        utun4: [address('100.86.24.54')],
        en0: [address('192.168.4.25')],
      }),
    ).toBe('192.168.4.25')
  })

  it('returns null without a private address on a physical interface', () => {
    expect(
      lanAddress({ utun4: [address('100.86.24.54')], en0: [address('100.64.1.2')] }),
    ).toBeNull()
  })
})

import { mkdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { step } from '../../scripts/gate.mjs'

describe('bun run gate — step', () => {
  beforeAll(() => mkdirSync('.scratch/gate', { recursive: true }))

  it('marks a missing binary as FALLA instead of crashing the gate', async () => {
    await expect(
      step(['test-missing-bin', 'definitely-not-a-real-binary-xyz', []]),
    ).resolves.toMatchObject({ name: 'test-missing-bin', ok: false })
  })

  it('marks a command that runs and exits 0 as ok', async () => {
    await expect(
      step(['test-node-version', process.execPath, ['--version']]),
    ).resolves.toMatchObject({ name: 'test-node-version', ok: true })
  })
})

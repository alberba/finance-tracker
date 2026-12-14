import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runningServer } from '../../scripts/dev-status.mjs'

let folder: string | undefined
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true })
  folder = undefined
})

function lockFile(content: string) {
  folder = mkdtempSync(join(tmpdir(), 'dev-status-'))
  const path = join(folder, 'dev.json')
  writeFileSync(path, content)
  return path
}

describe('runningServer', () => {
  const lock = JSON.stringify({ pid: 4242, port: 23094, url: 'http://localhost:23094' })

  it('reports the server Astro recorded while its process lives', () => {
    expect(runningServer(lockFile(lock), () => true)).toMatchObject({ port: 23094 })
  })

  it('ignores the lock file a dead server left behind', () => {
    expect(runningServer(lockFile(lock), () => false)).toBeNull()
  })
})

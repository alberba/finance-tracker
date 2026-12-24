import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

let folder: string | undefined
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true })
  folder = undefined
})

/** Runs the script with a `gh` whose `--watch` always breaks off and whose checks end as given. */
function ciWait(...buckets: string[]) {
  folder = mkdtempSync(join(tmpdir(), 'ci-wait-'))
  const checks = buckets.map((bucket, index) => ({ name: `Check ${index}`, bucket, link: '' }))
  writeFileSync(join(folder, 'checks.json'), JSON.stringify(checks))
  writeFileSync(
    join(folder, 'gh'),
    `#!/usr/bin/env bash
case "$*" in
  *--watch*) echo 'HTTP 502' >&2; exit 1 ;;
  *--json*) cat '${folder}/checks.json' ;;
esac
`,
  )
  chmodSync(join(folder, 'gh'), 0o755)
  return spawnSync('bash', ['scripts/ci-wait.sh', '1'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${folder}:${process.env.PATH}`, CI_WAIT_RETRY_SECONDS: '0' },
  })
}

describe('ci:wait', () => {
  it('no da por verde un CI con checks pendientes si la espera se corta', () => {
    const result = ciWait('pass', 'pending')

    expect(result.stdout).not.toContain('CI en verde')
    expect(result.stderr).toContain('sin terminar')
    expect(result.status).toBe(1)
  })

  it('da por verde un CI terminado aunque la espera se haya cortado', () => {
    const result = ciWait('pass', 'skipping')

    expect(result.stdout).toContain('CI en verde')
    expect(result.status).toBe(0)
  })
})

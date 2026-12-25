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

type Checks = Record<string, 'pass' | 'pending' | 'skipping'>

/**
 * Runs the script with a `gh` whose `--watch` always breaks off. Each query answers the next of
 * `queries` (undefined: the query fails too) and the last one repeats.
 */
function ciWait(...queries: (Checks | undefined)[]) {
  const root = (folder = mkdtempSync(join(tmpdir(), 'ci-wait-')))
  queries.forEach((checks, index) => {
    const list = Object.entries(checks ?? {}).map(([name, bucket]) => ({ name, bucket, link: '' }))
    writeFileSync(join(root, `${index + 1}.json`), checks ? JSON.stringify(list) : '')
  })
  writeFileSync(
    join(root, 'gh'),
    `#!/usr/bin/env bash
case "$*" in
  *--watch*) echo 'HTTP 502' >&2; exit 1 ;;
  *--json*)
    echo >>'${root}/queries'
    n=$(($(wc -l <'${root}/queries')))
    ((n <= ${queries.length})) || n=${queries.length}
    [[ -s "${root}/$n.json" ]] || exit 1
    cat "${root}/$n.json" ;;
esac
`,
  )
  chmodSync(join(root, 'gh'), 0o755)
  return spawnSync('bash', ['scripts/ci-wait.sh', '1'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${root}:${process.env.PATH}`, CI_WAIT_RETRY_SECONDS: '0' },
  })
}

describe('ci:wait', () => {
  it('no da por verde un CI con checks pendientes si la espera se corta', () => {
    const result = ciWait({ 'Vitest tests 1/2': 'pass', 'PR smoke E2E (app)': 'pending' })

    expect(result.stdout).not.toContain('CI en verde')
    expect(result.stderr).toContain('sin terminar')
    expect(result.status).toBe(1)
  })

  it('reanuda la espera aunque también falle la consulta de los checks', () => {
    const result = ciWait(
      undefined,
      { 'Vitest tests 1/2': 'pending' },
      { 'Vitest tests 1/2': 'pass' },
    )

    expect(result.stdout).toContain('CI en verde')
    expect(result.status).toBe(0)
  })

  it('no da por verde un CI en el que aún no han aparecido los checks finales', () => {
    const result = ciWait({ 'Detect a docs-only PR': 'pass', 'Reuse validated PR': 'skipping' })

    expect(result.stdout).not.toContain('CI en verde')
    expect(result.status).toBe(1)
  })
})

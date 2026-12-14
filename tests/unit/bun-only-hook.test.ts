import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// El hook lee el comando de stdin como JSON de PreToolUse y necesita `jq` en el PATH
// (presente en el entorno del agente y en el runner de CI). Sin jq no hay hook que probar.
const hasJq = spawnSync('jq', ['-n', 'null'], { encoding: 'utf8' }).status === 0
const hook = join(process.cwd(), '.claude/hooks/bun-only.sh')

function hookStatus(command: string) {
  return spawnSync('bash', [hook], {
    input: JSON.stringify({ tool_input: { command } }),
    encoding: 'utf8',
  }).status
}

describe.skipIf(!hasJq)('hook bun-only (.claude/hooks/bun-only.sh)', () => {
  it.each([
    'pnpm add foo',
    'pnpm',
    'echo hi; pnpm add foo',
    'sudo pnpm add foo',
    'time -p npm install',
    'npm view react; pnpm add foo',
    'FOO=1 npx playwright test',
    'env FOO=1 pnpm add foo',
    'env -i pnpm add foo',
    'env -u FOO pnpm add foo',
    'sudo -u root pnpm add foo',
    'sudo --user root npm ci',
    'command -v pnpm; pnpm add foo',
    'cd /tmp && npm ci',
    'cat <<EOF\ncuerpo\nEOF\npnpm add foo',
  ])('blocks: %s', (command) => {
    expect(hookStatus(command)).toBe(2)
  })

  it.each([
    'npm view react',
    'command -v pnpm',
    'command -V npm',
    'grep "pnpm" package.json',
    'echo pnpm',
    'ls pnpm-lock.yaml',
    'echo $((1<<2))',
    'cat <<EOF\npnpm solo mencionado en el cuerpo\nEOF',
  ])('allows: %s', (command) => {
    expect(hookStatus(command)).toBe(0)
  })
})

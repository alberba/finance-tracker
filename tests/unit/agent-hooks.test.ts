import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/** The exit code of a PreToolUse hook for a Bash command: 2 rejects it. */
function verdict(hook: string, command: string): number | null {
  return spawnSync(`.claude/hooks/${hook}`, {
    input: JSON.stringify({ tool_input: { command } }),
    encoding: 'utf8',
  }).status
}

describe('keep-exit-code', () => {
  it.each([
    'bun run gate; echo $?',
    'bun run gate > gate.log 2>&1; echo exit $?; tail gate.log',
    'bun run gate > gate.log 2>&1; tail gate.log',
    'bun run test:e2e tests/e2e/x.spec.ts | tail -5',
    'bun run test:e2e:sync &',
    'bun run test:all || true',
    'bunx playwright test\ngit status',
    '(bun run gate) & wait',
  ])('rechaza lo que tapa el resultado de la suite: %s', (command) => {
    expect(verdict('keep-exit-code.sh', command)).toBe(2)
  })

  it.each([
    'bun run gate',
    'bun run gate > gate.log 2>&1\n',
    'git fetch; bun run test:e2e:final && git status',
    'set -o pipefail; bun run test:e2e tests/e2e/x.spec.ts 2>&1 | tail -5',
    'bun run test:e2e \\\n  --project=chromium',
    'bun run gate; r=$?; tail gate.log; exit $r',
    'grep "bun run gate" AGENTS.md; ls',
    'bunx vitest run tests/unit | tail',
  ])('deja pasar lo que lo conserva o no es una suite: %s', (command) => {
    expect(verdict('keep-exit-code.sh', command)).toBe(0)
  })
})

describe('bun-only', () => {
  it('rechaza npm y pnpm solo cuando se ejecutan', () => {
    expect(verdict('bun-only.sh', 'sudo pnpm install')).toBe(2)
    expect(verdict('bun-only.sh', 'npm view react; pnpm add react')).toBe(2)
    expect(verdict('bun-only.sh', 'grep "pnpm" README.md')).toBe(0)
    expect(verdict('bun-only.sh', "cat > nota.md <<'E'\npnpm install\nE\nls")).toBe(0)
  })
})

describe('format-edited', () => {
  it('tras un comando de Bash formatea solo lo que ese comando ha cambiado', () => {
    const root = mkdtempSync(join(tmpdir(), 'format-edited-'))
    const hook = (input: object, ...args: string[]) =>
      spawnSync(resolve('.claude/hooks/format-edited.sh'), args, {
        input: JSON.stringify(input),
        env: { ...process.env, CLAUDE_PROJECT_DIR: root },
      })
    try {
      spawnSync('git', ['init', '-q', root])
      mkdirSync(join(root, 'node_modules'))
      symlinkSync(resolve('node_modules/.bin'), join(root, 'node_modules/.bin'))
      writeFileSync(join(root, 'antes.ts'), 'const  a=1')
      hook({}, '--mark')
      writeFileSync(join(root, 'despues.ts'), 'const  a=1')

      hook({ tool_input: { command: 'sed -i x despues.ts' } })

      expect(readFileSync(join(root, 'despues.ts'), 'utf8')).toBe('const a = 1;\n')
      expect(readFileSync(join(root, 'antes.ts'), 'utf8')).toBe('const  a=1')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

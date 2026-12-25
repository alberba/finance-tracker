import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Regresión de los permisos de OpenCode del workflow de reportes web.
 *
 * OpenCode 2.2.0 combina las reglas con `findLast` (gana la última que casa).
 * La función `matches` replica el comparador del binario (`ey`): escapa la
 * mayoría de caracteres regex, convierte `*` en `.*`, `?` en `.` y hace
 * opcional el sufijo ` *`.
 *
 * El diseño no concede shell: el paso previo del workflow lee la issue y el
 * posterior publica los ficheros. El agente solo puede leer el checkout y
 * escribir en `.scratch/enricher/`.
 */
interface Rule {
  action: string
  resource: string
  effect: 'allow' | 'deny' | 'ask'
}

const ENV: Record<string, string> = {
  GITHUB_WORKSPACE: '/home/runner/work/finance-tracker/finance-tracker',
}

const config = JSON.parse(
  readFileSync(resolve('.github/opencode-issue-enricher.json'), 'utf8'),
) as { permissions: Rule[] }

const rules = config.permissions.map((rule) => ({
  ...rule,
  resource: rule.resource.replace(/\{env:([A-Z0-9_]+)\}/g, (_, name: string) => ENV[name] ?? ''),
}))

function matches(value: string, pattern: string): boolean {
  const resource = value.replaceAll('\\', '/')
  let source = pattern
    .replaceAll('\\', '/')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  if (source.endsWith(' .*')) source = source.slice(0, -3) + '( .*)?'
  return new RegExp('^' + source + '$', 's').test(resource)
}

function evaluate(action: string, resource: string): string {
  const rule = rules.findLast(
    (candidate) => matches(action, candidate.action) && matches(resource, candidate.resource),
  )
  return rule?.effect ?? 'ask'
}

describe('shell denegado por completo', () => {
  // Una sola regla final deniega todo shell; estos casos cubren la publicación
  // legítima, la exfiltración del token y el encadenado de órdenes.
  it.each([
    'gh issue comment 12 --repo alberba/finance-tracker --body-file .scratch/enricher/comment.md',
    'cat /proc/self/environ',
    'echo $GH_TOKEN',
    'gh issue comment 12 --repo alberba/finance-tracker --body-file .scratch/enricher/comment.md && printenv',
  ])('deniega %s', (command) => {
    expect(evaluate('shell', command)).toBe('deny')
  })
})

describe('lectura confinada al checkout', () => {
  it.each([
    '/proc/self/environ',
    '/home/runner/work/otro/repo/secreto',
    '~/.ssh/id_rsa',
    '../../etc/passwd',
    '.git/config',
    '.dev.vars',
    '.env',
    'src/.env.local',
    '/home/runner/work/finance-tracker/finance-tracker/.git/config',
    '/home/runner/work/finance-tracker/finance-tracker/.dev.vars',
  ])('deniega %s', (resource) => {
    expect(evaluate('read', resource)).toBe('deny')
  })
})

describe('acceso externo denegado', () => {
  it.each(['/proc/*', '~/*'])(
    'deniega %s',
    (resource) => {
      expect(evaluate('external_directory', resource)).toBe('deny')
    },
  )
})

describe('grep y glob confinados', () => {
  it.each([
    ['grep', '/proc/self/environ'],
    ['grep', '~/.ssh'],
    ['grep', '../../etc'],
    ['glob', '/proc/*'],
    ['glob', '~/*'],
    ['glob', '../*'],
  ])('deniega %s %s', (action, pattern) => {
    expect(evaluate(action, pattern)).toBe('deny')
  })
})

describe('escritura confinada a .scratch/enricher', () => {
  it.each([
    'src/lib/server/github-issues.ts',
    'AGENTS.md',
    '.scratch/other/body.md',
    '.scratch/enricher/../body.md',
    '../../body.md',
    '/tmp/body.md',
    '~/.ssh/id_rsa',
    '/home/runner/work/finance-tracker/finance-tracker/src/body.md',
  ])('deniega %s', (resource) => {
    expect(evaluate('edit', resource)).toBe('deny')
  })
})

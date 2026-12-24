import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

let folder: string | undefined
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true })
  folder = undefined
})

/** What the script answers for a PR whose merge commit makes `change` on top of the base. */
function docsOnly(change: (root: string, git: (...args: string[]) => void) => void) {
  const root = (folder = mkdtempSync(join(tmpdir(), 'docs-only-')))
  const git = (...args: string[]) =>
    void execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: root,
      stdio: 'ignore',
    })
  git('init')
  write(root, 'docs/guide.md', 'Una guía que no cambia de contenido.\n')
  write(root, 'src/app.ts', 'export const app = 1\n')
  git('add', '-A')
  git('commit', '-m', 'base')
  git('checkout', '-b', 'pr')
  change(root, git)
  git('add', '-A')
  git('commit', '-m', 'cambio')
  git('checkout', '-')
  git('merge', '--no-ff', 'pr')
  return execFileSync('bash', [resolve('.github/scripts/docs-only.sh')], {
    cwd: root,
    encoding: 'utf8',
  }).trim()
}

function write(root: string, path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

describe('PR solo de documentación', () => {
  it('lo es si todos los ficheros son Markdown', () => {
    expect(docsOnly((root) => write(root, 'docs/ñandú nuevo.md', 'Hola\n'))).toBe('true')
  })

  it('no lo es si toca también código', () => {
    const answer = docsOnly((root) => {
      write(root, 'docs/guide.md', 'Otra\n')
      write(root, 'src/app.ts', 'export const app = 2\n')
    })
    expect(answer).toBe('false')
  })

  it('no lo es si renombra código a Markdown', () => {
    expect(docsOnly((_root, git) => git('mv', 'src/app.ts', 'src/app.md'))).toBe('false')
  })
})

describe('CI de una PR solo de documentación', () => {
  const workflow = readFileSync('.github/workflows/playwright.yml', 'utf8')
  const jobs = Object.fromEntries(
    workflow
      .slice(workflow.indexOf('\njobs:\n') + '\njobs:\n'.length)
      .split(/^(?= {2}[\w-]+:$)/m)
      .map((job) => [job.trim().split(':')[0]!, job]),
  )

  it('ejecuta los tests de documentación', () => {
    expect(workflow).not.toContain('paths-ignore')
    expect(jobs.docs).toContain("needs.scope.outputs.docs_only == 'true'")
    expect(jobs.docs).toContain('bun run check:docs')
    expect(jobs.docs).toContain('tests/unit/docs-links.test.ts tests/unit/documented-paths.test.ts')
  })

  it('no sube el árbol validado, que el push a main tomaría por un CI completo', () => {
    const uploads = Object.values(jobs).filter((job) => job.includes('name: validated-tree'))
    expect(uploads).toHaveLength(1)
    expect(uploads[0]).toMatch(/^ {4}needs: \[reuse, scope\]$/m)
    expect(uploads[0]).toMatch(/^ {4}if: .*&& needs\.scope\.outputs\.docs_only != 'true'/m)
  })
})

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()

function filesUnder(dir: string, extensions: readonly string[]): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((entry) => {
    const path = join(ROOT, dir, entry)
    if (statSync(path).isDirectory()) return filesUnder(relative(ROOT, path), extensions)
    return extensions.some((extension) => entry.endsWith(extension)) ? [path] : []
  })
}

/**
 * #659: ningún módulo de dominio importa tipos de un proveedor concreto, y el
 * vocabulario genérico de integraciones no contiene literales de proveedor.
 */
describe('frontera de proveedor en dominio e integraciones genéricas (#659)', () => {
  it('el dominio no importa tipos ni adaptadores de Bitvavo', () => {
    const offenders = filesUnder('src/domain', ['.ts'])
      .filter((file) => /from ['"][^'"]*bitvavo/i.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file))
    expect(offenders).toEqual([])
  })

  it('los módulos genéricos no contienen el literal ni tipos de Bitvavo', () => {
    const genericFiles = [
      ...filesUnder('src/lib/server/integrations', ['.ts']),
      ...[
        'src/lib/integration-types.ts',
        'src/db/schema/integrations.ts',
        'src/db/repositories/integrations.ts',
        'src/db/repositories/integration-credentials.ts',
        'src/lib/server/sync/read-only-changes.ts',
        'src/lib/client/sync-read-model.ts',
      ].map((file) => join(ROOT, file)),
    ]
    const offenders = genericFiles
      .filter((file) => /bitvavo|from ['"][^'"]*bitvavo/i.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file))
    expect(offenders).toEqual([])
  })
})

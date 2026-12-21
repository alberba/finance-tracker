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
function sourceFiles(extensions: readonly string[]): string[] {
  return filesUnder('src', extensions)
}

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
        'src/lib/client/state-projection.ts',
        'src/lib/client/movement-commands.ts',
        'src/db/schema/transactions.ts',
        'src/db/repositories/transactions.ts',
        'src/stores/movements.ts',
        'src/domain/transactions/provenance.ts',
        'src/scripts/types.ts',
      ].map((file) => join(ROOT, file)),
    ]
    const offenders = genericFiles
      .filter((file) => /bitvavo|from ['"][^'"]*bitvavo/i.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file))
    expect(offenders).toEqual([])
  })
})

/**
 * #661: Bitvavo lives only behind its adapter/import facade and the generic
 * read-only tables. Provider fields and old provider tables are gone from the
 * transaction schema and from the common code; movement details derive
 * provider-governed capabilities from `movement_links`/provenance.
 */
describe('frontera de Bitvavo tras migrar al modelo genérico (#661)', () => {
  it('no queda incoming provider identity on transactions: no remoteOperation/remote_operation in src', () => {
    const offenders = sourceFiles(['.ts', '.vue', '.astro'])
      .filter((file) => /remoteOperation|remote_operation/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file))
    expect(offenders).toEqual([])
  })

  it('no reference to the retired bitvavo_* tables or provider repository/types in src', () => {
    const retired =
      /bitvavo_connections|bitvavo_previews|bitvavo_skipped|repositories\/bitvavo|schema\/bitvavo|bitvavo-types/
    const offenders = sourceFiles(['.ts', '.vue', '.astro'])
      .filter((file) => retired.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file))
    expect(offenders).toEqual([])
  })

  it('the transaction schema and repository carry no provider identity columns', () => {
    for (const file of ['src/db/schema/transactions.ts', 'src/db/repositories/transactions.ts']) {
      const source = readFileSync(join(ROOT, file), 'utf8')
      expect(source, file).not.toMatch(/external_id|externalId|remote_operation|remoteOperation/)
    }
  })

  it('generic transaction UI and stores contain no provider literal', () => {
    const offenders = filesUnder('src/neon/sections/transactions', ['.ts', '.vue'])
      .filter((file) => /bitvavo/i.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file))
    expect(offenders).toEqual([])
  })
})

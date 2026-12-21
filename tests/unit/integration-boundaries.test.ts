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

/**
 * #665: the fake adapter lives only under tests/fixtures and is registered
 * explicitly from tests. Outside Bitvavo's adapter/facade, its dedicated
 * panel/import UI (still present until #664) and its contract tests, no
 * domain, reconciliation, common engine, store or generic UI module may name
 * Bitvavo or import the fake fixture.
 */
const BITVAVO_OWNED_MODULES = [
  'src/lib/server/bitvavo/',
  'src/lib/client/bitvavo-api.ts',
  'src/composables/useBitvavoImport.ts',
  'src/pages/api/integrations/bitvavo.ts',
  'src/neon/sections/settings/NeonBitvavoPanel.vue',
  'src/neon/sections/settings/bitvavo-status.ts',
  'src/neon/sections/settings/NeonConnectionsBlock.vue',
  'src/neon/sections/data/NeonDataBitvavo.vue',
  'src/neon/sections/data/NeonDataImportFlow.vue',
  'src/neon/sections/data/NeonDataTransfer.vue',
  'src/neon/sections/data/view-model.ts',
  'src/neon/onboarding/steps/SetupInvestment.vue',
  'src/config/provider-account-rules.ts',
]

describe('frontera de proveedor adicional (#665)', () => {
  it('solo los módulos Bitvavo permitidos contienen el literal o imports del proveedor', () => {
    const owned = (file: string) =>
      BITVAVO_OWNED_MODULES.some((entry) =>
        entry.endsWith('/') ? file.startsWith(entry) : file === entry,
      )
    const offenders = sourceFiles(['.ts', '.vue', '.astro'])
      .map((file) => relative(ROOT, file))
      .filter((file) => !owned(file) && /bitvavo/i.test(readFileSync(join(ROOT, file), 'utf8')))
    expect(offenders).toEqual([])
  })

  it('el adaptador falso y la suite de contrato no aparecen en producción', () => {
    const forbidden =
      /fake-broker|fake-minimal|fake-provider-adapter|FAKE_PROVIDER_|tests\/fixtures|describeProviderAdapterContract/i
    const offenders = sourceFiles(['.ts', '.vue', '.astro'])
      .filter((file) => forbidden.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file))
    expect(offenders).toEqual([])
  })
})

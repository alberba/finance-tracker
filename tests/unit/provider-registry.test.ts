import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('registro de proveedores (#664)', () => {
  it('keeps generic connections and connection state free of provider literals', () => {
    const files = [
      'src/neon/sections/settings/NeonConnectionsBlock.vue',
      'src/neon/sections/settings/NeonConnectionState.vue',
      'src/neon/sections/settings/connection-status.ts',
      'src/neon/providers/preview.ts',
      'src/neon/sections/data/NeonDataImportFlow.vue',
      'src/neon/sections/data/NeonDataTransfer.vue',
      'src/neon/sections/data/NeonDataSection.vue',
      'src/neon/sections/data/NeonReconciliationInbox.vue',
      'src/neon/sections/data/reconciliation-view-model.ts',
      'src/neon/sections/data/view-model.ts',
      'src/lib/server/reconciliation/service.ts',
      'src/pages/api/integrations/reconciliation.ts',
    ]
    for (const file of files) {
      const source = readFileSync(join(process.cwd(), file), 'utf8')
      expect(source, file).not.toMatch(/bitvavo/i)
    }
    for (const file of files.slice(0, 4)) {
      const source = readFileSync(join(process.cwd(), file), 'utf8')
      expect(source, file).not.toMatch(/stock\s*events/i)
    }
  })
})

import { Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import { restoreBackup } from '../../src/lib/client/data-backup'
import { ClientHttp } from '../../src/lib/client/http'

function runRestore(content: string, request: typeof fetch) {
  return Effect.runPromise(Effect.provideService(restoreBackup(content), ClientHttp, { request }))
}

describe('restoreBackup — identificador de formato', () => {
  it('rechaza un fichero con el identificador antiguo sin enviarlo al servidor', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ ok: true, skipped: {} })))

    const result = await runRestore(
      '{"format":"finance-tracker/export-anterior"}',
      request as unknown as typeof fetch,
    )

    expect(result).toEqual({
      ok: false,
      error:
        'El archivo no es una copia exportada desde esta versión. Exporta de nuevo desde Datos.',
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('acepta un fichero con el identificador actual', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ ok: true, skipped: {} })))

    const result = await runRestore(
      '{"format":"finance-tracker/export"}',
      request as unknown as typeof fetch,
    )

    expect(result).toEqual({ ok: true, value: { skipped: 0 } })
    expect(request).toHaveBeenCalledTimes(1)
  })
})

import { Effect } from 'effect'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { backupFileProblem, fetchBackup, restoreBackup } from '../../src/lib/client/data-backup'
import { ClientHttp } from '../../src/lib/client/http'

function runRestore(content: string, request: typeof fetch) {
  return Effect.runPromise(Effect.provideService(restoreBackup(content), ClientHttp, { request }))
}

describe('backupFileProblem', () => {
  it.each([
    ['un extracto', 'Fecha;Importe\n01/12/2026;2.000,00', 'no es una copia de esta app'],
    ['una copia cortada', '{"format":"finance-tracker/export","data":{"acc', 'está dañado'],
    ['una copia', '{"format":"finance-tracker/export"}', null],
  ])('distingue %s', (_name, content, problem) => {
    const found = backupFileProblem(new TextEncoder().encode(content).buffer, false)
    if (problem) expect(found).toContain(problem)
    else expect(found).toBeNull()
  })
})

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
    const request = vi.fn(async (input: RequestInfo | URL) =>
      String(input).startsWith('/api/changes')
        ? Response.json({ revision: 7, changes: [] })
        : Response.json({ ok: true, skipped: {} }),
    )

    const result = await runRestore(
      '{"format":"finance-tracker/export"}',
      request as unknown as typeof fetch,
    )

    expect(result).toEqual({ ok: true, value: { skipped: 0 } })
    expect(request).toHaveBeenCalledWith('/api/data/import?mode=replace', expect.anything())
  })

  it('un servidor colgado acaba el intento sin enviarle la copia', async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const request = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )

    const result = runRestore('{"format":"finance-tracker/export"}', request)
    await vi.advanceTimersByTimeAsync(60_000)

    expect(await result).toEqual({ ok: false, error: 'El servidor no responde.' })
    expect(request).not.toHaveBeenCalledWith('/api/data/import?mode=replace', expect.anything())
  })

  it('si el servidor se cuelga con la copia ya enviada, el intento acaba sin darla por fallida', async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    let sent = () => {}
    const restoring = new Promise<void>((resolve) => (sent = resolve))
    const request: typeof fetch = (input, init) =>
      String(input).startsWith('/api/changes')
        ? Promise.resolve(Response.json({ revision: 7, changes: [] }))
        : new Promise((_resolve, reject) => {
            sent()
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          })

    const result = runRestore('{"format":"finance-tracker/export"}', request)
    await restoring
    await vi.advanceTimersByTimeAsync(60_000)

    expect(await result).toEqual({ ok: false, unknown: true })
  })

  it.each([
    [
      'la suya, aunque la primera consulta también se pierda',
      true,
      { ok: true, value: { skipped: null } },
    ],
    ['la de otro dispositivo no cuenta como la suya', false, { ok: false, unknown: true }],
  ])('sin respuesta, busca su restauración: %s', async (_, own, expected) => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    let restoreId: string | null = null
    let cut = false
    let sent = () => {}
    const answerLost = new Promise<void>((resolve) => (sent = resolve))
    const request: typeof fetch = async (input, init) => {
      if (!String(input).startsWith('/api/changes')) {
        restoreId = new Headers(init?.headers).get('X-Restore-Id')
        cut = true
        sent()
        throw new TypeError('Failed to fetch')
      }
      if (cut) {
        cut = false
        throw new TypeError('Failed to fetch')
      }
      const payload = JSON.stringify(own ? restoreId : 'otra')
      const changes = restoreId ? [{ entityType: 'reset', changeType: 'update', payload }] : []
      return Response.json({ revision: 7, changes })
    }

    const result = runRestore('{"format":"finance-tracker/export"}', request)
    await answerLost
    await vi.advanceTimersByTimeAsync(10_000)

    expect(await result).toEqual(expected)
  })
})

describe('fetchBackup — sin respuesta', () => {
  it.each<[string, typeof fetch]>([
    ['se pierde la red', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'el servidor se cuelga',
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    ],
  ])('si %s, acaba y lo dice en español', async (_, request) => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    let result: unknown
    void Effect.runPromise(Effect.provideService(fetchBackup(), ClientHttp, { request })).then(
      (value) => (result = value),
    )

    await vi.advanceTimersByTimeAsync(60_000)

    expect(result).toEqual({ ok: false, error: 'El servidor no responde.' })
  })
})

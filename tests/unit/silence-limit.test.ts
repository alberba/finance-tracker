import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readJson, sendWithinSilence } from '../../src/lib/client/http'
import { runClientHttp } from '../../src/lib/client/runtime'

/** A server that sends one piece of the answer every `gap` ms, and hangs after `pieces.length`. */
function slowServer(pieces: string[], gap: number, ends: boolean): typeof fetch {
  return async (_input, init) => {
    const encoder = new TextEncoder()
    return new Response(
      new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')))
          pieces.forEach((piece, index) =>
            setTimeout(() => controller.enqueue(encoder.encode(piece)), gap * (index + 1)),
          )
          if (ends) setTimeout(() => controller.close(), gap * (pieces.length + 1))
        },
      }),
    )
  }
}

describe('límite de silencio de la sincronización', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const ask = (server: typeof fetch) =>
    runClientHttp(sendWithinSilence('/api/bootstrap').pipe(Effect.flatMap(readJson)), server)

  it('no corta una descarga que tarda más que el límite mientras siga llegando', async () => {
    const answer = ask(slowServer(['[1', ',2', ',3]'], 20_000, true))
    await vi.advanceTimersByTimeAsync(80_000)

    expect(await answer).toEqual([1, 2, 3])
  })

  it('no corta un envío grande que tarda en subir más que el límite', async () => {
    const server: typeof fetch = (_input, init) =>
      new Promise((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        setTimeout(() => resolve(new Response('[]')), 45_000)
      })
    const init = { method: 'POST', body: 'x'.repeat(26_000) }
    const answer = runClientHttp(sendWithinSilence('/api/sync', init), server)
    await vi.advanceTimersByTimeAsync(45_000)

    expect((await answer).ok).toBe(true)
  })

  it('una descarga que se queda a medias falla como un corte de red', async () => {
    const failure = ask(slowServer(['[1'], 20_000, false)).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(50_000)

    expect(await failure).toMatchObject({ _tag: 'ClientNetworkError' })
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createIssueFromWebReport as createGithubIssue } from '../../src/lib/server/github-issues'
import { runHttp } from '../../src/lib/server/runtime'

const payload = {
  type: 'bug',
  screen: 'transactions',
  block: 'transactions-ledger',
  reference: '00000000-0000-4000-8000-000000000100',
} as const

function createIssueFromWebReport(
  payload: Parameters<typeof createGithubIssue>[0],
  env: Parameters<typeof createGithubIssue>[1],
  request: typeof fetch,
) {
  return runHttp(createGithubIssue(payload, env), request)
}

async function captureError(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error('Expected the request to fail')
    },
    (error) => error,
  )
}

const env = { GITHUB_ISSUE_TOKEN: 'token', GITHUB_OWNER: 'org', GITHUB_REPO: 'repo' }

/** GitHub acepta la conexión y no contesta: solo termina si quien llama corta. */
const noResponse = (init?: RequestInit) =>
  new Promise<Response>((_, reject) =>
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
  )

describe('límite de tiempo de GitHub', () => {
  afterEach(() => vi.useRealTimers())

  it('el alta falla a los 8 s y corta la petición si GitHub deja el cuerpo a medias', async () => {
    vi.useFakeTimers()
    const settled = vi.fn()
    let signal: AbortSignal | null | undefined
    void captureError(
      createIssueFromWebReport(payload, env, async (_input, init) => {
        signal = init?.signal
        return new Response(new ReadableStream(), { status: 201 })
      }),
    ).then(settled)

    await vi.advanceTimersByTimeAsync(8_000)

    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ maybeCreated: true }))
    expect(signal?.aborted).toBe(true)
  })

  it.each([
    ['la lectura del repositorio', '/repos/org/repo', 8_000],
    ['la subida', 'uploads.github.com', 30_000],
  ])(
    'crea la issue sin las capturas y sin sumar esperas si se bloquea %s',
    async (_name, blocked, limit) => {
      vi.useFakeTimers()
      const settled = vi.fn()
      void createIssueFromWebReport(
        {
          ...payload,
          publicText: {
            summary: 'Resumen',
            description: 'Detalle',
            attachments: ['una.png', 'dos.png', 'tres.png'].map((name) => ({
              name,
              contentType: 'image/png',
              bytes: new Uint8Array([1]),
            })),
          },
        },
        env,
        async (input, init) => {
          const url = String(input)
          if (url.endsWith('/issues')) {
            return Response.json({ number: 22, html_url: 'https://x/issues/22' }, { status: 201 })
          }
          return url.includes(blocked) ? noResponse(init) : Response.json({ id: 7 })
        },
      ).then(settled)

      await vi.advanceTimersByTimeAsync(limit)

      expect(settled).toHaveBeenCalledWith({ number: 22, url: 'https://x/issues/22' })
    },
  )
})

describe('github issues service', () => {
  it('crea issue y devuelve número/url', async () => {
    const fakeFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            number: 99,
            html_url: 'https://github.com/org/repo/issues/99',
          }),
          {
            status: 201,
          },
        ),
    )

    const result = await createIssueFromWebReport(
      payload,
      {
        GITHUB_ISSUE_TOKEN: 'token',
        GITHUB_OWNER: 'org',
        GITHUB_REPO: 'repo',
      },
      fakeFetch,
    )

    expect(result.number).toBe(99)
    expect(result.url).toContain('/issues/99')
    expect(fakeFetch).toHaveBeenCalledTimes(1)
    const [, init] = fakeFetch.mock.calls[0]
    const body = JSON.parse(String(init?.body || '{}'))
    expect(body.labels).toEqual(
      expect.arrayContaining(['source:web-report', 'needs-triage', 'bug']),
    )
    expect(body.labels).not.toContain('type:bug')
    expect(body.type).toBe('Bug')
    expect(body).toMatchObject({
      title: 'Incidencia en Movimientos',
      body: expect.stringContaining(
        'Pantalla: Movimientos › Lista de movimientos\n\nReferencia del caso: 00000000-0000-4000-8000-000000000100',
      ),
    })
  })

  it('no repite el alta ante un 5xx, porque la issue pudo crearse', async () => {
    const fakeFetch = vi.fn<typeof fetch>(async () => new Response('bad gateway', { status: 502 }))

    const error = await captureError(createIssueFromWebReport(payload, env, fakeFetch))

    expect(error.message).toContain('GitHub API devolvió 502')
    expect(fakeFetch).toHaveBeenCalledTimes(1)
  })

  it('nombra el estado sin filtrar el cuerpo de GitHub en un fallo directo', async () => {
    const upstreamBody = 'UPSTREAM_BODY_MARKER_UNAUTHORIZED'
    const fakeFetch = vi.fn<typeof fetch>(async () => new Response(upstreamBody, { status: 401 }))

    const error = await captureError(
      createIssueFromWebReport(
        payload,
        {
          GITHUB_ISSUE_TOKEN: 'token',
          GITHUB_OWNER: 'org',
          GITHUB_REPO: 'repo',
        },
        fakeFetch,
      ),
    )

    expect(error.message).toContain('GitHub API devolvió 401')
    expect(error.message).not.toContain(upstreamBody)
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthPrincipal } from '../../../../src/lib/server/auth/principal'
import { createTestDb, type TestDatabase } from '../setup'
import { seedUser } from '../repositories/fixtures'

let currentDb: TestDatabase['db']
vi.mock('../../../../src/db/client', () => ({
  getDb: () => currentDb,
}))

interface FakeComment {
  id: number
  body: string
  issueNumber: number
  createdAt: string
  updatedAt: string
  login: string
  type?: string
  authorAssociation?: string
}

interface FakeIssue {
  number: number
  title: string
  state: 'OPEN' | 'CLOSED'
  stateReason: string | null
  duplicateOf?: FakeIssue | null
  comments?: FakeComment[]
  statusChangedAt?: string
  body?: string
}

interface FakeGithub {
  issues: Map<number, FakeIssue>
  comments: Map<number, FakeComment>
  calls: string[]
  queries: string[]
  failGraphql?: boolean
  failUser?: boolean
}

const OWNER = 'acme'
const REPO = 'finance-tracker'
const BOT = 'finance-bot'

/** Página de comentarios del final del hilo; el cursor es `c<índice>`. */
function commentPage(comments: FakeComment[], before: string | null, size: number) {
  const end = before ? Number(before.slice(1)) : comments.length
  const start = Math.max(0, end - size)
  return {
    nodes: comments.slice(start, end),
    totalCount: comments.length,
    pageInfo: {
      hasPreviousPage: start > 0,
      startCursor: start < comments.length ? `c${start}` : null,
    },
  }
}

function commentNodes(comments: FakeComment[]) {
  return comments.map((comment) => ({
    databaseId: comment.id,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
    body: comment.body,
    author: { __typename: comment.type ?? 'User', login: comment.login },
    authorAssociation: comment.authorAssociation ?? 'MEMBER',
  }))
}

function issueRef(
  issue: FakeIssue,
  pageSize: number,
  before: string | null = null,
  withComments = true,
): Record<string, unknown> {
  const page = commentPage(issue.comments ?? [], before, pageSize)
  return {
    number: issue.number,
    url: `https://github.com/${OWNER}/${REPO}/issues/${issue.number}`,
    title: issue.title,
    state: issue.state,
    stateReason: issue.stateReason,
    repository: { nameWithOwner: `${OWNER}/${REPO}` },
    timelineItems: {
      nodes: issue.statusChangedAt
        ? [{ __typename: 'ClosedEvent', createdAt: issue.statusChangedAt }]
        : [],
    },
    ...(withComments
      ? {
          comments: {
            totalCount: page.totalCount,
            pageInfo: page.pageInfo,
            nodes: commentNodes(page.nodes),
          },
        }
      : {}),
    ...(issue.duplicateOf
      ? { duplicateOf: issueRef(issue.duplicateOf, pageSize, null, withComments) }
      : {}),
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function installFakeGithub(state: FakeGithub): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      state.calls.push(`${init?.method ?? 'GET'} ${url}`)

      if (url.endsWith('/user')) {
        return state.failUser ? json({ message: 'boom' }, 500) : json({ login: BOT })
      }
      if (url.endsWith('/graphql')) {
        if (state.failGraphql) return json({ message: 'boom' }, 500)
        const body = JSON.parse(String(init?.body)) as {
          query: string
          variables: Record<string, unknown>
        }
        state.queries.push(body.query)
        // GitHub rechaza una consulta con la misma variable declarada dos veces:
        // reproducimos ese fallo para cubrir dos reportes que siguen la misma issue.
        const declarations = [...body.query.matchAll(/\$c(\d+):/g)].map((match) => match[1])
        if (new Set(declarations).size !== declarations.length) {
          return json({ errors: [{ type: 'BAD_REQUEST', message: 'duplicate variable' }] })
        }
        const pageSize = Number(/comments\(last: (\d+)/.exec(body.query)?.[1] ?? 100)

        // Hilo del detalle: una sola issue por variable, con paginación hacia atrás.
        if (body.query.includes('issue(number: $number)')) {
          const number = Number(body.variables.number)
          const before = typeof body.variables.before === 'string' ? body.variables.before : null
          const comments = state.issues.get(number)?.comments ?? []
          const page = commentPage(comments, before, pageSize)
          return json({
            data: {
              repository: {
                issue: {
                  body: state.issues.get(number)?.body ?? '',
                  comments: { ...page, nodes: commentNodes(page.nodes) },
                },
              },
            },
          })
        }

        // Página anterior de la ventana de novedades: un alias por issue.
        if (body.query.includes('before: $c')) {
          const repository: Record<string, unknown> = {}
          for (const match of body.query.matchAll(
            /i(\d+): issue\(number: (\d+)\) \{ comments\(last: (\d+), before: \$c\d+\)/g,
          )) {
            const number = Number(match[2])
            const comments = state.issues.get(number)?.comments ?? []
            const before = String(body.variables[`c${match[1]}`] ?? '')
            const page = commentPage(comments, before, Number(match[3]))
            repository[`i${match[1]}`] = {
              comments: { ...page, nodes: commentNodes(page.nodes) },
            }
          }
          return json({ data: { repository } })
        }

        const repository: Record<string, unknown> = {}
        for (const match of body.query.matchAll(/i(\d+): issue\(number: (\d+)\)/g)) {
          const issue = state.issues.get(Number(match[2]))
          repository[`i${match[1]}`] = issue ? issueRef(issue, pageSize) : null
        }
        return json({ data: { repository } })
      }

      const commentMatch = /\/issues\/comments\/(\d+)$/.exec(url)
      if (commentMatch) {
        const comment = state.comments.get(Number(commentMatch[1]))
        if (!comment) return json({ message: 'Not Found' }, 404)
        if (init?.method === 'DELETE') {
          state.comments.delete(comment.id)
          return new Response(null, { status: 204 })
        }
        if (init?.method === 'PATCH') {
          const payload = JSON.parse(String(init.body)) as { body: string }
          comment.body = payload.body
          comment.updatedAt = '2026-10-05T00:00:00.000Z'
        }
        return json({
          id: comment.id,
          body: comment.body,
          issue_url: `https://api.github.com/repos/${OWNER}/${REPO}/issues/${comment.issueNumber}`,
          created_at: comment.createdAt,
          updated_at: comment.updatedAt,
          user: { login: comment.login, type: comment.type ?? 'User' },
        })
      }

      const createMatch = /\/issues\/(\d+)\/comments$/.exec(url)
      if (createMatch && init?.method === 'POST') {
        const payload = JSON.parse(String(init.body)) as { body: string }
        const comment: FakeComment = {
          id: 9000 + state.comments.size,
          body: payload.body,
          issueNumber: Number(createMatch[1]),
          createdAt: '2026-10-06T00:00:00.000Z',
          updatedAt: '2026-10-06T00:00:00.000Z',
          login: BOT,
        }
        state.comments.set(comment.id, comment)
        return json(
          {
            id: comment.id,
            body: comment.body,
            issue_url: `https://api.github.com/repos/${OWNER}/${REPO}/issues/${comment.issueNumber}`,
            created_at: comment.createdAt,
            updated_at: comment.updatedAt,
            user: { login: comment.login, type: comment.type ?? 'User' },
          },
          201,
        )
      }

      return json({ message: `sin ruta falsa para ${url}` }, 500)
    }),
  )
}

function principal(userId: string): AuthPrincipal {
  return { userId, email: `${userId}@example.com`, provider: 'test', subject: userId }
}

function context(
  userId: string | null,
  params: Record<string, string> = {},
  body?: unknown,
  options: { token?: string; query?: string; botLogin?: string | null } = {},
) {
  const request = new Request(`https://app.example.com/api/reports${options.query ?? ''}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return {
    request,
    params,
    locals: {
      ...(userId ? { principal: principal(userId) } : {}),
      runtimeEnv: {
        GITHUB_ISSUE_TOKEN: options.token ?? 'token',
        GITHUB_OWNER: OWNER,
        GITHUB_REPO: REPO,
        ...(options.botLogin === null ? {} : { GITHUB_BOT_LOGIN: options.botLogin ?? BOT }),
      },
    },
  } as never
}

async function record(
  userId: string,
  issueNumber: number,
  submittedAt = '2026-10-01T00:00:00.000Z',
  originalBody?: string,
) {
  const { issueReportsRepository } = await import('../../../../src/db/repositories')
  const { runWithDb } = await import('../../../../src/db/database')
  await runWithDb(
    currentDb,
    issueReportsRepository.recordSubmission(userId, issueNumber, submittedAt, originalBody),
  )
}

describe('/api/reports', () => {
  let testDb: TestDatabase
  let state: FakeGithub
  let userA: { id: string }
  let userB: { id: string }

  beforeEach(async () => {
    testDb = createTestDb()
    currentDb = testDb.db
    userA = await seedUser(testDb.db, 'a@example.com')
    userB = await seedUser(testDb.db, 'b@example.com')
    state = {
      issues: new Map(),
      comments: new Map(),
      calls: [],
      queries: [],
    }
    installFakeGithub(state)
  })

  afterEach(() => {
    testDb.close()
    vi.unstubAllGlobals()
  })

  it('responde 401 sin principal', async () => {
    const { GET } = await import('../../../../src/pages/api/reports/index')
    const response = await GET(context(null))
    expect(response.status).toBe(401)
  })

  it('lista solo los reportes de la cuenta con su estado', async () => {
    await record(userA.id, 10)
    await record(userB.id, 20)
    state.issues.set(10, { number: 10, title: 'A', state: 'OPEN', stateReason: null })
    state.issues.set(20, { number: 20, title: 'B', state: 'OPEN', stateReason: null })

    const { GET } = await import('../../../../src/pages/api/reports/index')
    const response = await GET(context(userA.id))
    const body = (await response.json()) as { reports: Array<{ number: number }> }
    expect(body.reports.map((report) => report.number)).toEqual([10])
  })

  it('avisa de un comentario nuevo del mantenedor en un reporte normal', async () => {
    await record(userA.id, 10, '2026-10-01T00:00:00.000Z')
    state.issues.set(10, {
      number: 10,
      title: 'Abierta',
      state: 'OPEN',
      stateReason: null,
      comments: [
        {
          id: 1,
          body: 'Lo revisamos esta semana.',
          issueNumber: 10,
          createdAt: '2026-10-20T00:00:00.000Z',
          updatedAt: '2026-10-20T00:00:00.000Z',
          login: 'ana',
        },
      ],
    })

    const { GET } = await import('../../../../src/pages/api/reports/index')
    const body = (await (await GET(context(userA.id))).json()) as {
      reports: Array<{ hasUpdates: boolean; lastMessage?: unknown }>
    }
    expect(body.reports[0]).toMatchObject({
      hasUpdates: true,
      lastMessage: {
        author: 'ana',
        text: 'Lo revisamos esta semana.',
        createdAt: '2026-10-20T00:00:00.000Z',
      },
    })
  })

  it('dice lo último que se habló, también si es una aclaración guardada en la app', async () => {
    for (const number of [10, 11, 12]) {
      await record(userA.id, number)
      state.issues.set(number, { number, title: 'A', state: 'OPEN', stateReason: null })
    }
    const comment = {
      id: 1,
      body: '¿En móvil?',
      issueNumber: 10,
      createdAt: '2026-10-02T00:00:00.000Z',
      updatedAt: '2026-10-02T00:00:00.000Z',
      login: 'ana',
    }
    state.issues.get(10)!.comments = [comment]
    state.issues.get(11)!.comments = [
      comment,
      { ...comment, id: 2, body: 'De un desconocido', login: 'x', authorAssociation: 'NONE' },
    ]
    const { addComment } = await import('../../../../src/db/repositories/private-reports')
    const { issueReportsRepository } = await import('../../../../src/db/repositories')
    const { runWithDb } = await import('../../../../src/db/database')
    const row = await runWithDb(currentDb, issueReportsRepository.getByUserAndNumber(userA.id, 10))
    for (const [text, at] of [
      ['Sí, solo ahí', '2026-10-04T00:00:00.000Z'],
      ['Miro', '2026-10-03T00:00:00.000Z'],
    ])
      await runWithDb(currentDb, addComment(row!.id, text, [], at))

    const { GET } = await import('../../../../src/pages/api/reports/index')
    const body = (await (await GET(context(userA.id))).json()) as {
      reports: Array<{ number: number; lastMessage: { author: string; text: string } | null }>
    }
    const said = body.reports
      .sort((a, b) => a.number - b.number)
      .map(({ lastMessage }) => lastMessage && `${lastMessage.author}: ${lastMessage.text}`)
    expect(said).toEqual(['Tú: Sí, solo ahí', 'ana: ¿En móvil?', null])
  })

  it('devuelve 404 uniforme y sin llamar a GitHub al pedir el reporte de otra cuenta', async () => {
    await record(userA.id, 10)
    const { GET } = await import('../../../../src/pages/api/reports/[number]/index')
    const response = await GET(context(userB.id, { number: '10' }))
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ ok: false, error: 'Reporte no encontrado.' })
    expect(state.calls).toEqual([])
  })

  it('pagina la lista y cuenta los avisos de las páginas que aún no se han cargado', async () => {
    for (let number = 1; number <= 25; number += 1) {
      await record(userA.id, number, `2026-10-${String(number).padStart(2, '0')}T00:00:00.000Z`)
      state.issues.set(number, {
        number,
        title: `Reporte ${number}`,
        state: 'OPEN',
        stateReason: null,
      })
    }
    // La novedad vive en la entrada más antigua: cae en la segunda página.
    state.issues.get(1)!.comments = [
      {
        id: 1,
        body: 'Lo revisamos.',
        issueNumber: 1,
        createdAt: '2026-10-26T00:00:00.000Z',
        updatedAt: '2026-10-26T00:00:00.000Z',
        login: 'ana',
      },
    ]

    const { GET } = await import('../../../../src/pages/api/reports/index')
    const first = (await (await GET(context(userA.id))).json()) as {
      reports: Array<{ number: number }>
      hasMore: boolean
      nextCursor: string | null
      unseenCount: number
    }
    expect(first.reports.map((report) => report.number)).toEqual(
      Array.from({ length: 20 }, (_, index) => 25 - index),
    )
    expect(first.hasMore).toBe(true)
    expect(first.nextCursor).not.toBeNull()
    expect(first.unseenCount).toBe(1)

    const second = (await (
      await GET(
        context(userA.id, {}, undefined, {
          query: `?cursor=${encodeURIComponent(first.nextCursor as string)}`,
        }),
      )
    ).json()) as {
      reports: Array<{ number: number }>
      hasMore: boolean
      nextCursor: string | null
      unseenCount?: number
    }
    expect(second.reports.map((report) => report.number)).toEqual([5, 4, 3, 2, 1])
    expect(second.hasMore).toBe(false)
    expect(second.nextCursor).toBeNull()
    expect(second.unseenCount).toBeUndefined()
  })

  it('sigue paginando el hilo hasta encontrar el aviso del mantenedor', async () => {
    await record(userA.id, 10, '2026-10-05T00:00:00.000Z')
    const comments = Array.from({ length: 30 }, (_, index) => ({
      id: index + 1,
      body:
        index === 0
          ? 'Lo miramos con calma.'
          : `<!-- finance-tracker:reporter-comment user=${userA.id} -->\n**Aclaración del reportero**\n\nnota ${index}`,
      issueNumber: 10,
      createdAt: `2026-10-${String(10 + Math.floor(index / 10)).padStart(2, '0')}T${String(index % 10).padStart(2, '0')}:00:00.000Z`,
      updatedAt: '2026-10-11T00:00:00.000Z',
      login: index === 0 ? 'ana' : BOT,
    }))
    state.issues.set(10, {
      number: 10,
      title: 'Abierta',
      state: 'OPEN',
      stateReason: null,
      comments,
    })

    const { GET } = await import('../../../../src/pages/api/reports/index')
    const body = (await (await GET(context(userA.id))).json()) as {
      reports: Array<{ hasUpdates: boolean }>
    }
    expect(body.reports[0]?.hasUpdates).toBe(true)
    expect(state.queries.some((query) => query.includes('before: $c'))).toBe(true)
  })

  it('devuelve el hilo completo aunque supere una página de comentarios', async () => {
    await record(userA.id, 10)
    state.issues.set(10, {
      number: 10,
      title: 'Abierta',
      state: 'OPEN',
      stateReason: null,
      comments: Array.from({ length: 150 }, (_, index) => ({
        id: index + 1,
        body: `Comentario ${index + 1}`,
        issueNumber: 10,
        createdAt: `2026-09-${String(1 + (index % 28)).padStart(2, '0')}T00:00:00.000Z`,
        updatedAt: '2026-09-01T00:00:00.000Z',
        login: 'ana',
      })),
    })

    const { GET } = await import('../../../../src/pages/api/reports/[number]/index')
    const response = await GET(context(userA.id, { number: '10' }))
    const body = (await response.json()) as {
      detail: { thread: Array<{ id: number }> }
    }
    expect(body.detail.thread).toHaveLength(150)
    expect(body.detail.thread[0]?.id).toBe(1)
    expect(state.queries.filter((query) => query.includes('issue(number: $number)'))).toHaveLength(
      2,
    )
  })

  it('devuelve el detalle con el hilo de la principal y oculta automatización y ajenos', async () => {
    await record(userA.id, 10)
    state.issues.set(10, {
      number: 10,
      title: 'Original',
      state: 'CLOSED',
      stateReason: 'DUPLICATE',
      duplicateOf: { number: 20, title: 'Principal', state: 'OPEN', stateReason: null },
    })
    state.issues.set(20, {
      number: 20,
      title: 'Principal',
      state: 'OPEN',
      stateReason: null,
      comments: [
        {
          id: 1,
          body: 'Lo revisamos.',
          issueNumber: 20,
          createdAt: '2026-10-02T00:00:00.000Z',
          updatedAt: '2026-10-02T00:00:00.000Z',
          login: 'ana',
        },
        {
          id: 2,
          body: '## Agent Brief\n\nContexto añadido por la skill.',
          issueNumber: 20,
          createdAt: '2026-10-02T01:00:00.000Z',
          updatedAt: '2026-10-02T01:00:00.000Z',
          login: 'github-actions[bot]',
        },
        {
          id: 3,
          body: '<!-- finance-tracker:reporter-comment user=otro -->\n**Aclaración del reportero**\n\notra',
          issueNumber: 20,
          createdAt: '2026-10-02T02:00:00.000Z',
          updatedAt: '2026-10-02T02:00:00.000Z',
          login: BOT,
        },
        {
          id: 4,
          body: `<!-- finance-tracker:reporter-comment user=${userA.id} -->\n**Aclaración del reportero**\n\nmía`,
          issueNumber: 20,
          createdAt: '2026-10-02T03:00:00.000Z',
          updatedAt: '2026-10-02T03:00:00.000Z',
          login: BOT,
        },
        {
          id: 5,
          body: 'Yo también lo veo, pero no soy del equipo.',
          issueNumber: 20,
          createdAt: '2026-10-02T04:00:00.000Z',
          updatedAt: '2026-10-02T04:00:00.000Z',
          login: 'tercero',
          authorAssociation: 'NONE',
        },
      ],
    })

    const { GET } = await import('../../../../src/pages/api/reports/[number]/index')
    const response = await GET(context(userA.id, { number: '10' }))
    const body = (await response.json()) as {
      detail: {
        threadIssue: { number: number }
        thread: Array<{ id: number; kind: string; text: string; editable: boolean }>
      }
    }
    expect(body.detail.threadIssue.number).toBe(20)
    expect(body.detail.thread.map((item) => item.id)).toEqual([1, 4])
    expect(body.detail.thread[1]).toMatchObject({
      kind: 'reporter',
      text: 'mía',
      editable: false,
      deletable: true,
    })
  })

  describe('descripciones del detalle', () => {
    const original = [
      '## Reporte desde la web',
      '',
      '### Resumen',
      'Faltan campos',
      '',
      '### Problema o solicitud',
      'Quiero ver mi descripción',
      '',
      '### Contexto de ejecución',
      '- Navegador: Chrome',
      '',
      '### Reportero',
      '- Email: a@example.com',
    ].join('\n')

    async function detailOf(number: string) {
      const { GET } = await import('../../../../src/pages/api/reports/[number]/index')
      const response = await GET(context(userA.id, { number }))
      return (await response.json()) as {
        detail: { original: string | null; issueDescription: string | null }
      }
    }

    it('muestra la descripción original y la enriquecida sin contexto ni reportero', async () => {
      await record(userA.id, 10, undefined, original)
      state.issues.set(10, {
        number: 10,
        title: 'Abierta',
        state: 'OPEN',
        stateReason: null,
        body: [
          '## Qué se pide',
          'Mostrar la descripción inicial y la enriquecida.',
          '',
          '### Contexto de ejecución',
          '- Navegador: Chrome',
          '',
          '### Reportero',
          '- Email: a@example.com',
        ].join('\n'),
      })

      const { detail } = await detailOf('10')
      expect(detail.original).toBe(
        '### Resumen\nFaltan campos\n\n### Problema o solicitud\nQuiero ver mi descripción',
      )
      expect(detail.issueDescription).toBe(
        '## Qué se pide\nMostrar la descripción inicial y la enriquecida.',
      )
    })

    it('no expone el cuerpo de la principal que se sigue', async () => {
      await record(userA.id, 10, undefined, original)
      state.issues.set(10, {
        number: 10,
        title: 'Original',
        state: 'CLOSED',
        stateReason: 'DUPLICATE',
        body: original,
        duplicateOf: { number: 20, title: 'Principal', state: 'OPEN', stateReason: null },
      })
      state.issues.set(20, {
        number: 20,
        title: 'Principal',
        state: 'OPEN',
        stateReason: null,
        body: 'Texto de otra persona',
      })

      const { detail } = await detailOf('10')
      expect(detail.original).toContain('Faltan campos')
      expect(detail.issueDescription).toBeNull()
    })
  })

  it('rechaza comentar en un hilo cerrado con 409', async () => {
    await record(userA.id, 10)
    state.issues.set(10, {
      number: 10,
      title: 'Cerrada',
      state: 'CLOSED',
      stateReason: 'COMPLETED',
    })
    const { POST } = await import('../../../../src/pages/api/reports/[number]/comments/index')
    const response = await POST(context(userA.id, { number: '10' }, { text: 'hola' }))
    expect(response.status).toBe(409)
  })

  it('guarda una aclaración privada y la devuelve al leer el hilo', async () => {
    await record(userA.id, 10)
    state.issues.set(10, { number: 10, title: 'Abierta', state: 'OPEN', stateReason: null })
    const { POST } = await import('../../../../src/pages/api/reports/[number]/comments/index')
    const response = await POST(context(userA.id, { number: '10' }, { text: 'Ocurre en móvil' }))
    expect(response.status).toBe(201)
    const body = (await response.json()) as { comment: { kind: string; text: string } }
    expect(body.comment).toMatchObject({ kind: 'reporter', text: 'Ocurre en móvil' })
    const { GET } = await import('../../../../src/pages/api/reports/[number]/index')
    const detail = await GET(context(userA.id, { number: '10' }))
    expect(await detail.json()).toMatchObject({ detail: { thread: [body.comment] } })
    expect(state.calls.some((call) => call.startsWith('POST ') && call.endsWith('/comments'))).toBe(
      false,
    )
  })

  it('no guarda dos veces una aclaración reenviada con el mismo identificador', async () => {
    await record(userA.id, 10)
    state.issues.set(10, { number: 10, title: 'Abierta', state: 'OPEN', stateReason: null })
    const { POST } = await import('../../../../src/pages/api/reports/[number]/comments/index')
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')
    const send = async (requestId: string) => {
      const response = await POST(
        context(
          userA.id,
          { number: '10' },
          {
            text: 'Ocurre en móvil',
            attachments: [{ name: 'captura.png', contentType: 'image/png', data: png }],
            requestId,
          },
        ),
      )
      expect(response.status).toBe(201)
      return ((await response.json()) as { comment: unknown }).comment
    }
    const first = await send('6f1c2d0e-6a55-4c0b-9a53-0d7b1c1f0a01')
    expect(await send('6f1c2d0e-6a55-4c0b-9a53-0d7b1c1f0a01')).toEqual(first)
    const second = await send('6f1c2d0e-6a55-4c0b-9a53-0d7b1c1f0a02')
    const { GET } = await import('../../../../src/pages/api/reports/[number]/index')
    const { detail } = await (await GET(context(userA.id, { number: '10' }))).json()
    expect(detail.thread).toHaveLength(2)
    expect(detail.thread).toEqual(expect.arrayContaining([first, second]))
  })

  it('conserva el título y las aclaraciones de una issue borrada en GitHub', async () => {
    const { saveSubmission } = await import('../../../../src/db/repositories/private-reports')
    const { runWithDb } = await import('../../../../src/db/database')
    await runWithDb(
      currentDb,
      saveSubmission(userA.id, {
        caseReference: '6f1c2d0e-6a55-4c0b-9a53-0d7b1c1f0a01',
        issueNumber: 10,
        submittedAt: '2026-10-01T00:00:00.000Z',
        title: 'El gráfico no respeta el filtro',
        body: '',
        attachments: [],
      }),
    )
    state.issues.set(10, { number: 10, title: 'Pública', state: 'OPEN', stateReason: null })
    const { POST } = await import('../../../../src/pages/api/reports/[number]/comments/index')
    await POST(context(userA.id, { number: '10' }, { text: 'Ocurre en móvil' }))
    state.issues.delete(10)

    const report = { unavailable: true, title: 'El gráfico no respeta el filtro' }
    const { GET: list } = await import('../../../../src/pages/api/reports/index')
    expect(await (await list(context(userA.id))).json()).toMatchObject({ reports: [report] })
    const { GET } = await import('../../../../src/pages/api/reports/[number]/index')
    expect(await (await GET(context(userA.id, { number: '10' }))).json()).toMatchObject({
      detail: { report, thread: [{ text: 'Ocurre en móvil', editable: false }] },
    })
  })

  it('prohíbe editar un comentario sin el marcador propio', async () => {
    await record(userA.id, 10)
    state.issues.set(10, { number: 10, title: 'Abierta', state: 'OPEN', stateReason: null })
    state.comments.set(50, {
      id: 50,
      body: 'Un comentario del mantenedor',
      issueNumber: 10,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
      login: 'ana',
    })
    const { PATCH } =
      await import('../../../../src/pages/api/reports/[number]/comments/[commentId]')
    const response = await PATCH(
      context(userA.id, { number: '10', commentId: '50' }, { text: 'cambio', keepAttachments: [] }),
    )
    expect(response.status).toBe(403)
  })

  it('devuelve 404 si el comentario existe pero no pertenece a este reporte', async () => {
    await record(userA.id, 10)
    state.issues.set(10, { number: 10, title: 'Abierta', state: 'OPEN', stateReason: null })
    state.issues.set(20, { number: 20, title: 'Otro reporte', state: 'OPEN', stateReason: null })
    state.comments.set(50, {
      id: 50,
      body: `<!-- finance-tracker:reporter-comment user=${userA.id} -->\n**Aclaración del reportero**\n\nmía`,
      issueNumber: 20,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
      login: BOT,
    })

    const { PATCH } =
      await import('../../../../src/pages/api/reports/[number]/comments/[commentId]')
    const response = await PATCH(
      context(userA.id, { number: '10', commentId: '50' }, { text: 'cambio', keepAttachments: [] }),
    )
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ ok: false, error: 'Reporte no encontrado.' })
  })
})

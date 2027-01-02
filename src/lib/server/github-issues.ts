/**
 * GitHub issue creation for the in-app report form (ADR-0006).
 *
 * Returns `Effect<CreatedIssue, GithubIssueError, Http>`: retries and the
 * type-less fallback are composed, and HTTP enters through the `Http` service.
 */

import { Data, Duration, Effect } from 'effect'
import {
  publicReportSummary,
  type ReportScreen,
  type ReportTopic,
} from '../../domain/reports/diagnostic'
import { reportPlace, type ReportBlock } from '../../domain/reports/report-blocks'
import { sanitizeReporterText } from '../../domain/reports/reporter-comment'
import type { RuntimeEnv } from './runtime-env'
import { Http } from './http'
import {
  fetchRepositoryId,
  GITHUB_API_BASE,
  GITHUB_TIMEOUT,
  githubConfig,
  githubHeaders,
} from './github-api'
import { uploadIssueAttachment } from './issue-attachments'
import type { IssueReportPayload, ResolvedAttachment } from './issue-report-schema'

const TYPE_RETRY_STATUS = new Set([400, 403, 404, 422])
const MAX_RETRIES = 2
const RETRY_DELAY_MS = 500

type ReportType = IssueReportPayload['type']

export class GithubIssueError extends Data.TaggedError('GithubIssueError')<{
  message: string
  /** GitHub no confirmó el alta, pero pudo haberla hecho. */
  maybeCreated?: boolean
}> {}

interface IssueResponse {
  ok: boolean
  status: number
  data: { number?: number; html_url?: string } | null
}

function postIssue(
  request: typeof fetch,
  token: string,
  owner: string,
  repo: string,
  body: object,
): Effect.Effect<IssueResponse, GithubIssueError> {
  return Effect.tryPromise({
    try: async (signal) => {
      const response = await request(`${GITHUB_API_BASE}/repos/${owner}/${repo}/issues`, {
        method: 'POST',
        headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      })
      if (!response.ok) {
        // El estado ya dice que se rechazó; un cuerpo colgado no debe convertirlo en una duda.
        void response.body?.cancel()
        return { ok: false, status: response.status, data: null }
      }
      const data = (await response.json().catch(() => null)) as IssueResponse['data']
      return { ok: true, status: response.status, data }
    },
    catch: () =>
      new GithubIssueError({ message: 'No se pudo contactar con GitHub.', maybeCreated: true }),
  }).pipe(
    Effect.timeout(GITHUB_TIMEOUT),
    Effect.catchTag('TimeoutError', () =>
      Effect.fail(
        new GithubIssueError({ message: 'GitHub no respondió a tiempo.', maybeCreated: true }),
      ),
    ),
  )
}

/** Retries only a rate limit: after a 5xx GitHub may have created the issue already. */
function postWithRetry(
  request: typeof fetch,
  token: string,
  owner: string,
  repo: string,
  body: object,
): Effect.Effect<IssueResponse, GithubIssueError> {
  return Effect.gen(function* () {
    let response = yield* postIssue(request, token, owner, repo, body)
    let attempt = 0
    while (attempt < MAX_RETRIES && response.status === 429) {
      yield* Effect.sleep(Duration.millis(RETRY_DELAY_MS * (attempt + 1)))
      response = yield* postIssue(request, token, owner, repo, body)
      attempt += 1
    }
    return response
  })
}

/**
 * Sube las capturas a GitHub y devuelve su bloque Markdown. Un fallo no impide crear el reporte.
 * Van a la vez para que varias subidas bloqueadas no agoten la espera del proxy.
 */
function publishAttachments(
  attachments: ResolvedAttachment[],
  config: { token: string; owner: string; repo: string },
) {
  return Effect.gen(function* () {
    if (attachments.length === 0) return ''
    const http = yield* Http
    const repositoryId = yield* fetchRepositoryId(config).pipe(Effect.orElseSucceed(() => null))
    const lines = yield* Effect.forEach(
      attachments,
      (attachment) =>
        Effect.gen(function* () {
          // Los corchetes romperían la referencia Markdown; el nombre solo es alt text.
          const alt = attachment.name.replace(/[[\]()]/g, '')
          const url =
            repositoryId === null
              ? null
              : yield* uploadIssueAttachment(attachment, {
                  fetch: http.request,
                  headers: githubHeaders(config.token),
                  repositoryId,
                }).pipe(Effect.orElseSucceed(() => null))
          return url ? `![${alt}](${url})` : `- ${alt}: no se pudo subir a GitHub.`
        }),
      { concurrency: 'unbounded' },
    )
    return `### Capturas\n${lines.join('\n')}\n\n`
  })
}

export function createIssueFromWebReport(
  report: {
    type: ReportType
    screen: ReportScreen
    block?: ReportBlock
    reference: string
    topic?: ReportTopic
    publicText?: { summary: string; description: string; attachments?: ResolvedAttachment[] }
  },
  env: RuntimeEnv,
) {
  return Effect.gen(function* () {
    const { request } = yield* Http
    const { token, owner, repo } = yield* githubConfig(env).pipe(
      Effect.mapError((error) => new GithubIssueError({ message: error.message })),
    )
    const type = report.type === 'bug' ? 'Bug' : 'Feature'
    const technicalSummary = publicReportSummary(report.type, report.screen, report.topic)
    const title = report.publicText?.summary || technicalSummary
    const description = report.publicText?.description
      ? sanitizeReporterText(report.publicText.description)
      : technicalSummary
    const attachments = report.publicText?.attachments ?? []
    const attachmentSection = yield* publishAttachments(attachments, { token, owner, repo })
    const base = {
      title,
      body: `## Reporte desde la web\n\n${description}\n\n${attachmentSection}Pantalla: ${reportPlace(report.screen, report.block)}\n\nReferencia del caso: ${report.reference}\n\n<!-- web-report-private -->`,
      labels: ['source:web-report', 'needs-triage', type.toLowerCase()],
    }
    let response = yield* postWithRetry(request, token, owner, repo, { ...base, type })
    if (TYPE_RETRY_STATUS.has(response.status)) {
      response = yield* postWithRetry(request, token, owner, repo, base)
    }
    if (!response.ok) {
      return yield* new GithubIssueError({
        message: `GitHub API devolvió ${response.status}.`,
        maybeCreated: response.status >= 500,
      })
    }
    const { data } = response
    if (!Number.isSafeInteger(data?.number) || !data?.number || !data.html_url) {
      return yield* new GithubIssueError({
        message: 'Respuesta inválida al crear issue en GitHub.',
        maybeCreated: true,
      })
    }
    return { number: data.number, url: data.html_url }
  })
}

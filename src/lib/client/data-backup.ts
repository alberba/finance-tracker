/**
 * Backup and restore of the dataset for the Datos page: wraps
 * `GET /api/data/export` and `POST /api/data/import?mode=replace`.
 *
 * The file is the server's relational export, not the in-memory `State`,
 * so restoring it rebuilds the user's rows on the server. The former whole-state JSON
 * has another shape and is refused before it reaches the server.
 *
 * Both operations report failure as a value (`BackupResult`) because the Datos
 * page shows it inline; the transport is still typed, so callers run the
 * effect at their edge.
 */

import { Effect } from 'effect'

import { DATA_EXPORT_FORMAT } from '../data-export-format'
import { readJson, sendWithinSilence, type ClientHttp } from './http'
import { newId } from '../ids'

const NO_ANSWER = 'El servidor no responde.'
export const DAMAGED_BACKUP =
  'El archivo está dañado o guardado con otra codificación. Usa la copia original.'

/** With them the server refuses the request if another account signed in meanwhile. */
export const identityHeaders = (userId: string | null): Record<string, string> =>
  userId ? { 'X-Finance-User-Id': userId } : {}

export type BackupResult<T> = { ok: true; value: T } | { ok: false; error: string }

/**
 * `skipped` is null when the answer was lost but the server did restore the copy. `unknown`: the
 * copy was sent and nothing tells whether it was restored.
 */
export type RestoreResult = BackupResult<{ skipped: number | null }> | { ok: false; unknown: true }

export const fetchBackup = (
  userId: string | null = null,
): Effect.Effect<BackupResult<string>, never, ClientHttp> =>
  Effect.gen(function* () {
    const response = yield* sendWithinSilence('/api/data/export', {
      headers: identityHeaders(userId),
    }).pipe(Effect.orElseSucceed(() => null))
    if (!response) return { ok: false, error: NO_ANSWER }
    const body = (yield* readJson(response).pipe(Effect.orElseSucceed(() => null))) as {
      format?: unknown
      error?: string
    } | null
    if (!response.ok) {
      return { ok: false, error: body?.error ?? `El servidor respondió ${response.status}` }
    }
    if (body?.format !== DATA_EXPORT_FORMAT) {
      return { ok: false, error: 'La copia recibida no es válida.' }
    }
    return { ok: true, value: JSON.stringify(body, null, 2) }
  })

/**
 * The text of a backup file: UTF-8, or UTF-16 with its byte order mark. Null when the bytes are
 * something else: reading them anyway would turn every accent into «�» and save it so.
 */
export function decodeBackup(content: ArrayBuffer): string | null {
  const [first, second] = new Uint8Array(content)
  const encoding =
    first === 0xff && second === 0xfe
      ? 'utf-16le'
      : first === 0xfe && second === 0xff
        ? 'utf-16be'
        : 'utf-8'
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(content)
  } catch {
    return null
  }
}

const NOT_A_BACKUP =
  'El archivo no es una copia de esta app; los extractos del banco no se pueden importar.'

/** Why the text of a file is not a backup, or null. The demo's is its whole `State`, with no format. */
export function backupProblem(content: string, demo = false): string | null {
  let payload: unknown
  try {
    payload = JSON.parse(content)
  } catch {
    // A copy cut short, not some other file.
    return content.trimStart().startsWith('{') ? DAMAGED_BACKUP : NOT_A_BACKUP
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return NOT_A_BACKUP
  if (demo) return 'transactions' in payload ? null : NOT_A_BACKUP
  return (payload as { format?: unknown }).format === DATA_EXPORT_FORMAT
    ? null
    : 'El archivo no es una copia exportada desde esta versión. Exporta de nuevo desde Datos.'
}

/** The same for a file just chosen, before anything is sent. */
export function backupFileProblem(content: ArrayBuffer, demo: boolean): string | null {
  const text = decodeBackup(content)
  if (text !== null) return backupProblem(text, demo)
  // Bank statements often come in Latin-1 too: only what looks like JSON is a damaged copy.
  return new TextDecoder('latin1').decode(content).trimStart().startsWith('{')
    ? DAMAGED_BACKUP
    : NOT_A_BACKUP
}

interface PublishedChange {
  entityType: string
  changeType: string
  payload?: string | null
}

/** The server's changes after `since`; null when the app did not answer. */
const readChanges = (since: number, headers: Record<string, string>) =>
  sendWithinSilence(`/api/changes?since=${since}`, { headers }).pipe(
    Effect.flatMap((response) =>
      readJson(response).pipe(
        Effect.map((body) => ({
          status: response.status,
          body: body as {
            revision?: number
            changes?: PublishedChange[]
            error?: string
          } | null,
        })),
      ),
    ),
    Effect.orElseSucceed(() => null),
  )

/**
 * Whether the changes the server published after `since` have what a request without an answer
 * asked for. «No» proves nothing: it may still be on its way. A lost network often takes the first
 * questions too, so it asks three times.
 */
const wasPublished = (
  isPublished: (changes: PublishedChange[]) => boolean,
  since: number,
  headers: Record<string, string>,
) =>
  Effect.gen(function* () {
    for (let attempt = 1; ; attempt += 1) {
      const changes = (yield* readChanges(since, headers))?.body?.changes
      if (changes) return isPublished(changes)
      if (attempt === 3) return false
      yield* Effect.sleep(3000)
    }
  })

const wasRestored = (restoreId: string, since: number, headers: Record<string, string>) => {
  const published = JSON.stringify(restoreId)
  return wasPublished(
    (changes) =>
      changes.some(({ entityType, payload }) => entityType === 'reset' && payload === published),
    since,
    headers,
  )
}

/** Whether everything was deleted after `since`, with no copy restored on top. */
export const wasWiped = (since: number, headers: Record<string, string>) =>
  wasPublished(
    (changes) =>
      changes.findLast(({ entityType }) => entityType === 'reset')?.changeType === 'remove',
    since,
    headers,
  )

/**
 * Sends the copy once. The revision read before it is what tells later, if the answer is lost,
 * whether it was restored; a server that does not even answer that is not sent the copy.
 */
export const restoreBackup = (
  content: string,
  userId: string | null = null,
): Effect.Effect<RestoreResult, never, ClientHttp> =>
  Effect.gen(function* () {
    const problem = backupProblem(content)
    if (problem) return { ok: false, error: problem }

    const headers = identityHeaders(userId)
    const restoreId = newId()
    // Past any revision: only the current one comes back, without the changes.
    const before = yield* readChanges(Number.MAX_SAFE_INTEGER, headers)
    const revision = before?.body?.revision
    if (revision === undefined) {
      return { ok: false, error: before?.body?.error ?? NO_ANSWER }
    }

    const response = yield* sendWithinSilence('/api/data/import?mode=replace', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', 'X-Restore-Id': restoreId },
      body: content,
    }).pipe(Effect.orElseSucceed(() => null))
    const body = (response &&
      (yield* readJson(response).pipe(Effect.orElseSucceed(() => null)))) as {
      ok?: boolean
      error?: string
      skipped?: Record<string, number>
    } | null
    if (!body?.ok) {
      if (body?.error) return { ok: false, error: body.error }
      if (response && response.status >= 400 && response.status < 500) {
        return { ok: false, error: `El servidor respondió ${response.status}` }
      }
      return (yield* wasRestored(restoreId, revision, headers))
        ? { ok: true, value: { skipped: null } }
        : { ok: false, unknown: true }
    }
    const skipped = Object.values(body.skipped ?? {}).reduce((total, count) => total + count, 0)
    return { ok: true, value: { skipped } }
  })

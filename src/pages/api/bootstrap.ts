/**
 * `GET /api/bootstrap?year` — pure read, never writes: this never
 * auto-seeds on miss. Returns the full private dataset a client needs to initialize
 * its local cache, plus the current sync revision cursor so it can resume
 * incremental sync via `GET /api/changes?since=<revision>` afterwards.
 *
 * `year` (optional) narrows `transactions`/`budgetEntries`/`wealthSnapshots`
 * to that calendar year — the common case for the dashboard's initial
 * paint — while every other collection (accounts, categories, goals, etc.)
 * is small enough to always return in full.
 *
 * The answer carries an `ETag` of its content: a client that already holds
 * that very dataset sends it back as `If-None-Match` and gets a `304` with no
 * body to download, decode or render (`src/lib/server/bootstrap-etag.ts`).
 *
 * The assembly itself lives in `src/lib/server/bootstrap-payload.ts` so the
 * round-trip test harness can exercise it without HTTP.
 */

import type { APIRoute } from 'astro'
import { getDb } from '../../db/client'
import { buildBootstrapPayload } from '../../lib/server/bootstrap-payload'
import { currentBootstrapEtag, serializeBootstrap } from '../../lib/server/bootstrap-etag'
import { runServer } from '../../lib/server/runtime'
import { jsonResponse, requirePrincipal, withApiErrorHandling } from '../../lib/server/api-auth'

function parseYear(raw: string | null): number | undefined | 'invalid' {
  if (!raw) {
    return undefined
  }
  const year = Number(raw)
  if (!Number.isInteger(year) || year < 1900 || year > 9999) {
    return 'invalid'
  }
  return year
}

function notModified(etag: string): Response {
  return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'no-store' } })
}

export const GET: APIRoute = async ({ request, locals }) =>
  withApiErrorHandling('/api/bootstrap', async () => {
    const principal = requirePrincipal(locals)
    const url = new URL(request.url)
    const year = parseYear(url.searchParams.get('year'))
    if (year === 'invalid') {
      return jsonResponse({ error: "Parámetro 'year' inválido." }, 400)
    }

    const db = getDb()
    const known = request.headers.get('If-None-Match')?.replace(/^W\//, '')
    const scope = `${principal.userId}:${year ?? 'all'}`
    const current = await currentBootstrapEtag(db, scope)
    if (known && known === current) return notModified(known)

    const { body, etag } = await serializeBootstrap(db, scope, () =>
      runServer(db, buildBootstrapPayload(principal.userId, year)),
    )
    if (known === etag) return notModified(etag)
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ETag: etag,
      },
    })
  })

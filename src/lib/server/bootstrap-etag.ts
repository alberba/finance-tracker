/**
 * The `ETag` of a user's bootstrap: a hash of the very bytes it would send, so
 * it is right whatever wrote the change, also what leaves no trace in
 * `sync_changes`.
 *
 * Assembling the payload to hash it is the expensive part, so the last hash is
 * remembered next to the content token of the database it was read from
 * (`contentToken`): while nobody writes, knowing the ETag costs two pragmas.
 */

import { createHash } from 'node:crypto'
import { contentToken, type Db } from '../../db/sqlite'

const MAX_SCOPES = 200
const known = new WeakMap<Db, Map<string, { token: string; etag: string }>>()

/** The ETag the bootstrap of `scope` has right now, or `null` when it has to be assembled to know. */
export async function currentBootstrapEtag(db: Db, scope: string): Promise<string | null> {
  const entry = known.get(db)?.get(scope)
  return entry && entry.token === (await contentToken(db)) ? entry.etag : null
}

/** Assembles and serializes the bootstrap of `scope`, and remembers its ETag. */
export async function serializeBootstrap(
  db: Db,
  scope: string,
  build: () => Promise<unknown>,
): Promise<{ body: string; etag: string }> {
  const before = await contentToken(db)
  const body = JSON.stringify(await build())
  const etag = `"${createHash('sha256').update(body).digest('base64url')}"`
  // The reads are not one transaction: only an untouched database says which content they saw.
  if (before === (await contentToken(db))) {
    const scopes = known.get(db) ?? new Map<string, { token: string; etag: string }>()
    scopes.delete(scope)
    scopes.set(scope, { token: before, etag })
    if (scopes.size > MAX_SCOPES) scopes.delete(scopes.keys().next().value!)
    known.set(db, scopes)
  }
  return { body, etag }
}

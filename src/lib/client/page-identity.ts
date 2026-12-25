/**
 * The user the server rendered this page for (`AppShell.astro`).
 *
 * The page only leaves the server with a valid session, so its identity needs no
 * second round trip. It is `null` in the demo and in a page rendered without a
 * session: the caller then looks the session up. Offline, the service worker
 * answers with the last page it kept, which it forgets on `/login` or when the session is over.
 */
export function readPageIdentity(): { id: string; email: string | null } | null {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="finance-user"]')
  return meta?.content ? { id: meta.content, email: meta.dataset.email ?? null } : null
}

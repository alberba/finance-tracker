/**
 * El modo demo usa el bootstrap de ejemplo versionado y su cola local de
 * IndexedDB (usuario `demo`), nunca enviada al servidor (#606).
 *
 * La activación ocurre antes de que cargue cualquier script de la app
 * (script inline en AppShell.astro): el menú de usuario o
 * `?demo=1` guardan la cookie y fijan `window.__FINANCE_NAMESPACE__ = 'demo'`;
 * `?demo=0`, el mismo menú o el botón del distintivo la borran, y el servidor
 * también al abrir una sesión (`src/lib/server/auth/better-auth.ts`).
 */
export const DEMO_NAMESPACE = 'demo'
export const DEMO_MODE_COOKIE = 'finance-demo-mode'
/** Marks what a demo tab asks; the cookie is shared with the tabs that show the account. */
export const DEMO_REQUEST_HEADER = 'X-Finance-Demo'

function setDemoCookie(enabled: boolean): void {
  const secure = window.location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = enabled
    ? `${DEMO_MODE_COOKIE}=1; Path=/; Max-Age=2592000; SameSite=Lax${secure}`
    : `${DEMO_MODE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
}

export function resolveRuntimeNamespace(): string {
  if (typeof window === 'undefined') {
    return ''
  }

  const candidate = String(
    (window as Window & { __FINANCE_NAMESPACE__?: string }).__FINANCE_NAMESPACE__ || '',
  )
    .trim()
    .toLowerCase()
  if (!candidate) {
    return ''
  }

  return candidate.replace(/[^a-z0-9_-]/g, '').slice(0, 64)
}

export function isDemoMode(): boolean {
  return resolveRuntimeNamespace() === DEMO_NAMESPACE
}

export function setDemoModeEnabled(enabled: boolean): void {
  setDemoCookie(enabled)
  window.location.reload()
}

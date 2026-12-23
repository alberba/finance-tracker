import { reportsLoader, sectionLoaders } from '../app/section-loaders'

/**
 * Downloads the app while its owner signs in: a new device always comes through
 * here, and the page behind the form then opens from the browser's cache.
 * It starts with the form ready and an idle browser, the dashboard first (where
 * signing in leads), and one chunk at a time so that typing stays smooth.
 */
async function warmApp(): Promise<void> {
  const { dashboard, ...others } = sectionLoaders
  const loaders = [
    () => import('../app/AppWorkspace.vue'),
    dashboard,
    ...Object.values(others),
    reportsLoader,
  ]
  // Opportunistic: a chunk that fails is asked for again by the page that needs it.
  for (const load of loaders) {
    await load().catch(() => undefined)
    await idle()
  }
}

function idle(): Promise<void> {
  return new Promise((resolve) => {
    if ('requestIdleCallback' in window) window.requestIdleCallback(() => resolve())
    else setTimeout(resolve, 200)
  })
}

const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } }
if (!connection?.saveData) {
  window.addEventListener('load', () => void idle().then(warmApp), { once: true })
}

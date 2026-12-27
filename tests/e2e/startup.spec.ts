import { test as base, expect } from './fixtures'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'

const DATA_NOT_LOADED = 'No se han podido cargar tus datos. No se ha borrado nada.'

const APP_NOT_OPENED = 'No se ha podido abrir la aplicación.'
const APP_SCRIPT = /\/_astro\/AppShell\.astro_astro_type_script_index_1_/

const test = base.extend({
  page: async ({ page }, use) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error' && message.text().includes('Error hydrating')) {
        errors.push(message.text())
      }
    })
    await use(page)
    expect(errors, 'The workspace must hydrate without replacing its Vue runtime').toEqual([])
  },
})

test('opens without network after one visit, from the page the service worker stored', async ({
  page,
  tracker,
  context,
}) => {
  await tracker.expectStoredForOffline('/')
  await context.setOffline(true)

  await tracker.goto()
  await tracker.openTransactions()

  // A page that was never stored opens on the copy of `/`, with its own title.
  await page.goto('/reportes')
  await expect(page).toHaveTitle(/^Mis reportes/)
})

test('con el servidor caído, recargar una sección abierta desde el menú abre la app', async ({
  page,
  tracker,
  context,
}) => {
  await tracker.expectStoredForOffline('/')
  await tracker.openBudget()
  // Playwright cannot answer for a preloaded navigation, only for the service worker's own request.
  await page.evaluate(async () => (await navigator.serviceWorker.ready).navigationPreload.disable())
  await context.route('**/presupuesto', (route) =>
    route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>502 Bad Gateway</h1>' }),
  )

  await tracker.reload()
  await expect(tracker.budgetSection).toBeVisible()
})

test('sin copia local y con el servidor caído, no parece una cuenta vacía y se recupera sola', async ({
  page,
  tracker,
  browser,
  testUserEmail,
}) => {
  // Another device of the same person: the fixture's page already keeps a copy.
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    extraHTTPHeaders: { 'X-Test-User-Email': testUserEmail },
  })
  try {
    await expect(tracker.dashboardSection).toBeVisible()
    const other = await context.newPage()
    const device = new FinanceTrackerPage(other)
    await context.route('**/api/bootstrap', (route) => route.fulfill({ status: 502, body: '' }))
    await other.goto('/')

    await expect(device.loadError(DATA_NOT_LOADED)).toBeVisible()
    await expect(device.dashboardSection).toHaveCount(0)

    await context.unroute('**/api/bootstrap')
    await expect(device.dashboardSection).toBeVisible()
    await expect(device.loadError(DATA_NOT_LOADED)).toHaveCount(0)
  } finally {
    await context.close()
  }
})

test.describe('sin service worker ni secciones precargadas', () => {
  test.use({ serviceWorkers: 'block' })

  test('una sección que no se pudo descargar lo dice y «Reintentar» la abre', async ({
    page,
    tracker,
    context,
  }) => {
    // Data Saver: nothing is downloaded before it is opened.
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'connection', { value: { saveData: true } }),
    )
    await tracker.goto()
    await context.setOffline(true)
    await page.locator('#nav-tabs [data-section="budget"]:visible').click()
    const failure = tracker.loadError('No se ha podido abrir esta sección.')
    await expect(failure).toBeVisible()

    await context.setOffline(false)
    await failure.getByRole('button', { name: 'Reintentar' }).click()
    await expect(tracker.budgetSection).toBeVisible()
  })
})

test.describe('en la primera visita, cuando no se descarga el código de la app', () => {
  test.use({ serviceWorkers: 'block' })

  test('un corte del script principal se recupera solo', async ({ page, tracker }) => {
    let cut = 0
    await page.route(
      APP_SCRIPT,
      (route) => {
        cut += 1
        return route.abort('connectionreset')
      },
      { times: 1 },
    )

    await tracker.goto()
    await expect(tracker.dashboardSection).toBeVisible()
    expect(cut).toBe(1)
  })

  test('si sigue sin llegar, recarga una sola vez y «Reintentar» la abre', async ({
    page,
    tracker,
  }) => {
    let loads = 0
    page.on('request', (request) => {
      if (request.isNavigationRequest()) loads += 1
    })
    await page.route(APP_SCRIPT, (route) => route.abort('connectionreset'))

    await page.goto('/')
    const failure = tracker.loadError(APP_NOT_OPENED)
    await expect(failure).toBeVisible()
    expect(loads).toBe(2)

    // Still down: it says so at once and leaves the next try to the person.
    const failedAgain = page.waitForEvent('requestfailed', (request) =>
      APP_SCRIPT.test(request.url()),
    )
    await failure.getByRole('button', { name: 'Reintentar' }).click()
    await failedAgain
    await expect(failure).toBeVisible()
    expect(loads).toBe(3)

    await page.unroute(APP_SCRIPT)
    await failure.getByRole('button', { name: 'Reintentar' }).click()
    await expect(tracker.dashboardSection).toBeVisible()
    expect(loads).toBe(4)
  })

  test('si el servidor deja de responder, lo dice y se abre sola cuando vuelve', async ({
    page,
    tracker,
  }) => {
    // The page itself, and what the app asks to know whether the server is back.
    const server = /\/(?:favicon\.svg)?$/
    await page.route(
      APP_SCRIPT,
      async (route) => {
        await page.route(server, (request) => request.abort('connectionrefused'))
        await route.abort('connectionreset')
      },
      { times: 1 },
    )

    await page.goto('/')
    await expect(tracker.loadError(APP_NOT_OPENED)).toBeVisible()

    await page.unroute(server)
    await expect(tracker.dashboardSection).toBeVisible()
  })
})

// `base`: here the form fails to hydrate on purpose.
base.describe('en el acceso', () => {
  base.use({ serviceWorkers: 'block' })

  base('un formulario que no se descarga lo dice en su lugar', async ({ page, tracker }) => {
    await page.route(/\/_astro\/NeonAccessForm\./, (route) => route.abort('connectionreset'))

    await page.goto('/login')
    await expect(tracker.loadError(APP_NOT_OPENED)).toBeVisible()
    // Without its code, sending the form would put the password in the address.
    await expect(page.getByLabel('Contraseña', { exact: true })).toHaveCount(0)
  })
})

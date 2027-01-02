import { test, expect } from './fixtures'
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { readScenarioState } from './seed-sync'

test.describe('Modo demo', () => {
  // Los movimientos que se apuntan son de 2026, y Movimientos abre en el año en curso.
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-10T12:00:00'))
  })

  test('entra por la ruta pública y mantiene los cambios fuera de las APIs persistentes', async ({
    page,
  }) => {
    const remoteRequests: string[] = []
    page.on('request', (request) => {
      const pathname = new URL(request.url()).pathname
      if (
        pathname === '/api/state' ||
        pathname === '/api/session' ||
        pathname === '/api/sync' ||
        pathname === '/api/state/initialize' ||
        pathname === '/api/data/import' ||
        pathname === '/api/market/quotes' ||
        pathname === '/api/issues/report'
      ) {
        remoteRequests.push(`${request.method()} ${pathname}`)
      }
    })

    await page.goto('/demo')

    await expect(page.locator('html')).toHaveAttribute('data-demo', '1')
    await expect(page.getByText('Modo demo · datos ficticios')).toBeVisible()
    await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()
    await page.goto('/movimientos')
    await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()

    const tracker = new FinanceTrackerPage(page)
    await tracker.addCustomTransaction({
      date: '2026-08-12',
      monthLabel: 'AGOSTO',
      type: 'expense',
      categoryLabel: 'Comida',
      amount: 7.5,
      description: 'Cambio local de demo',
    })

    await tracker.expectTransactionDescriptionVisible('Cambio local de demo')

    // La persistencia se prueba por la interfaz pública (#606): el cambio
    // sobrevive a la recarga sin petición remota alguna (abajo), sin leer
    // ninguna clave interna de almacenamiento.
    await tracker.reload()
    await tracker.expectTransactionDescriptionVisible('Cambio local de demo')

    await tracker.submitIssueReport({
      type: 'bug',
      text: 'Este reporte debe permanecer únicamente en el navegador.',
    })
    await expect(tracker.issueReportStatus()).toContainText(
      'Los reportes no se envían desde el modo demo.',
    )

    expect(remoteRequests).toEqual([])
  })

  test('un reporte de la demo enseña la captura que se envió', async ({ page }) => {
    await page.goto('/reportes?demo=1')
    await page.getByRole('link', { name: /El total no cuadra/ }).click()

    const picture = page.locator('[data-report-pictures] img')
    await expect(picture).toBeVisible()
    await expect
      .poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0)
  })

  test('la copia JSON lleva la fecha del día', async ({ page }) => {
    await page.goto('/demo')
    await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()
    const tracker = new FinanceTrackerPage(page)
    await tracker.openData()

    const download = page.waitForEvent('download')
    await tracker.section('data').getByRole('button', { name: 'Exportar copia completa' }).click()

    expect((await download).suggestedFilename()).toBe('finance-tracker-2026-12-10.json')
  })

  test('se activa y desactiva desde el menú de usuario sin mezclar la caché real', async ({
    page,
    tracker,
  }) => {
    const authenticatedState = await readScenarioState(page)

    const userMenuButton = page.getByRole('button', { name: 'Abrir menú de usuario' })
    await userMenuButton.click()

    const userMenu = page.getByRole('group', { name: 'Menú de usuario' })
    await expect(userMenu).toBeVisible()

    await userMenu.getByRole('button', { name: /Activar modo demo/ }).click()

    await expect(page.locator('html')).toHaveAttribute('data-demo', '1')
    await expect(page.getByText('Modo demo · datos ficticios')).toBeVisible()
    await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()
    await tracker.addCustomTransaction({
      date: '2026-08-12',
      monthLabel: 'AGOSTO',
      type: 'expense',
      categoryLabel: 'Comida',
      amount: 7.5,
      description: 'Edición aislada de demo',
    })

    await userMenuButton.click()
    await expect(userMenu.getByRole('button', { name: /Cerrar sesión/ })).toBeHidden()
    await userMenu.getByRole('button', { name: /Salir del modo demo/ }).click()

    await expect(page.locator('html')).not.toHaveAttribute('data-demo', '1')
    await expect(page.getByText('Modo demo · datos ficticios')).toBeHidden()
    await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()
    const currentState = await readScenarioState(page)
    expect(currentState).toEqual(authenticatedState)
  })
})

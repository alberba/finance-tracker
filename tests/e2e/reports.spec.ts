import { test, expect } from './fixtures'
import { mockReportsApi, reportEntry } from './pages/reports-api'

// PNG real de 1×1 píxel: pasa la comprobación de cabecera del servidor.

test.describe('Reports E2E', () => {
  test('no invita a reenviar un reporte si el proxy agota la espera', async ({ page, tracker }) => {
    await page.route('**/api/issues/report', (route) =>
      route.fulfill({ status: 504, contentType: 'text/html', body: '<h1>504</h1>' }),
    )
    await tracker.submitIssueReport({ type: 'bug', summary: 'El guardado no persiste' })
    await expect(tracker.issueReportStatus()).toHaveText(
      'El reporte pudo crearse: compruébalo en GitHub antes de reenviarlo.',
    )
  })
})

test.describe('Mis reportes E2E', () => {
  test('carga la página siguiente sin ocultar la lista', async ({ page, tracker }) => {
    await mockReportsApi(page, {
      list: () => [reportEntry()],
      loadMore: () => [reportEntry({ number: 902, title: 'Exportación a PDF' })],
    })
    await page.goto('/reportes')
    await expect(page.locator('[data-report-entry="901"]')).toBeVisible()

    await tracker.reportsPage.getByRole('button', { name: 'Cargar más reportes' }).click()

    await expect(page.locator('[data-report-entry="902"]')).toContainText('Exportación a PDF')
    await expect(page.locator('[data-report-entry="901"]')).toBeVisible()
    await expect(
      tracker.reportsPage.getByRole('button', { name: 'Cargar más reportes' }),
    ).toHaveCount(0)
  })
})

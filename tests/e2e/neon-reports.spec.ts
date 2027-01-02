import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import {
  ISSUE_URL,
  mockReportsApi,
  reportDetail,
  reportEntry,
  threadItem,
} from './pages/reports-api'

/**
 * «Tus reportes» (#448), desktop. GitHub is never called: `/api/reports` is faked.
 */
test.use({ viewport: { width: 1440, height: 900 } })

const section = (page: Page) => page.locator('#reports')

test.describe('Tus reportes', () => {
  test(
    'señala un bloque, lo reporta, abre su conversación y responde',
    { tag: '@smoke' },
    async ({ page, tracker }) => {
      let sent: Record<string, unknown> | null = null
      await mockReportsApi(page, {
        list: () => (sent ? [reportEntry()] : []),
        detail: () =>
          reportDetail({
            original: 'El gráfico se corta.',
            thread: [threadItem()],
            attachments: [{ name: 'captura.png', url: '/api/report-files/1' }],
            place: 'Dashboard › Patrimonio',
          }),
      })
      await page.route('**/api/report-files/*', (route) =>
        route.fulfill({ path: 'public/icons/pwa-192.png' }),
      )
      await page.route('**/api/issues/report', (route) => {
        sent = route.request().postDataJSON()
        return route.fulfill({
          status: 201,
          json: {
            ok: true,
            issueNumber: 901,
            issueUrl: `${ISSUE_URL}/901`,
            tracked: true,
          },
        })
      })

      await tracker.goto()
      await tracker.startReport()
      await page.getByRole('heading', { name: 'Patrimonio' }).hover()
      await expect(tracker.reportPicker.getByRole('status')).toHaveText('Patrimonio')
      await page.getByRole('heading', { name: 'Patrimonio' }).click()
      const form = tracker.issueReportDialog
      await expect(form).toContainText('En Dashboard › Patrimonio')
      await form.getByRole('textbox').fill('El gráfico se corta. Pasa al cambiar de año.')
      await expect(form.getByRole('button', { name: 'Marcar la captura' })).toBeVisible()
      await form.getByRole('button', { name: 'Enviar' }).click()
      await expect(tracker.issueReportStatus()).toContainText('Reporte enviado')
      expect(sent).toMatchObject({
        summary: 'El gráfico se corta',
        description: 'El gráfico se corta. Pasa al cambiar de año.',
        section: 'dashboard',
        block: 'dashboard-wealth',
        attachments: [{ name: 'captura-dashboard-wealth.png', contentType: 'image/png' }],
      })
      await form.getByRole('button', { name: 'Ver reporte' }).click()

      // Its row opens in place, and the conversation starts with what was sent.
      await expect(page).toHaveURL(/\/reportes\?reporte=901/)
      const entry = section(page).locator('[data-report-entry="901"]')
      await expect(entry).toBeFocused()
      await expect(entry).toHaveAttribute('aria-expanded', 'true')
      const detail = section(page).locator('[data-report-detail]')
      await expect(detail.getByRole('listitem').first()).toContainText('El gráfico se corta.')
      await expect(detail.locator('[data-thread-item="700"]')).toContainText('Lo reproducimos')
      const picture = detail.getByRole('figure')
      await expect(picture.getByRole('img', { name: 'captura.png' })).toBeVisible()
      await expect(picture).toContainText('Dashboard › Patrimonio')

      await detail.getByRole('textbox', { name: 'Respuesta' }).fill('Ocurre solo en móvil.')
      await detail.getByRole('button', { name: 'Enviar' }).click()
      const own = detail.locator('[data-thread-item="555"]')
      await expect(own).toContainText('Ocurre solo en móvil.')
      await expect(own).toContainText('Tú')
      await expect(detail.getByRole('textbox', { name: 'Respuesta' })).toHaveValue('')

      // Closed, its row says the last thing that was said.
      await entry.click()
      await expect(entry).toContainText('Tú: Ocurre solo en móvil.')
      await entry.click()

      // The URL keeps the open report: a reload lands on the same conversation.
      await tracker.reload()
      await expect(detail.locator('[data-thread-item="700"]')).toBeVisible()
      await entry.click()
      await expect(detail).toBeHidden()
      await expect(page).toHaveURL(/\/reportes$/)
    },
  )

  test('lo que se tapa en la captura no llega en el fichero', async ({ page, tracker }) => {
    let sent: { attachments?: { data: string }[] } = {}
    await mockReportsApi(page)
    await page.route('**/api/issues/report', (route) => {
      sent = route.request().postDataJSON()
      return route.fulfill({
        status: 201,
        json: { ok: true, issueNumber: 901, issueUrl: `${ISSUE_URL}/901`, tracked: true },
      })
    })
    await tracker.goto()
    await tracker.startReport()
    await page.getByRole('heading', { name: 'Patrimonio' }).click()
    const form = tracker.issueReportDialog
    await form.getByRole('textbox').fill('El gráfico se corta.')
    await form.getByRole('button', { name: 'Marcar la captura' }).click()
    await expect(form.getByRole('checkbox', { name: 'Tapar las cifras' })).toBeChecked()

    await form.getByRole('button', { name: 'Tapar', exact: true }).click()
    const picture = form.getByRole('img', { name: 'Captura de Dashboard › Patrimonio' })
    const box = (await picture.boundingBox())!
    await page.mouse.move(box.x + 1, box.y + 1)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.move(box.x + box.width + 20, box.y + box.height + 20)
    await page.mouse.up()
    // Escape leaves the marking, not the report.
    await page.keyboard.press('Escape')
    await expect(form.getByRole('textbox')).toHaveValue('El gráfico se corta.')

    await form.getByRole('button', { name: 'Enviar' }).click()
    await expect(tracker.issueReportStatus()).toContainText('Reporte enviado')
    const colors = await page.evaluate(async (data) => {
      const picture = new Image()
      picture.src = `data:image/png;base64,${data}`
      await picture.decode()
      const canvas = document.createElement('canvas')
      canvas.width = picture.width
      canvas.height = picture.height
      const context = canvas.getContext('2d')!
      context.drawImage(picture, 0, 0)
      const edge = Math.ceil(picture.width / 50)
      const { data: pixels } = context.getImageData(
        edge,
        edge,
        picture.width - 2 * edge,
        picture.height - 2 * edge,
      )
      return new Set(new Uint32Array(pixels.buffer)).size
    }, sent.attachments?.[0]?.data)
    expect(colors).toBe(1)
  })

  test('se señala solo con el teclado, y Escape lo deja sin reportar', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await tracker.startReport()
    await page.keyboard.press('Escape')
    await expect(tracker.reportPicker).toBeHidden()
    await expect(page.getByRole('button', { name: 'Reportar', exact: true })).toBeFocused()

    await page.keyboard.press('Enter')
    await expect(tracker.reportPicker).toBeVisible()
    const link = page.getByRole('link', { name: 'Ir a Movimientos' })
    await link.focus()
    await expect(tracker.reportPicker.getByRole('status')).toHaveText('Movimientos')
    await page.keyboard.press('Enter')
    await expect(tracker.issueReportDialog).toContainText('En Dashboard › Movimientos')
    await expect(page).toHaveURL(/\/$/)
  })

  test('avisa en el menú de usuario y la novedad se queda en su sitio al leerla', async ({
    page,
    tracker,
  }) => {
    const answered = reportEntry({
      number: 902,
      title: 'La hoja «Más» tapa el botón',
      hasUpdates: true,
      lastMessage: {
        author: 'ana',
        text: 'Ya está **arreglado**.',
        createdAt: '2026-10-25T09:00:00.000Z',
      },
    })
    await mockReportsApi(page, { list: () => [reportEntry(), answered] })
    await tracker.goto()
    const menu = page.getByRole('button', { name: 'Abrir menú de usuario' })
    await expect(menu).toHaveAccessibleDescription('1 reporte con novedades')
    await menu.click()
    await page.getByRole('button', { name: /Tus reportes/ }).click()

    const rows = section(page).locator('[data-report-entry]')
    await expect(rows.first()).toContainText('ana: Ya está arreglado.')
    await rows.first().click()
    await expect(section(page).locator('[data-report-new]')).toHaveCount(0)
    await expect(rows.first()).toContainText(answered.title)
  })

  test('un enlace a un reporte que no está en la lista lo abre aparte, con el foco en su título', async ({
    page,
    tracker,
  }) => {
    const { number, title, submittedAt, lastSeenAt, hasUpdates } = reportEntry()
    await mockReportsApi(page, {
      list: () => [reportEntry({ number: 950 })],
      detail: () =>
        reportDetail({
          report: { number, title, submittedAt, lastSeenAt, hasUpdates, unavailable: true },
          threadIssue: null,
          canComment: false,
        }),
    })
    await tracker.openReports(901)
    await expect(section(page).getByText('ya no está disponible en GitHub')).toBeVisible()
    await expect(
      section(page).locator('[data-report-detail]').getByRole('heading', { name: title }),
    ).toBeFocused()
  })

  test('conserva la aclaración a medias al cambiar de reporte y de sección y al retirar el diagnóstico', async ({
    page,
    tracker,
  }) => {
    const other = reportEntry({ number: 902, title: 'La hoja «Más» tapa el botón' })
    await mockReportsApi(page, {
      list: () => [reportEntry(), other],
      detail: (number) =>
        reportDetail({
          report: number === 902 ? other : reportEntry(),
          diagnosticExpiresAt: '2026-11-17T08:32:00.000Z',
        }),
    })
    await tracker.openReports(901)
    const detail = section(page).locator('[data-report-detail]')
    const draft = detail.getByRole('textbox', { name: 'Respuesta' })
    await draft.fill('Ocurre al filtrar por')

    await section(page).locator('[data-report-entry="902"]').click()
    await expect(section(page).locator('[data-report-entry="902"]')).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await expect(detail).toBeVisible()
    await expect(draft).toHaveValue('')
    await section(page).locator('[data-report-entry="901"]').click()
    await expect(draft).toHaveValue('Ocurre al filtrar por')

    await tracker.openBudget()
    await page.goBack()
    await expect(draft).toHaveValue('Ocurre al filtrar por')

    await detail.getByText('Detalles').click()
    await detail.getByRole('button', { name: 'Retirar diagnóstico' }).click()
    await expect(detail.getByText('Diagnóstico disponible')).toBeHidden()
    await expect(draft).toHaveValue('Ocurre al filtrar por')
  })
})

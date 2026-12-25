import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import type { Month } from '../../src/lib/month'
import { test, expect } from './fixtures'
import { editScenarioState, readScenarioState, resetUser, syncTestHeaders } from './seed-sync'

/**
 * Datos (#446), desktop. The seed has accounts and movements; each test adds one movement of
 * its own so the file it exports carries something recognizable.
 */
const section = (page: Page) => page.locator('#data')
const MOVEMENT = 'e2e-copia'

async function seedMovement(page: Page): Promise<void> {
  await page.goto('/datos')
  await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()
  await editScenarioState(page, (state) => {
    state.transactions.push({
      id: MOVEMENT,
      date: '2026-03-10',
      month: 3 as Month,
      type: 'expense',
      accountId: state.accounts[0].id,
      categoryId: state.categories.find((c) => c.kind === 'expense' && c.name === 'Comida')!.id,
      description: MOVEMENT,
      amount: 7.5,
    })
  })
}

test.describe('Datos', () => {
  test(
    'exporta la copia completa y los movimientos en CSV',
    { tag: '@smoke' },
    async ({ page, tracker }, testInfo) => {
      await seedMovement(page)
      await tracker.openData()
      await expect(section(page).getByRole('heading', { name: 'Datos', level: 1 })).toBeVisible()

      const jsonDownload = page.waitForEvent('download')
      await section(page).getByRole('button', { name: 'Exportar copia completa' }).click()
      const json = await jsonDownload
      expect(json.suggestedFilename()).toMatch(/^finance-tracker-.*\.json$/)
      const jsonPath = testInfo.outputPath('copia.json')
      await json.saveAs(jsonPath)
      expect(await readFile(jsonPath, 'utf8')).toContain(MOVEMENT)
      await expect(section(page).locator('[data-last-export]')).toHaveText(
        'Último: JSON exportado.',
      )
      await expect(page.getByText('JSON exportado.', { exact: true })).toBeVisible()

      const csvDownload = page.waitForEvent('download')
      await section(page).getByRole('button', { name: 'Exportar movimientos' }).click()
      const csv = await csvDownload
      expect(csv.suggestedFilename()).toMatch(/^movimientos-\d{4}-\d{2}-\d{2}\.csv$/)
      const csvPath = testInfo.outputPath('movimientos.csv')
      await csv.saveAs(csvPath)
      expect(await readFile(csvPath, 'utf8')).toContain(`"${MOVEMENT}";"7,5"`)
      await expect(section(page).locator('[data-last-export]')).toHaveText('Último: CSV exportado.')
    },
  )

  test('importa una copia JSON y ve sus movimientos', async ({
    page,
    tracker,
    testUserEmail,
  }, testInfo) => {
    await seedMovement(page)
    await tracker.openData()

    const download = page.waitForEvent('download')
    await section(page).getByRole('button', { name: 'Exportar copia completa' }).click()
    const backup = testInfo.outputPath('copia.json')
    await (await download).saveAs(backup)

    // Wipe the space, so what comes back can only come from the file.
    await resetUser(page.request, testUserEmail)
    await tracker.reload()
    expect((await readScenarioState(page)).transactions).toHaveLength(0)

    await tracker.openData()
    await section(page)
      .getByRole('button', { name: /Importar/ })
      .click()
    await expect(section(page).locator('[data-import-step]')).toHaveText(
      'Paso 1 de 2 · Elige de dónde viene',
    )
    // The file picker opens from «Archivo JSON»; the test hands the file to its input.
    await section(page).locator('#import-json').setInputFiles(backup)

    await expect(section(page).locator('[data-import-step]')).toHaveText(
      'Paso 2 de 2 · Revisa antes de confirmar',
    )
    await expect(section(page).locator('[data-import-flow]')).toContainText('copia.json')
    const imported = page.waitForResponse((response) =>
      response.url().includes('/api/data/import?mode=replace'),
    )
    const reloaded = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
    await section(page).getByRole('button', { name: 'Sustituir mis datos' }).click()
    expect((await imported).ok()).toBe(true)
    await reloaded
    await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()

    await tracker.openTransactions()
    await expect(tracker.transactionsSection.getByText(MOVEMENT).first()).toBeVisible()

    const query = 'consulta privada sin coincidencias'
    await tracker.transactionSearch.fill(query)
    await expect(tracker.transactionsSection.getByText(MOVEMENT)).toHaveCount(0)
    await tracker.openGlobalReportDialog()
    const diagnostic = await tracker.reviewDiagnostic()
    await expect(diagnostic).toContainText('Los filtros ocultan movimientos')
    await expect(diagnostic).toContainText('Importación completada → Datos → Movimientos')
    await expect(diagnostic).not.toContainText(query)
  })

  test('empezar de cero descarga una copia, lo borra todo también en otra pestaña y la copia lo devuelve', async ({
    page,
    context,
    tracker,
    testUserEmail,
  }, testInfo) => {
    await seedMovement(page)
    const otherTab = await context.newPage()
    await otherTab.goto('/movimientos')
    await expect(otherTab.locator('#transactions').getByText(MOVEMENT).first()).toBeVisible()

    await tracker.openData()
    await section(page).getByRole('button', { name: 'Empezar de cero' }).click()
    const confirmation = section(page).getByRole('alertdialog')
    await expect(confirmation).toContainText('Se borran tus datos y tus conexiones.')
    const download = page.waitForEvent('download')
    await confirmation.getByRole('button', { name: 'Descargar copia' }).click()
    const backup = testInfo.outputPath('copia.json')
    await (await download).saveAs(backup)

    await expect(confirmation).toContainText('Compruébala antes de borrar')

    // Letting go early deletes nothing.
    const erase = confirmation.getByRole('button', { name: 'Mantén pulsado para borrar' })
    await erase.click()
    await expect(erase).toBeEnabled()

    // Another device adds something: that copy is no longer good enough to delete.
    const added = await page.request.post('/api/sync', {
      headers: await syncTestHeaders(page.request, testUserEmail),
      data: {
        commands: [
          {
            commandId: randomUUID(),
            action: 'create',
            entityType: 'account',
            data: { name: 'De última hora', kind: 'cash', currency: 'EUR', openingBalance: 0 },
          },
        ],
      },
    })
    expect(added.ok(), await added.text()).toBe(true)
    await erase.click({ delay: 2_000 })
    await expect(confirmation).toContainText('Algo ha cambiado desde la copia')

    const secondDownload = page.waitForEvent('download')
    await confirmation.getByRole('button', { name: 'Descargar copia' }).click()
    await (await secondDownload).saveAs(backup)
    const reloaded = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
    await erase.click({ delay: 2_000 })
    await reloaded
    await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()

    // As for a new user, the setup opens, and it says what happened.
    await expect(
      page
        .getByRole('dialog', { name: 'Te damos la bienvenida' })
        .getByText('Tus datos se han borrado.'),
    ).toBeVisible()
    await tracker.dismissIntroIfNeeded()
    const emptied = await readScenarioState(page)
    expect(emptied.accounts).toHaveLength(0)
    expect(emptied.transactions).toHaveLength(0)

    await otherTab.bringToFront()
    await expect(otherTab.locator('#transactions').getByText(MOVEMENT)).toHaveCount(0)
    await page.bringToFront()

    await tracker.openData()
    await section(page)
      .getByRole('button', { name: /Importar/ })
      .click()
    await section(page).locator('#import-json').setInputFiles(backup)
    const restored = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
    await section(page).getByRole('button', { name: 'Sustituir mis datos' }).click()
    await restored
    await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()
    await tracker.openTransactions()
    await expect(tracker.transactionsSection.getByText(MOVEMENT).first()).toBeVisible()
  })

  test('una copia con una fila no válida dice cuál es y no cambia los datos', async ({
    page,
    tracker,
  }) => {
    await seedMovement(page)
    await tracker.openData()
    await section(page)
      .getByRole('button', { name: /Importar/ })
      .click()
    const account = { currency: 'EUR', openingBalance: 0 }
    await section(page)
      .locator('#import-json')
      .setInputFiles({
        name: 'copia.json',
        mimeType: 'application/json',
        buffer: Buffer.from(
          JSON.stringify({
            format: 'finance-tracker/export',
            accounts: [
              { ...account, id: 'cash', name: 'Efectivo', kind: 'cash' },
              { ...account, id: 'broker', name: 'Hucha', kind: 'investment' },
            ],
            transactions: [
              {
                id: 'saving',
                type: 'saving',
                accountId: 'cash',
                destinationAccountId: 'broker',
                date: '2026-03-02',
                description: 'Traspaso',
                amount: -10,
                currency: 'EUR',
              },
            ],
          }),
        ),
      })
    await section(page).getByRole('button', { name: 'Sustituir mis datos' }).click()

    await expect(
      page.getByText('La copia tiene una fila no válida en movimientos (Traspaso, 2026-03-02)'),
    ).toBeVisible()
    await tracker.reload()
    await tracker.openTransactions()
    await expect(tracker.transactionsSection.getByText(MOVEMENT).first()).toBeVisible()
  })

  test('una copia guardada con otra codificación se rechaza y no cambia los datos', async ({
    page,
    tracker,
  }) => {
    await seedMovement(page)
    const backup = await (await page.request.get('/api/data/export')).json()
    backup.accounts[0].name = 'Cuenta nómina'
    await tracker.openData()
    await section(page)
      .getByRole('button', { name: /Importar/ })
      .click()
    await section(page)
      .locator('#import-json')
      .setInputFiles({
        name: 'copia.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(backup), 'latin1'),
      })
    await section(page).getByRole('button', { name: 'Sustituir mis datos' }).click()

    await expect(tracker.toast).toContainText('guardado con otra codificación')
    const { accounts, transactions } = await readScenarioState(page)
    expect(accounts.map(({ name }) => name).join()).not.toMatch(/\ufffd|nómina/)
    expect(transactions.map(({ description }) => description)).toContain(MOVEMENT)
  })

  test('muestra lo que espera en la cola sin conexión y lo envía al sincronizar', async ({
    page,
    context,
    tracker,
  }) => {
    await tracker.goto()
    await tracker.openData()
    await expect(section(page).locator('[data-sync-label]')).toHaveText('Sincronizado')
    await expect(section(page).locator('[data-sync-queue]')).toHaveCount(0)

    await context.setOffline(true)
    await expect(section(page).locator('[data-sync-label]')).toHaveText('Sin conexión')

    await tracker.openEntrySheet()
    const sheet = tracker.entrySheet
    await sheet.getByRole('textbox', { name: 'Importe' }).fill('12,5')
    await sheet.getByLabel('Nota').fill('e2e-cola')
    await tracker.entrySaveButton.click()
    await expect(sheet).toBeHidden()

    // The sheet opens from Movimientos; the queue is back in Datos.
    await tracker.openData()
    await expect(section(page).locator('[data-sync-state]')).toContainText('1 pendiente')
    await expect(section(page).locator('[data-sync-queue]')).toBeVisible()
    await expect(section(page).locator('[data-sync-queue]')).toContainText('e2e-cola')
    await expect(section(page).locator('[data-sync-queue]')).toContainText('Crear')

    // A restore would drop the waiting change, so the import asks to send it first.
    await section(page)
      .getByRole('button', { name: /Importar/ })
      .click()
    await section(page).locator('[data-origin="json"]').click()
    await section(page)
      .locator('#import-json')
      .setInputFiles({
        name: 'copia.json',
        mimeType: 'application/json',
        buffer: Buffer.from('{}'),
      })
    await expect(section(page).locator('[data-import-blocked]')).toContainText('antes de importar')
    await expect(section(page).getByRole('button', { name: 'Sustituir mis datos' })).toBeDisabled()

    await context.setOffline(false)
    await section(page).getByRole('button', { name: 'Sincronizar ahora' }).first().click()
    await expect(section(page).locator('[data-sync-queue]')).toHaveCount(0)
    await expect(section(page).locator('[data-import-blocked]')).toBeHidden()
    await expect(section(page).getByRole('button', { name: 'Sustituir mis datos' })).toBeEnabled()
  })
})

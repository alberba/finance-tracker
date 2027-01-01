import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import type { Month } from '../../src/lib/month'
import { test, expect } from './fixtures'
import { editScenarioState, readScenarioState, syncTestHeaders } from './seed-sync'

/**
 * Datos (#446), desktop. The seed has accounts and movements; each test adds one movement of
 * its own so the file it exports carries something recognizable. The clock sits in March 2026, the
 * newest month of the seed: Movimientos opens on the current year.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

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

  test('un extracto del banco se rechaza al elegirlo, sin avisar de que sustituirá los datos', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await tracker.openData()
    await section(page)
      .getByRole('button', { name: /Importar/ })
      .click()
    const file = section(page).locator('#import-json')
    await file.setInputFiles({
      name: 'extracto.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Fecha;Concepto;Importe\n01/12/2026;Nómina;2.000,00\n', 'latin1'),
    })
    await expect(section(page).getByRole('alert')).toHaveText(
      'El archivo no es una copia de esta app; los extractos del banco no se pueden importar.',
    )
    await expect(section(page).getByText('sustituirá todos tus datos')).toHaveCount(0)

    await file.setInputFiles({
      name: 'copia.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{"format":"finance-tracker/export"}'),
    })
    await expect(section(page).getByRole('button', { name: 'Sustituir mis datos' })).toBeVisible()
    await expect(section(page).getByRole('alert')).toHaveCount(0)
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

    await expect(section(page).getByRole('alert')).toContainText('guardado con otra codificación')
    await expect(section(page).getByRole('button', { name: 'Sustituir mis datos' })).toHaveCount(0)
    const { accounts, transactions } = await readScenarioState(page)
    expect(accounts.map(({ name }) => name).join()).not.toMatch(/\ufffd|nómina/)
    expect(transactions.map(({ description }) => description)).toContain(MOVEMENT)
  })

  test('si se pierde la respuesta al empezar de cero, dice que no lo sabe y se puede repetir', async ({
    page,
    tracker,
  }) => {
    await seedMovement(page)
    await tracker.openData()
    await section(page).getByRole('button', { name: 'Empezar de cero' }).click()
    const confirmation = section(page).getByRole('alertdialog')
    const download = page.waitForEvent('download')
    await confirmation.getByRole('button', { name: 'Descargar copia' }).click()
    await download

    let sent = 0
    await page.route('**/api/state/reset', async (route) => {
      sent += 1
      await (sent === 1 ? route.abort('connectionreset') : route.continue())
    })
    const erase = confirmation.getByRole('button', { name: 'Mantén pulsado para borrar' })
    await erase.click({ delay: 2_000 })
    await expect(confirmation).toContainText('No sabemos si tus datos se borraron.')
    await expect(erase).toBeEnabled()
    expect(sent).toBe(1)

    const reloaded = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
    await erase.click({ delay: 2_000 })
    await reloaded
    await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()
    expect((await readScenarioState(page)).transactions).toHaveLength(0)
  })

  test('la copia se pide una sola vez mientras llega, y si se pierde la red lo dice', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await tracker.openData()
    let sent = 0
    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    await page.route('**/api/data/export', async (route) => {
      sent += 1
      await held
      await route.abort()
    })
    const exportCopy = section(page).getByRole('button', { name: 'Exportar copia completa' })
    await exportCopy.click()
    const exporting = section(page).getByRole('button', { name: 'Exportando…' })
    await expect(exporting).toBeDisabled()
    await exporting.press('Enter')
    answer()
    await expect(exportCopy).toBeEnabled()
    expect(sent).toBe(1)
    await expect(tracker.toast).toHaveText('No se pudo exportar: El servidor no responde.')
  })

  for (const { name, applied } of [
    { name: 'si la copia se restauró pero se perdió la respuesta, enseña la copia', applied: true },
    { name: 'si no se sabe si la copia se restauró, lo dice y no la repite', applied: false },
  ]) {
    test(name, async ({ page, tracker }) => {
      await seedMovement(page)
      const backup = await (await page.request.get('/api/data/export')).json()
      backup.transactions = backup.transactions.filter(
        (row: { description: string }) => row.description === MOVEMENT,
      )
      backup.transactions[0].description = 'e2e-restaurado'
      await tracker.openData()
      await section(page)
        .getByRole('button', { name: /Importar/ })
        .click()
      await section(page)
        .locator('#import-json')
        .setInputFiles({
          name: 'copia.json',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(backup)),
        })

      let sent = 0
      let answer = () => {}
      const held = new Promise<void>((resolve) => (answer = resolve))
      await page.route('**/api/data/import?mode=replace', async (route) => {
        sent += 1
        if (applied) await route.fetch()
        await held
        await (applied
          ? route.abort('connectionreset')
          : route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>502</h1>' }))
      })
      await section(page).getByRole('button', { name: 'Sustituir mis datos' }).press('Enter')
      await expect(section(page).getByRole('button', { name: 'Restaurando…' })).toBeDisabled()

      if (applied) {
        const restored = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
        answer()
        await restored
        await expect(page.locator('html[data-finance-ready="true"]')).toBeVisible()
      } else {
        answer()
        await expect(tracker.toast).toHaveText(
          'No sabemos si la copia se restauró. Mira tus datos antes de repetirlo.',
        )
        await expect(
          section(page).getByRole('button', { name: 'Sustituir mis datos' }),
        ).toBeFocused()
        await tracker.openTransactions()
        await tracker.openData()
        await expect(section(page).locator('[data-restore-unknown]')).toBeVisible()
      }
      await tracker.openTransactions()
      await expect(
        tracker.transactionsSection.getByText(applied ? 'e2e-restaurado' : MOVEMENT).first(),
      ).toBeVisible()
      expect(sent).toBe(1)
    })
  }

  test('con teclado, sincronizar y salir del flujo de importar no pierden el foco', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await tracker.openData()
    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    await page.route('**/api/changes?*', async (route) => {
      await held
      await route.continue()
    })
    const sync = section(page).locator('[data-data-sync]').getByRole('button')
    await sync.press('Enter')
    await expect(sync).toHaveAccessibleName('Sincronizando…')
    await expect(sync).toBeFocused()
    answer()
    await expect(sync).toHaveAccessibleName('Sincronizar ahora')

    const toggle = section(page).locator('[data-import-toggle]')
    await toggle.press('Enter')
    const chooser = page.waitForEvent('filechooser')
    await section(page).locator('[data-origin="json"]').press('Enter')
    await chooser
    await expect(section(page).getByRole('heading', { name: 'Importar' })).toBeFocused()
    await section(page)
      .locator('#import-json')
      .setInputFiles({
        name: 'copia.json',
        mimeType: 'application/json',
        buffer: Buffer.from('{"format":"finance-tracker/export"}'),
      })
    await section(page).getByRole('button', { name: 'Cambiar origen' }).press('Enter')
    await expect(section(page).locator('[data-origin]').first()).toBeFocused()
    await section(page).getByRole('button', { name: 'Cerrar' }).press('Enter')
    await expect(toggle).toBeFocused()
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
    await expect(tracker.menuSyncLine).toHaveText('Sin conexión (1 pendiente)')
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
        buffer: Buffer.from('{"format":"finance-tracker/export"}'),
      })
    await expect(section(page).locator('[data-import-blocked]')).toContainText('antes de importar')
    await expect(section(page).getByRole('button', { name: 'Sustituir mis datos' })).toBeDisabled()

    await context.setOffline(false)
    await section(page).getByRole('button', { name: 'Sincronizar ahora' }).first().click()
    await expect(section(page).locator('[data-sync-queue]')).toHaveCount(0)
    await expect(tracker.menuSyncLine).toHaveText('Sincronizado')
    await expect(section(page).locator('[data-import-blocked]')).toBeHidden()
    await expect(section(page).getByRole('button', { name: 'Sustituir mis datos' })).toBeEnabled()
  })
})

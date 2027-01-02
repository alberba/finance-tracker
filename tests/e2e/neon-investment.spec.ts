import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import type { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { blockSyncApi, expectQueued, expectSyncCommand } from './pages/sync'
import { editScenarioState, holdQuotedAndUnquoted, holdVwceInFondos } from './seed-sync'

/**
 * The cover of Inversión (#437), desktop. The clock sits on 20 March 2026, the newest month of
 * the seed.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const figure = (tracker: FinanceTrackerPage, key: string) =>
  tracker.investmentSection.locator(`[data-investment-figure="${key}"]`)

/** Answers every quote request with a price taken two days ago, flagged as late. */
async function serveLateQuotes(
  page: Page,
  {
    price = 130,
    currency,
    marketClosed,
  }: { price?: number; currency?: string; marketClosed?: true } = {},
): Promise<void> {
  await page.route('**/api/market/quotes', async (route) => {
    const body = route.request().postDataJSON() as {
      instruments?: Array<{ id: string; currency: string }>
    }
    const quotes = Object.fromEntries(
      (body.instruments ?? []).map((instrument) => [
        instrument.id,
        {
          instrumentId: instrument.id,
          price,
          currency: currency ?? instrument.currency,
          timestamp: '2026-03-18T16:30:00Z',
          fetchedAt: '2026-03-20T12:00:00Z',
          dataType: 'market',
          source: 'mock-provider',
          status: 'stale',
          isStale: true,
          previousClose: 128,
          changePercent: 1.56,
          ...(marketClosed ? { marketClosed } : {}),
        },
      ]),
    )
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ quotes }),
    })
  })
}

test.describe('Inversión', () => {
  test('crea una compra recurrente desde su botón y la edita', async ({ page, tracker }) => {
    await tracker.openInvestment()
    await tracker.investmentSection.getByRole('button', { name: 'Recurrentes' }).click()
    const list = page.getByRole('dialog', { name: 'Compras recurrentes', exact: true })
    await list.getByRole('button', { name: 'Nueva compra recurrente' }).click()
    const form = page.getByRole('dialog', { name: 'Nueva compra recurrente' })
    await form.getByLabel('Descripción').fill('Plan mensual')
    await form.getByLabel('Importe').fill('55')
    await form.getByRole('button', { name: 'Crear regla' }).click()
    await expect(form).toBeHidden()

    await list.getByRole('button', { name: 'Editar Plan mensual' }).click()
    const panel = page.getByRole('dialog', { name: 'Plan mensual' })
    await panel.getByLabel('Importe').fill('75')
    await panel.getByRole('button', { name: 'Guardar' }).click()
    await expect(panel).toBeHidden()
    await expect(list.getByRole('listitem').filter({ hasText: 'Plan mensual' })).toContainText(
      '75,00',
    )
  })

  test(
    'cambia la rentabilidad de importe a porcentaje y vuelve',
    { tag: '@smoke' },
    async ({ tracker }) => {
      await tracker.openInvestment()
      await expect(figure(tracker, 'return')).toContainText(/Ganancia.*€.*%/)
      const chart = tracker.investmentSection.locator('[data-investment-chart]').getByRole('img')
      await expect(chart).toHaveAccessibleName(/^Lo que vale tu cartera frente a lo que has puesto/)
      const worth = await figure(tracker, 'value').getByRole('definition').textContent()

      const methods = tracker.investmentSection.getByRole('group', {
        name: 'Cómo medir la rentabilidad',
      })
      await methods.getByRole('button', { name: 'TWR', exact: true }).click()
      await expect(methods.getByRole('button', { name: 'TWR', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(figure(tracker, 'return')).toContainText(/Rentabilidad TWR.*%/)
      // The seed's «Trade Republic» and «MyInvestor» are cash nobody marked as liquidity.
      await expect(figure(tracker, 'value')).toContainText(`Vale hoy${worth}`)
      await expect(chart).toHaveAccessibleName(/^Rentabilidad TWR acumulada/)

      await methods.getByRole('button', { name: 'Simple', exact: true }).click()
      await expect(figure(tracker, 'return')).not.toContainText('TWR')
      await expect(figure(tracker, 'return')).toContainText(/Ganancia.*€.*%/)
    },
  )

  test('una cartera igual al índice, comprada a mitad de mes, no le gana ni pierde', async ({
    page,
    tracker,
  }) => {
    await serveLateQuotes(page)
    // The index at 100 until 11 March, 130 since: what the fund cost and what it is worth.
    await page.route('**/api/market/benchmark?**', (route) =>
      route.fulfill({
        json:
          new URL(route.request().url()).searchParams.get('year') === '2026'
            ? {
                closes: [100, 100, 100, 130],
                daily: Array.from({ length: 80 }, (_, day) => (day <= 70 ? 100 : 130)),
              }
            : { closes: Array(13).fill(100), daily: Array(366).fill(100) },
      }),
    )
    await tracker.goto()
    await holdVwceInFondos(page)
    await editScenarioState(page, (state) => {
      for (const account of state.accounts)
        if (account.kind === 'investment') account.openingBalance = 0
      state.wealthSnapshots = []
      const bought = state.transactions.find((tx) => tx.description === 'Compra 10 VWCE')!
      state.transactions = [{ ...bought, date: '2026-03-10', month: 3 }]
    })
    await tracker.openInvestment()

    await expect(figure(tracker, 'return')).toContainText(/Ganancia.*\+300\s€/)
    await expect(tracker.investmentSection.locator('[data-investment-benchmark]')).toContainText(
      /MSCI World\s*0\s€/,
    )
  })

  test('el periodo cruza enero y las cifras siguen al mes que se recorre, también frente al índice', async ({
    page,
    tracker,
  }) => {
    await page.route('**/api/market/benchmark?*', (route) => {
      const year = new URL(route.request().url()).searchParams.get('year')
      // 2026 has closes up to March.
      const closes = Array.from({ length: year === '2026' ? 4 : 13 }, (_, month) => 100 + month)
      const daily = closes.flatMap((close) => Array(28).fill(close))
      return route.fulfill({ json: { closes, daily } })
    })
    await editScenarioState(page, (state) => {
      const balances = Object.fromEntries(
        state.accounts
          .filter(({ kind }) => kind === 'investment')
          .map(({ id, openingBalance }) => [id, openingBalance]),
      )
      state.wealthSnapshots.push({ id: 'cierre-septiembre', year: 2025, month: 9, balances })
    })
    await tracker.openInvestment()
    await tracker.investmentSection
      .getByRole('button', { name: 'Periodo de los gráficos: último año' })
      .click()
    const picker = page.getByRole('dialog', { name: 'Periodo de los gráficos' })
    await picker.getByRole('button', { name: /^Últimos 6 meses/ }).click()

    const benchmark = tracker.investmentSection.locator('[data-investment-benchmark]')
    await expect(benchmark).toContainText(/Frente al.*€/)
    const today = await figure(tracker, 'value').textContent()
    const walk = tracker.investmentSection.getByRole('slider', { name: 'Recorrer la evolución' })
    await walk.press('Home')
    await expect(figure(tracker, 'value')).toContainText('sep 2025')
    // Both start the period worth the same.
    await expect(benchmark.getByRole('definition')).toHaveText(/^0\s€$/)
    await walk.press('Escape')
    await expect(figure(tracker, 'value')).toHaveText(today!)
  })

  test('apunta una nueva operación sin elegir tipo: es una inversión', async ({
    page,
    tracker,
  }) => {
    await tracker.openInvestment()
    await tracker.investmentSection.getByRole('button', { name: 'Nueva operación' }).click()
    const sheet = page.getByRole('dialog', { name: 'Nueva inversión' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('radiogroup', { name: 'Tipo de movimiento' })).toHaveCount(0)
    // The same fields as a purchase in Inversión › Movimientos.
    await sheet.getByLabel('Símbolo').fill('vwce')
    await sheet.getByLabel('Títulos').fill('3')
    await sheet.getByLabel('Precio').fill('100')
    await sheet.getByLabel('Comisión').fill('1')
    await sheet.getByRole('radio', { name: 'Venta' }).click()
    await sheet.getByRole('button', { name: 'Guardar venta' }).click()
    // The account holds none: it asks first, and it can be saved anyway.
    const question = page.getByRole('alertdialog', { name: '¿Guardar la venta?' })
    await question.getByRole('button', { name: 'Guardar igualmente' }).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByText('Movimiento de inversión guardado.')).toBeVisible()

    // Anywhere else, the sheet asks for the type again.
    await tracker.openDashboard()
    await page.locator('#dashboard').getByRole('button', { name: 'Apuntar', exact: true }).click()
    const other = page.getByRole('dialog', { name: 'Nuevo movimiento' })
    await expect(other.getByRole('radiogroup', { name: 'Tipo de movimiento' })).toBeVisible()
  })

  test('vender más títulos de los que había pregunta y ofrece la apertura que falta', async ({
    page,
    tracker,
  }) => {
    // Nothing before its records: only then an opening explains what a sale lacks.
    await editScenarioState(page, (state) => {
      for (const account of state.accounts)
        if (account.kind === 'investment') account.openingBalance = 0
      state.wealthSnapshots = []
    })
    await tracker.fillInvestmentMovement({
      date: '2026-03-12',
      time: '10:00',
      side: 'sell',
      symbol: 'NUEVO',
      unitPrice: 200,
      units: 10,
      fee: 0,
    })
    const sheet = tracker.entrySheet
    await sheet.getByRole('button', { name: 'Guardar venta' }).click()
    const question = page.getByRole('alertdialog', { name: '¿Guardar la venta?' })
    await expect(question).toContainText('No tienes títulos de NUEVO el 12 de marzo.')

    await question.getByRole('button', { name: 'Registrar la apertura que falta' }).click()
    await expect(sheet.getByLabel('Títulos')).toHaveValue('10')
    await sheet.getByLabel('Precio', { exact: true }).fill('80')
    await sheet.getByRole('button', { name: 'Guardar apertura' }).click()
    await expect(sheet.getByLabel('Precio', { exact: true })).toHaveValue('200')
    await sheet.getByRole('button', { name: 'Guardar venta' }).click()
    await expect(sheet).toBeHidden()

    await tracker.reload()
    await tracker.openTransactions()
    await expect(tracker.transactionRow('Venta 10 NUEVO')).toBeVisible()
  })

  test('con saldo inicial 0, una apertura sin precio se ve y vale lo que costó', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await holdVwceInFondos(page)
    await editScenarioState(page, (state) => {
      for (const account of state.accounts)
        if (account.kind === 'investment') account.openingBalance = 0
      state.wealthSnapshots = []
      // The catalogue is shared: the instrument with a price is another one.
      const id = 'e2e-unpriced-opening'
      Object.assign(state.instruments[0], { id, market: id, provider: null })
      const bought = state.transactions.find((tx) => tx.description === 'Compra 10 VWCE')!
      state.transactions = [
        {
          ...bought,
          description: 'Apertura 10 VWCE',
          instrumentId: id,
          amount: 0,
          side: 'opening',
        },
      ]
    })
    await tracker.openInvestment()

    await expect(
      tracker.investmentSection.locator('[data-investment-chart]').getByRole('img'),
    ).toHaveAccessibleName(/lo que has puesto, 1\.000,00\s€/)
    await expect(tracker.investmentAccounts).toContainText('1.000,00 €')
    await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()
    await expect(tracker.investmentSection).toContainText('VWCE')
  })
  test('una posición que cotiza en dólares vale sus euros al cambio de hoy y enseña el tipo', async ({
    page,
    tracker,
  }) => {
    await serveLateQuotes(page, { price: 200, currency: 'USD' })
    await page.route('**/api/market/exchange-rates?*', (route) =>
      route.fulfill({
        json: { rates: { 'USD/EUR': { rate: 0.9368, date: '2026-03-20', stale: false } } },
      }),
    )
    await tracker.goto()
    await holdVwceInFondos(page)
    await tracker.openInvestment()
    await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()

    // 15 títulos a 200 USD: 3.000 USD.
    const conversion = /3\.000,00\sUS\$ · cambio 0,9368 del 20 mar 2026/
    const position = tracker.investmentSection.locator('[data-asset-position-line="VWCE"]')
    await expect(position).toContainText('2.810,40')
    await expect(position).toContainText(conversion)

    await tracker.investmentSection.getByRole('link', { name: 'VWCE' }).click()
    await expect(tracker.instrumentPositions).toContainText('2.810,40')
    await expect(tracker.instrumentPositions).toContainText(conversion)
  })

  test('avisa de un split hasta que se marca revisado, también sin conexión, y el cierre ya no lo pide', async ({
    page,
    tracker,
  }) => {
    await page.route('**/api/market/closes?**', (route) =>
      route.fulfill({
        json: {
          closes: [100, 100, 100, 10],
          currency: 'EUR',
          splits: ['2026-03-16'],
          splitRatios: { '2026-03-16': '10:1' },
        },
      }),
    )
    await tracker.goto()
    await holdQuotedAndUnquoted(page)
    await tracker.openInvestment()
    await tracker.investmentSection.getByRole('button', { name: 'Ver Bróker' }).click()
    await expect(tracker.splitNotice).toContainText(
      'Tuvo un split 10:1 el 16 mar. Revisa tus títulos.',
    )

    const reconnect = await blockSyncApi(page)
    await tracker.splitNotice.getByRole('button', { name: 'Revisado' }).click()
    await expect(tracker.splitNotice).toHaveCount(0)
    await expectQueued(page, 'userInstrument')
    const saved = expectSyncCommand(
      page,
      (command) => 'entityType' in command && command.entityType === 'userInstrument',
    )
    await reconnect()
    await tracker.reload()
    await saved
    await expect(tracker.investmentSection.locator('[data-asset-figures]')).toBeVisible()
    await expect(tracker.splitNotice).toHaveCount(0)

    // «Dólares» was split too and nobody has reviewed it.
    await tracker.openWealth()
    await page.locator('#wealth').getByRole('button', { name: 'Cerrar marzo' }).click()
    const field = (name: string) =>
      page.locator('#wealth').getByRole('textbox', { name: `Saldo de ${name} en marzo` })
    await expect(field('Dólares')).toHaveAccessibleDescription(/BBB tuvo un split/)
    await expect(field('Bróker')).not.toHaveAccessibleDescription(/split/)

    // Its reason leads to where it is corrected and reviewed, and back.
    await page
      .locator('#wealth')
      .getByRole('button', { name: /BBB tuvo un split/ })
      .click()
    await expect(tracker.investmentSection.locator('[data-asset-movement]')).toHaveCount(1)
    await tracker.splitNotice.getByRole('button', { name: 'Revisado' }).click()
    await expect(tracker.splitNotice).toHaveCount(0)
    await page.goBack()
    await expect(field('Dólares')).toBeFocused()
    await expect(field('Dólares')).not.toHaveAccessibleDescription(/split/)
  })

  test('la cartera a mercado vale lo mismo en Inversión, Dashboard y Patrimonio, y el cierre de mes no la usa', async ({
    page,
    tracker,
  }) => {
    await serveLateQuotes(page)
    await tracker.goto()
    await holdVwceInFondos(page)

    // Fondos cerró febrero en 5.045,86 €. VWCE (15 títulos) y FNDX (6) cotizan a 130 €; el saldo
    // inicial conserva su parte del cierre: 5.000 de los 6.950 € que costó lo que había.
    const fondos = '6.360,12'
    await tracker.openInvestment()
    await expect(tracker.investmentAccounts).toContainText(fondos)
    const chart = tracker.investmentSection.locator('[data-investment-chart]').getByRole('img')
    const label = await chart.getAttribute('aria-label')
    const total = /vale ([\d.,]+)/.exec(label ?? '')?.[1].replace(/\.$/, '')
    expect(total).toBeTruthy()

    await tracker.openDashboard()
    await expect(
      tracker.dashboardSection.getByRole('region', { name: 'Inversiones' }),
    ).toContainText(total!)

    await tracker.openWealth()
    const group = tracker.wealthSection.locator('[data-wealth-group="investment"]')
    await expect(group).toContainText(total!)
    await expect(group).toContainText(fondos)
    await expect(group).toContainText('Cotizaciones retrasadas')

    // El cierre propone lo contable: 5.045,86 € más los 200 € aportados en marzo.
    await tracker.wealthSection.getByRole('button', { name: 'Cerrar marzo' }).click()
    await expect(
      tracker.wealthSection.getByLabel('Saldo de Fondos Indexados en marzo'),
    ).toHaveAttribute('placeholder', '5.245,86')
  })

  test('una apertura se lista con su nombre y lo que costó, sin sumar a lo comprado', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await holdVwceInFondos(page)
    await editScenarioState(page, (state) => {
      const bought = state.transactions.find((tx) => tx.description === 'Compra 10 VWCE')!
      state.transactions.push({
        ...bought,
        id: 'e2e-opening-2025',
        date: '2025-01-01',
        month: 1,
        description: 'Apertura 20 VWCE',
        amount: 0,
        side: 'opening',
        units: 20,
        unitPrice: 90,
      })
    })
    await tracker.openInvestment()
    await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()
    const year = tracker.investmentSection.getByRole('button', { name: /^2025 · 1 operación/ })
    await expect(year).not.toContainText('Comprado')
    await year.click()
    await expect(tracker.investmentMovement('1 ene')).toContainText('Apertura · 20 × 90,00 €')
    await expect(tracker.investmentMovement('1 ene')).toContainText('1.800,00 €')
  })

  test('con el mercado cerrado dice de qué sesión es el precio, sin darlo por retrasado', async ({
    page,
    tracker,
  }) => {
    await serveLateQuotes(page, { marketClosed: true })
    await page.route('**/api/market/history?*', (route) =>
      route.fulfill({
        json: {
          history: {
            range: new URL(route.request().url()).searchParams.get('range'),
            currency: 'EUR',
            intraday: true,
            previousClose: 128,
            points: [
              { t: Date.parse('2026-03-18T08:00:00Z'), close: 129 },
              { t: Date.parse('2026-03-18T16:30:00Z'), close: 130 },
            ],
            source: 'yahoo',
          },
        },
      }),
    )
    await tracker.goto()
    await holdVwceInFondos(page)
    await tracker.openInvestment()
    await tracker.investmentSection.getByRole('button', { name: 'Comparar con MSCI World' }).click()
    await expect(page.getByRole('menuitemradio', { name: 'IBEX 35, sin dividendos' })).toBeVisible()
    await page.keyboard.press('Escape')
    await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()
    await tracker.investmentSection.getByRole('link', { name: 'VWCE' }).click()

    const quote = tracker.investmentSection.locator('[data-asset-quote]')
    await expect(quote).toContainText('% en la última sesión')
    await quote.getByRole('button', { name: '1A', exact: true }).click()
    await expect(quote).toContainText('% en 12 meses')
    await expect(quote).not.toContainText('Retrasado')
  })

  test('edita una compra y elimina varias compras desde los movimientos de una cuenta', async ({
    page,
    tracker,
  }) => {
    await tracker.openInvestment()
    await tracker.investmentSection.getByRole('button', { name: 'Ver Crypto' }).click()

    const row = tracker.investmentMovement('16 mar')
    await row.click()
    const panel = page.getByRole('dialog', { name: 'Compra cripto' })
    await expect(panel).toBeVisible()
    await panel.getByRole('button', { name: 'Editar' }).click()
    await panel.getByLabel('Títulos').fill('0,002')
    await panel.getByLabel('Precio').fill('60000')
    await panel.getByLabel('Comisión').fill('2')
    await expect(panel.locator('[data-investment-edit-total]')).toContainText('122,00')
    const saved = expectSyncCommand(
      page,
      (command) => command.action === 'update' && command.entityType === 'transaction',
    )
    await panel.getByRole('button', { name: 'Guardar' }).click()
    await saved
    await expect(row).toContainText('0,002 × 60.000,00 €')
    await expect(row).toContainText('122,00 €')
    await panel.getByRole('button', { name: 'Cerrar' }).click()
    await expect(panel).toBeHidden()
    await tracker.reload()
    await expect(tracker.investmentMovement('16 mar')).toContainText('0,002 × 60.000,00 €')
    await expect(tracker.investmentMovement('16 mar')).toContainText('122,00 €')

    await tracker.investmentSection.getByRole('button', { name: /^Seleccionar .*16 mar/ }).click()
    const bar = tracker.investmentSection.getByRole('region', {
      name: 'Acciones sobre la selección',
    })
    await bar.getByRole('button', { name: 'Seleccionar todo' }).click()
    await expect(bar).toContainText('2 seleccionados')
    await bar.getByRole('button', { name: 'Eliminar', exact: true }).click()
    const confirm = bar.getByRole('alertdialog', { name: /¿Eliminar 2 movimientos\?/ })
    const removed = expectSyncCommand(
      page,
      (command) => command.action === 'remove' && command.entityType === 'transaction',
      2,
    )
    await confirm.getByRole('button', { name: 'Eliminar 2 movimientos' }).click()
    await removed
    await expect(tracker.investmentSection.locator('[data-asset-movement]')).toHaveCount(0)
  })
})

test.describe('una compra en dólares (#694)', () => {
  test('propone el cambio de su hora, enseña lo que cuesta en euros y conserva los dos importes', async ({
    page,
    tracker,
  }) => {
    await page.route('**/api/market/operation-rate?*', (route) =>
      route.fulfill({ json: { rate: { rate: 0.9368, date: '2026-03-18', stale: false } } }),
    )
    await tracker.fillInvestmentMovement({
      date: '2026-03-18',
      time: '15:30',
      side: 'buy',
      symbol: 'ACME',
      unitPrice: 200,
      units: 10,
      fee: 0,
      currency: 'USD',
    })
    const sheet = tracker.entrySheet
    await expect(tracker.exchangeRateField(sheet)).toHaveValue('0,9368')
    await expect(sheet.getByText('1.873,60')).toBeVisible()
    await expect(tracker.operationBreakdown(sheet)).toHaveText(
      /^10 × 200,00\sUS\$ = 2\.000,00\sUS\$$/,
    )
    await sheet
      .getByRole('radiogroup', { name: 'Guardar en' })
      .getByRole('radio', { name: 'USD' })
      .click()
    await tracker.saveInvestmentMovement()

    await tracker.reload()
    await tracker.openTransactions()
    await expect(tracker.transactionRow('Compra 10 ACME')).toContainText(/2\.000,00\sUS\$/)
    await tracker.transactionRow('Compra 10 ACME').click()
    const detail = tracker.transactionDetail('Compra 10 ACME')
    await expect(tracker.detailField(detail, 'Importe en EUR')).toContainText('1.873,60')
    const exchange = tracker.detailField(detail, 'Cambio')
    await expect(exchange).toBeHidden()
    await detail.getByText('Más datos').click()
    await expect(exchange).toBeVisible()
    await expect(exchange).toContainText('1 USD = 0,9368 EUR')
  })
})

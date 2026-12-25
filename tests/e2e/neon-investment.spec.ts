import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import type { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { expectSyncCommand } from './pages/sync'
import { editScenarioState, holdVwceInFondos } from './seed-sync'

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
  { price = 130, currency }: { price?: number; currency?: string } = {},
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
  test(
    'cambia la rentabilidad de importe a porcentaje y vuelve',
    { tag: '@smoke' },
    async ({ tracker }) => {
      await tracker.openInvestment()
      await expect(figure(tracker, 'return')).toContainText('Rentabilidad')
      await expect(figure(tracker, 'return')).toContainText(/€ sobre /)
      const chart = tracker.investmentSection.locator('[data-investment-chart]').getByRole('img')
      await expect(chart).toHaveAccessibleName(/^Lo que vale tu cartera frente a lo que has puesto/)

      const methods = tracker.investmentSection.getByRole('group', {
        name: 'Cómo medir la rentabilidad',
      })
      await methods.getByRole('button', { name: 'TWR', exact: true }).click()
      await expect(methods.getByRole('button', { name: 'TWR', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(figure(tracker, 'return')).toContainText('TWR · vale')
      await expect(chart).toHaveAccessibleName(/^Rentabilidad TWR acumulada/)

      await methods.getByRole('button', { name: 'Simple', exact: true }).click()
      await expect(figure(tracker, 'return')).not.toContainText('TWR')
      await expect(figure(tracker, 'return')).toContainText(/€ sobre /)
    },
  )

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

  for (const { name, provider, value } of [
    { name: 'con cotización gana sobre él', provider: 'yahoo', value: '1.100,00 €' },
    { name: 'sin precio vale lo mismo', provider: null, value: '1.000,00 €' },
  ]) {
    test(`con saldo inicial 0, el coste de una apertura es lo puesto: ${name}`, async ({
      page,
      tracker,
    }) => {
      await serveLateQuotes(page, { price: 110 })
      await tracker.goto()
      await holdVwceInFondos(page)
      await editScenarioState(page, (state) => {
        for (const account of state.accounts)
          if (account.kind === 'investment') account.openingBalance = 0
        state.wealthSnapshots = []
        // The catalogue is shared: each case has its own instrument.
        const id = `e2e-opening-${provider}`
        Object.assign(state.instruments[0], { id, market: id, provider })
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

      await expect(figure(tracker, 'return')).toContainText('sobre 1.000,00 €')
      await expect(tracker.investmentAccounts).toContainText(value)
      await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()
      await expect(tracker.investmentSection).toContainText('VWCE')
    })
  }

  test('avisa cuando el proveedor devuelve una cotización atrasada', async ({ page, tracker }) => {
    await serveLateQuotes(page)
    await tracker.goto()
    await editScenarioState(page, (state) => {
      state.instruments = [
        {
          id: 'e2e-vwce',
          type: 'etf',
          symbol: 'VWCE',
          market: 'XETRA',
          currency: 'EUR',
          provider: 'yahoo',
          active: true,
        },
      ]
    })
    await tracker.openInvestment()

    const notice = tracker.investmentSection.getByRole('status')
    await expect(notice).toContainText('Cotizaciones retrasadas')
    await expect(notice).toContainText('último precio del 18 mar')
  })

  test('distingue un índice sin datos de una comparación disponible', async ({ page, tracker }) => {
    const release = Promise.withResolvers<void>()
    await page.route('**/api/market/benchmark?*', async (route) => {
      const { searchParams } = new URL(route.request().url())
      const isSp500 = searchParams.get('id') === 'sp-500'
      if (isSp500) await release.promise
      const closes = isSp500 ? [100, 101, 102, 103] : []
      await route.fulfill({ json: { closes } })
    })
    await tracker.openInvestment()

    const chart = tracker.investmentSection.locator('[data-investment-chart]').getByRole('img')
    // The index is picked from the line under the figures, beside its difference.
    const benchmark = tracker.investmentSection.locator('[data-investment-benchmark]')
    await expect(benchmark).toContainText('sin datos')
    await expect(chart).toBeVisible()

    await benchmark.getByRole('button', { name: 'Comparar con MSCI World' }).click()
    const comparison = benchmark.getByRole('menu', { name: 'Comparar con un índice' })
    await expect(comparison.getByRole('menuitemradio', { name: 'MSCI World' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(comparison.getByRole('menuitemradio', { name: 'S&P 500' })).toBeFocused()
    await page.keyboard.press('Enter')
    try {
      await expect(benchmark).toContainText('cargando')
    } finally {
      release.resolve()
    }
    await expect(comparison).toBeHidden()
    await expect(benchmark.getByRole('button', { name: 'Comparar con S&P 500' })).toBeFocused()
    await expect(benchmark).toContainText(/Diferencia con S&P 500.*−[\d.,]+\s*€/s)
    await expect(chart).toHaveAccessibleName(/S&P 500/)
  })

  test('abre un activo, ve sus operaciones y vuelve con la flecha y con atrás', async ({
    page,
    tracker,
  }) => {
    await tracker.openInvestment()
    await expect(
      tracker.investmentSection.getByRole('heading', { name: 'Inversión', level: 1 }),
    ).toBeVisible()

    await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()
    await expect(page).toHaveURL(/\/inversion\?activo=/)
    // The detail header: the arrow and the asset, no section title.
    await expect(
      tracker.investmentSection.getByRole('heading', { name: 'Inversión', level: 1 }),
    ).toBeHidden()
    await expect(tracker.investmentSection.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(
      tracker.investmentSection.getByRole('heading', { name: 'Movimientos' }),
    ).toBeVisible()
    await expect(tracker.investmentSection.getByText('Compra · 2 × 100,00 €').first()).toBeVisible()

    await tracker.investmentSection.getByRole('link', { name: 'Volver a Inversión' }).click()
    await expect(page).toHaveURL(/\/inversion$/)
    await expect(
      tracker.investmentSection.getByRole('heading', { name: 'Inversión', level: 1 }),
    ).toBeVisible()

    await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()
    await expect(
      tracker.investmentSection.getByRole('heading', { name: 'Movimientos' }),
    ).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/inversion$/)
    await expect(
      tracker.investmentSection.getByRole('heading', { name: 'Inversión', level: 1 }),
    ).toBeVisible()
  })

  test('una cuenta con dos instrumentos dibuja su evolución y se recorre mes a mes', async ({
    page,
    tracker,
  }) => {
    // Without a quote today's point would be an estimate, and the line «aproximada».
    await serveLateQuotes(page)
    // The month closes arrive late, with the chart already being read.
    let arrive = () => {}
    const arrived = new Promise<void>((resolve) => (arrive = resolve))
    await page.route('**/api/market/closes?**', async (route) => {
      await arrived
      await route.fulfill({ json: { closes: [400, 500, 600, 700] } })
    })
    await tracker.goto()
    // Fondos Indexados already holds FNDX in the seed.
    await holdVwceInFondos(page)
    await tracker.openInvestment()
    await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()
    await expect(tracker.investmentSection.getByRole('link', { name: 'VWCE' })).toBeVisible()
    await expect(tracker.investmentSection.getByRole('link', { name: 'FNDX' })).toBeVisible()

    const evolution = tracker.investmentSection.getByRole('slider', { name: /^Evolución de / })
    await evolution.press('ArrowLeft')
    const february = /^feb 2026: .+€, has puesto .+€$/
    await expect(evolution).toHaveAttribute('aria-valuetext', february)

    // Prices that arrive draw each position without taking the reader back to the top of the page.
    const line = tracker.investmentSection.getByRole('img', { name: /^Evolución de VWCE/ })
    await expect(line).toHaveCount(0)
    arrive()
    await expect(line).toBeVisible()
    await expect(evolution).toHaveAttribute('aria-valuetext', february)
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

  test('abre un instrumento desde las posiciones de su cuenta, vuelve a la cuenta y sobrevive a la recarga', async ({
    page,
    tracker,
  }) => {
    await serveLateQuotes(page)
    await tracker.goto()
    await holdVwceInFondos(page)
    await tracker.openInvestment()

    await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()
    await tracker.investmentSection.getByRole('link', { name: 'VWCE' }).click()
    await expect(page).toHaveURL(/\/inversion\?instrumento=[^&]+$/)
    await expect(tracker.investmentSection.getByRole('heading', { level: 1 })).toHaveText('VWCE')
    await expect(
      tracker.investmentSection.getByRole('heading', { name: 'Cotización' }),
    ).toBeVisible()
    const positions = tracker.instrumentPositions
    await expect(positions).toContainText('Fondos Indexados')
    await expect(positions).toContainText('15')
    await expect(tracker.instrumentPositions).toContainText('1.950,00')
    await expect(tracker.investmentSection.locator('[data-instrument-count]')).toHaveText(
      '2 operaciones',
    )
    await expect(tracker.investmentSection.getByText('Compra 5 VWCE')).toHaveCount(0)

    await tracker.reload()
    await expect(tracker.investmentSection.getByRole('heading', { level: 1 })).toHaveText('VWCE')
    await expect(tracker.instrumentPositions).toContainText('1.950,00')

    // The reload kept the history entry: the arrow still goes back to the account it came from.
    await tracker.investmentSection.getByRole('link', { name: 'Volver a Inversión' }).click()
    await expect(page).toHaveURL(/\/inversion\?activo=[^&]+$/)
    await expect(
      tracker.investmentSection.getByRole('heading', { name: 'Posiciones' }),
    ).toBeVisible()
  })

  test('una cuenta con un solo instrumento no lista posiciones y lo abre desde su cotización', async ({
    page,
    tracker,
  }) => {
    await serveLateQuotes(page)
    await tracker.goto()
    await editScenarioState(page, (state) => {
      const crypto = state.accounts.find((account) => account.name === 'Crypto')!
      crypto.openingBalance = 0
    })
    await tracker.openInvestment()
    await tracker.investmentSection.getByRole('button', { name: 'Ver Crypto' }).click()

    await expect(
      tracker.investmentSection.getByRole('heading', { name: 'Tu posición' }),
    ).toBeVisible()
    await expect(
      tracker.investmentSection.getByRole('heading', { name: 'Posiciones' }),
    ).toHaveCount(0)
    await expect(tracker.investmentSection.getByText('Retrasado', { exact: true })).toBeVisible()
    await tracker.investmentSection.getByRole('link', { name: /^BTC/ }).click()
    await expect(page).toHaveURL(/\/inversion\?instrumento=[^&]+$/)
    await expect(tracker.investmentSection.getByRole('heading', { level: 1 })).toHaveText(/BTC/)
  })

  test('agrupa la portada por instrumento y por tipo, recuerda la elección y abre el instrumento', async ({
    page,
    tracker,
  }) => {
    await serveLateQuotes(page)
    await tracker.goto()
    await holdVwceInFondos(page)
    await tracker.openInvestment()

    const accounts = tracker.investmentAccounts
    await expect(accounts).toHaveAttribute('data-investment-grouping', 'account')
    await expect(accounts.getByRole('heading', { name: 'Cuentas' })).toBeVisible()

    await accounts.getByRole('button', { name: 'Por cuenta' }).click()
    const saved = expectSyncCommand(
      page,
      (command) =>
        command.action === 'settingsUpdate' && command.patch.investmentGrouping === 'instrument',
    )
    await page
      .getByRole('menu', { name: 'Agrupar por' })
      .getByRole('menuitemradio', { name: 'Instrumento' })
      .click()
    await saved
    await expect(accounts.getByRole('heading', { name: 'Instrumentos' })).toBeVisible()
    // La semilla trae FNDX y BTC; el helper añade su VWCE.
    await expect(tracker.investmentInstrumentRows).toHaveCount(3)
    const vwce = tracker.investmentInstrumentRows.filter({ hasText: 'VWCE' })
    await expect(vwce).toHaveCount(1)
    await expect(vwce).toContainText('VWCE')
    await expect(vwce).toContainText('1 cuenta')

    // The choice is kept after a reload.
    await tracker.reload()
    await expect(accounts).toHaveAttribute('data-investment-grouping', 'instrument')

    await accounts.getByRole('button', { name: 'Por instrumento' }).click()
    await page
      .getByRole('menu', { name: 'Agrupar por' })
      .getByRole('menuitemradio', { name: 'Tipo' })
      .click()
    const etf = accounts.locator('[data-investment-type="etf"]')
    await expect(etf.getByRole('heading', { name: 'ETF' })).toBeVisible()
    await expect(
      etf.locator('[data-investment-instrument]').filter({ hasText: 'VWCE' }),
    ).toContainText('VWCE')

    await etf.getByRole('button', { name: 'Ver VWCE' }).click()
    await expect(page).toHaveURL(/\/inversion\?instrumento=[^&]+$/)
    await expect(tracker.investmentSection.getByRole('heading', { level: 1 })).toHaveText('VWCE')
    await expect(tracker.instrumentPositions).toContainText('1.950,00')
  })

  test('los movimientos de años anteriores están plegados y se abren desde su cabecera', async ({
    page,
    tracker,
  }) => {
    await tracker.goto()
    await holdVwceInFondos(page)
    await editScenarioState(page, (state) => {
      const bought = state.transactions.find((tx) => tx.description === 'Compra 10 VWCE')!
      state.transactions.push({ ...bought, id: 'e2e-buy-2025', date: '2025-11-12', month: 11 })
    })
    await tracker.openInvestment()
    await tracker.investmentSection.getByRole('button', { name: 'Ver Fondos Indexados' }).click()

    await expect(tracker.investmentMovement('12 feb')).toBeVisible()
    await expect(tracker.investmentMovement('12 nov')).toHaveCount(0)
    await tracker.investmentSection.getByRole('button', { name: /^2025 · 1 operación/ }).click()
    await expect(tracker.investmentMovement('12 nov')).toBeVisible()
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
    await expect(tracker.detailField(detail, 'Cambio')).toContainText('1 USD = 0,9368 EUR')
    await expect(tracker.detailField(detail, 'Importe en EUR')).toContainText('1.873,60')
  })
})

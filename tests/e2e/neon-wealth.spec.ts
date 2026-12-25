import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { expectSyncCommand } from './pages/sync'
import {
  editScenarioState,
  holdQuotedAndUnquoted,
  leaveTitlesOut,
  readScenarioState,
  serveMarchCloses,
} from './seed-sync'

/**
 * Patrimonio (#435), desktop. The clock sits on 20 March 2026: the seed closes January and
 * February, and March is still open.
 */
test.use({ fixedTime: '2026-03-20T12:00:00Z' })

const section = (page: Page) => page.locator('#wealth')
const net = (page: Page) => section(page).locator('[data-wealth-net]')
const status = (page: Page) => section(page).locator('[data-wealth-status]')

/** «−1.234,56 €» → -1234.56. */
function money(text: string): number {
  const clean = text
    .replace(/[^\d,−-]/g, '')
    .replace('−', '-')
    .replace(',', '.')
  return Number(clean)
}

test.describe('Patrimonio', () => {
  test('consulta la evolución, fija un mes en la gráfica y cambia el rango', async ({
    page,
    tracker,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await tracker.openWealth()
    const evolution = section(page).getByRole('region', { name: 'Evolución del patrimonio' })
    const line = evolution.getByRole('slider', { name: /^Patrimonio por mes/ })
    await expect(line).toHaveAttribute('aria-valuetext', /Marzo: .*saldo sin cerrar/)
    // Today's figure is the one of the balance; the card gives it for another month.
    const figure = evolution.locator('[data-wealth-evolution-value]')
    await expect(figure).toBeHidden()

    await line.press('Home')
    await expect(line).toHaveAttribute('aria-valuetext', /^Enero:/)
    await line.press('Enter')
    await line.press('Escape')
    await expect(line).toHaveAttribute('aria-valuetext', /^Enero:/)
    await expect(figure).toBeVisible()
    await expect(evolution.getByText('En enero', { exact: true })).toBeVisible()
    await expect(evolution.getByText('Desde enero', { exact: true })).toBeVisible()

    // The range is in the title: a tab of presets, with the year so far chosen.
    const trigger = evolution.locator('[data-wealth-range]')
    await expect(trigger).toHaveText('2026')
    await trigger.click()
    const ranges = page.getByRole('dialog', { name: 'Rango de la gráfica' })
    await expect(ranges.getByRole('button', { name: 'En lo que va de año' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    // It stays open on a pick, to compare ranges one after another.
    await ranges.getByRole('button', { name: 'Últimos 3 meses' }).click()
    await expect(ranges).toBeVisible()
    await expect(trigger).toHaveText('3 meses')
    await expect(evolution.getByText('En 3 meses', { exact: true })).toBeVisible()
    await expect(ranges.getByRole('button', { name: 'Últimos 3 meses' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Rango de la gráfica' })).toBeHidden()
    await expect(trigger).toBeFocused()
  })

  test('abre el detalle de una cuenta, lee otro mes y vuelve', async ({ page, tracker }) => {
    await tracker.openWealth()
    await expect(section(page).getByRole('heading', { name: 'Patrimonio', level: 1 })).toBeVisible()

    const account = section(page).getByRole('button', { name: /^Revolut: / })
    await account.press('Enter')
    const detail = page.getByRole('dialog', { name: 'Revolut' })
    await expect(detail.getByRole('button', { name: /^Marzo: / })).toBeFocused()
    await expect(account).toHaveAttribute('aria-expanded', 'true')
    await expect(detail.getByText('desde febrero', { exact: true })).toBeVisible()

    const months = detail.getByRole('group', { name: 'Saldo de Revolut mes a mes' })
    await months.getByRole('button', { name: /^Febrero: / }).click()
    await expect(detail.locator('[data-account-value]')).toHaveText('1.299,11 €')
    await expect(detail.getByText('desde enero', { exact: true })).toBeVisible()

    await detail.getByRole('button', { name: 'Cerrar' }).click()
    await expect(detail).toBeHidden()
    await expect(section(page).getByRole('button', { name: /^Revolut: / })).toBeFocused()
  })

  test(
    'cierra marzo con un saldo apuntado y ve el patrimonio actualizado',
    { tag: '@smoke' },
    async ({ page, tracker }) => {
      await tracker.openWealth()
      await expect(status(page)).toHaveText('Marzo sin cerrar')
      const before = money(await net(page).innerText())

      await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()
      await expect(
        section(page).getByRole('heading', { name: 'Balance por meses', level: 1 }),
      ).toBeVisible()

      const field = section(page).getByRole('textbox', { name: 'Saldo de Revolut en marzo' })
      const calculated = money((await field.getAttribute('placeholder')) ?? '')
      await field.fill('5000')
      const expected = before + (5000 - calculated)
      await expect.poll(async () => money(await net(page).innerText())).toBeCloseTo(expected, 2)
      await expect(section(page).locator('[data-close-status]')).toHaveText(
        '1 saldo editado, 9 inversiones pendientes',
      )

      const saved = expectSyncCommand(
        page,
        (command) => 'entityType' in command && command.entityType === 'wealthSnapshot',
      )
      await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()
      await saved
      await expect(page.getByRole('status').filter({ hasText: 'Marzo cerrado.' })).toBeVisible()
      await expect(status(page)).toHaveText('Marzo cerrado')
      await expect(section(page).getByRole('button', { name: 'Marzo, cerrado' })).toBeVisible()

      await section(page).getByRole('button', { name: 'Patrimonio', exact: true }).click()
      await expect(status(page)).toHaveText('Marzo cerrado')
      await expect.poll(async () => money(await net(page).innerText())).toBeCloseTo(expected, 2)

      await tracker.reload()
      await tracker.openWealth()
      await expect.poll(async () => money(await net(page).innerText())).toBeCloseTo(expected, 2)
      await section(page)
        .getByRole('button', { name: /^Revolut: / })
        .click()
      await expect(
        page.getByRole('dialog', { name: 'Revolut' }).locator('[data-account-value]'),
      ).toHaveText('5.000,00 €')
    },
  )
})

/**
 * December makes the gap visible: the cover talks about the month in progress,
 * so «Cerrar diciembre» opens the form on December. The arrows of the close
 * card are the way back to a previous month without hunting for the table
 * header.
 */
test.describe('Cerrar un mes anterior', () => {
  test.use({ fixedTime: '2026-12-05T12:00:00Z' })

  test('las flechas del cierre vuelven a noviembre y lo cierran', async ({ page, tracker }) => {
    await tracker.openWealth()
    await expect(status(page)).toHaveText('Diciembre sin cerrar')

    await section(page).getByRole('button', { name: 'Cerrar diciembre' }).click()
    await expect(section(page).getByRole('heading', { name: 'Cerrar diciembre' })).toBeVisible()
    const next = section(page).getByRole('button', { name: 'Mes siguiente' })
    await expect(next).toHaveAttribute('aria-disabled', 'true')

    await section(page).getByRole('button', { name: 'Mes anterior' }).click()
    await expect(section(page).getByRole('heading', { name: 'Cerrar noviembre' })).toBeVisible()
    await expect(next).not.toHaveAttribute('aria-disabled', 'true')

    await section(page).getByRole('textbox', { name: 'Saldo de Revolut en noviembre' }).fill('1')
    await section(page).getByRole('button', { name: 'Descartar' }).click()
    await expect(section(page).getByRole('heading', { name: 'Cerrar noviembre' })).toBeFocused()

    await section(page).getByRole('button', { name: 'Cerrar noviembre' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Noviembre cerrado.' })).toBeVisible()
    await expect(status(page)).toHaveText('Noviembre cerrado')
    // The button is gone once closed: the focus stays in the card.
    await expect(section(page).getByRole('heading', { name: 'Saldos de noviembre' })).toBeFocused()

    await next.click()
    await expect(section(page).getByRole('heading', { name: 'Cerrar diciembre' })).toBeVisible()
  })
})

/**
 * The table is wider than the card on a desktop screen: the account column
 * stays put while the months move under it, so the names never leave the row.
 */
test.describe('Balance por meses en horizontal', () => {
  test.use({ fixedTime: '2026-12-05T12:00:00Z', viewport: { width: 1440, height: 900 } })

  test('mantiene fija la columna de cuentas al desplazar los meses', async ({ page, tracker }) => {
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Cerrar diciembre' }).click()

    const scroll = section(page).getByRole('region', { name: 'Tabla de saldos por mes' })
    await expect
      .poll(() => scroll.evaluate((element) => element.scrollWidth - element.clientWidth))
      .toBeGreaterThan(100)
    // It opens on the month being closed, the last one.
    await expect(
      section(page).getByRole('button', { name: 'Diciembre, sin cerrar' }),
    ).toBeInViewport({ ratio: 0.9 })

    const header = section(page).getByRole('columnheader', { name: 'Cuenta o activo' })
    const rowHeader = section(page).getByRole('rowheader', { name: 'Revolut', exact: true })
    const before = (await header.boundingBox())!.x
    const rowBefore = (await rowHeader.boundingBox())!.x
    await scroll.evaluate((element) => element.scrollTo({ left: 0 }))
    await expect.poll(() => scroll.evaluate((element) => element.scrollLeft)).toBe(0)
    await expect
      .poll(async () => Math.abs((await header.boundingBox())!.x - before))
      .toBeLessThan(1)
    await expect
      .poll(async () => Math.abs((await rowHeader.boundingBox())!.x - rowBefore))
      .toBeLessThan(1)
  })
})

/** On 5 April, March is closed late: its prices are those of 31 March, not today's. */
test.describe('Cerrar un mes con inversiones que cotizan', () => {
  test.use({ fixedTime: '2026-04-05T12:00:00Z' })

  test('cierra marzo escribiendo solo la inversión que no cotiza', async ({ page, tracker }) => {
    const asked = await serveMarchCloses(page)
    await holdQuotedAndUnquoted(page)
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Cerrar abril' }).click()
    await section(page).getByRole('button', { name: 'Mes anterior' }).click()

    const field = (name: string) =>
      section(page).getByRole('textbox', { name: `Saldo de ${name} en marzo` })
    const footer = section(page).locator('[data-close-status]')
    await expect(field('Bróker')).toHaveValue('1.200,00')
    await expect(field('Dólares')).toHaveValue('1.170,00')
    await expect(field('Plan')).toHaveValue('')
    await expect(field('Plan')).toHaveAccessibleDescription(
      'Pendiente PLAN no tiene fuente de precio',
    )
    await expect(footer).toHaveText('1 inversión pendiente')

    await field('Plan').fill('1050')
    await expect(footer).toHaveText('1 saldo editado, sin cerrar')
    // Typing asks for nothing: one request per instrument and year.
    expect(asked.toSorted()).toEqual(['AAA', 'BBB'])

    const saved = expectSyncCommand(
      page,
      (command) => 'entityType' in command && command.entityType === 'wealthSnapshot',
    )
    await section(page).getByRole('button', { name: 'Cerrar marzo' }).click()
    await saved
    await expect(status(page)).toHaveText('Marzo cerrado')

    const { accounts, wealthSnapshots } = await readScenarioState(page)
    const march = wealthSnapshots.find(({ year, month }) => year === 2026 && month === 3)!
    const stored = (name: string) =>
      march.balances[accounts.find((account) => account.name === name)!.id]
    expect(['Bróker', 'Dólares', 'Plan'].map(stored)).toEqual([1200, 1170, 1050])

    // February is closed without these accounts: opening it proposes nothing, nor can it be saved.
    await section(page).getByRole('button', { name: 'Febrero, cerrado' }).click()
    const february = section(page).getByRole('textbox', { name: 'Saldo de Bróker en febrero' })
    await expect(february).toHaveValue('')
    await expect(february).toHaveAccessibleDescription('')
    await expect(section(page).getByRole('button', { name: 'Guardar cambios' })).toHaveCount(0)
    await february.fill('10')
    await expect(section(page).getByRole('button', { name: 'Guardar cambios' })).toBeVisible()
  })

  test('cerrar el mes en una cuenta con lo que cotiza y lo que no deja igual el patrimonio', async ({
    page,
    tracker,
  }) => {
    await serveMarchCloses(page)
    await page.route('**/api/market/quotes', (route) =>
      route.fulfill({
        json: {
          quotes: {
            'e2e-aaa': {
              instrumentId: 'e2e-aaa',
              price: 200,
              currency: 'EUR',
              timestamp: '2026-04-05T10:00:00Z',
              fetchedAt: '2026-04-05T10:00:00Z',
              dataType: 'market',
              source: 'mock-provider',
              status: 'fresh',
              isStale: false,
              previousClose: null,
              changePercent: null,
            },
          },
        },
      }),
    )
    await holdQuotedAndUnquoted(page)
    // «Bróker» holds AAA, bought at 100 €, and PLAN, which has no price.
    await editScenarioState(page, (state) => {
      const idOf = (name: string) => state.accounts.find((account) => account.name === name)!.id
      state.transactions = state.transactions.filter(
        ({ description }) => description !== 'Compra BBB',
      )
      state.transactions.find(
        ({ description }) => description === 'Compra PLAN',
      )!.destinationAccountId = idOf('Bróker')
    })
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Cerrar abril' }).click()
    await expect(
      section(page).getByRole('textbox', { name: 'Saldo de Bróker en abril' }),
    ).toHaveValue('3.000,00')
    const before = await net(page).innerText()

    const saved = expectSyncCommand(
      page,
      (command) => 'entityType' in command && command.entityType === 'wealthSnapshot',
    )
    await section(page).getByRole('button', { name: 'Cerrar abril' }).click()
    await saved
    await expect(status(page)).toHaveText('Abril cerrado')

    await expect(net(page)).toHaveText(before)
    await tracker.reload()
    await expect(net(page)).toHaveText(before)
  })

  test('completa las compras sin títulos desde su aviso sin perder lo ya escrito', async ({
    page,
    tracker,
  }) => {
    await serveMarchCloses(page)
    await holdQuotedAndUnquoted(page)
    await leaveTitlesOut(page)
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Cerrar abril' }).click()
    await section(page).getByRole('button', { name: 'Mes anterior' }).click()
    const field = (name: string) =>
      section(page).getByRole('textbox', { name: `Saldo de ${name} en marzo` })
    await expect(field('Bróker')).toHaveAccessibleDescription(
      'Por revisar Faltan títulos anteriores a 2026 y 1 más',
    )
    await field('Plan').fill('1050')

    await section(page).getByRole('button', { name: 'Opciones de Bróker' }).press('Enter')
    await section(page).getByRole('button', { name: '2 compras sin títulos' }).press('Enter')

    const rows = tracker.transactionsSection.locator('[data-tx-id]')
    await expect(rows).toHaveCount(2)
    for (const purchase of ['Aportación 1', 'Aportación 2']) {
      await rows.filter({ hasText: purchase }).click()
      const detail = page.locator('[data-movement-detail]')
      await detail.getByRole('button', { name: 'Editar' }).click()
      await detail.getByLabel('Títulos').fill('1')
      await detail.getByLabel('Precio').fill('100')
      await detail.getByRole('button', { name: 'Guardar' }).click()
      await detail.getByRole('button', { name: 'Cerrar' }).click()
    }

    await page.goBack()
    await expect(field('Bróker')).toBeFocused()
    await expect(field('Plan')).toHaveValue('1.050,00')
    await expect(field('Bróker')).toHaveAccessibleDescription(
      'Por revisar Faltan títulos anteriores a 2026',
    )

    await section(page).getByRole('button', { name: 'Opciones de Bróker' }).click()
    await section(page).getByRole('switch', { name: 'Llevar Bróker a mano' }).click()
    await expect(field('Bróker')).toHaveAccessibleDescription('Por revisar La llevas a mano')
  })

  test('da fuente de precio al valor que no la tiene, aunque la cuenta tenga otros', async ({
    page,
    tracker,
  }) => {
    // Instruments are shared by every user: giving «PLAN» a source would reach the other tests.
    const symbol = `P${crypto.randomUUID().slice(0, 6).toUpperCase()}`
    await serveMarchCloses(page)
    await holdQuotedAndUnquoted(page)
    await editScenarioState(page, (state) => {
      const plan = state.transactions.find(({ description }) => description === 'Compra PLAN')!
      plan.destinationAccountId = state.accounts.find(({ name }) => name === 'Bróker')!.id
      plan.symbol = symbol
      state.instruments.find((instrument) => instrument.symbol === 'PLAN')!.symbol = symbol
    })
    await tracker.openWealth()
    await section(page).getByRole('button', { name: 'Cerrar abril' }).click()
    await section(page)
      .getByRole('button', { name: `${symbol} no tiene fuente de precio` })
      .click()

    const quote = page.getByRole('textbox', {
      name: `Símbolo de cotización de ${symbol}`,
      exact: true,
    })
    await expect(quote).toBeFocused()
    await quote.fill(symbol)
    await quote.press('Enter')
    await expect
      .poll(async () =>
        (await readScenarioState(page)).instruments
          .map((instrument) => `${instrument.symbol} ${instrument.provider}`)
          .toSorted(),
      )
      .toEqual(['AAA yahoo', 'BBB yahoo', `${symbol} yahoo`])
    await page.goBack()
    await expect(
      section(page).getByRole('textbox', { name: 'Saldo de Bróker en abril' }),
    ).not.toHaveAccessibleDescription(/no tiene fuente/)
  })
})

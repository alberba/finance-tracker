import { describe, expect, it } from 'vitest'

import { buildWealthViewModel } from '../../src/domain/wealth/view-model'
import type { SnapshotField } from '../../src/composables/useSnapshotEdit'
import type { Month } from '../../src/lib/month'
import type { State } from '../../src/scripts/types'
import {
  accountDetail,
  closeCard,
  coverMonth,
  closeAction,
  closeStatus,
  closingEdits,
  ledgerGroups,
  monthTable,
  composition,
  evolution,
  holdings,
  monthTotals,
} from '../../src/neon/sections/wealth/view-model'

/**
 * A past year, so every month is available. January is closed in full,
 * February only stores the bank, and March brings a 400 € income to the bank.
 *
 *          bank   cash   fund   car (debt)   net
 *   Jan    1000     50   2000   500          2550
 *   Feb    1200     50   2000   500          2750
 *   Mar+   1600     50   2000   500          3150
 */
function state(): State {
  return {
    year: 2020,
    instruments: [],
    accounts: [
      { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 1000 },
      { kind: 'cash', id: 'cash', name: 'Efectivo en mano', openingBalance: 50 },
      { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 2000 },
      { kind: 'liability', id: 'car', name: 'Coche', openingBalance: 500 },
    ],
    transactions: [
      {
        id: 'pay',
        date: '2020-03-05',
        month: 3,
        type: 'income',
        accountId: 'bank',
        categoryId: 'Nómina',
        description: 'Nómina',
        amount: 400,
      },
    ],
    wealthSnapshots: [
      {
        id: 'snap-2020-01',
        year: 2020,
        month: 1,
        balances: { bank: 1000, cash: 50, fund: 2000, car: 500 },
      },
      { id: 'snap-2020-02', year: 2020, month: 2, balances: { bank: 1200 } },
    ],
  } as unknown as State
}

const vm = (month: Month = 3, from: State = state()) => buildWealthViewModel(from, month)

describe('monthTotals', () => {
  it('adds each group at the month and subtracts the debt from the net', () => {
    expect(monthTotals(vm(), 2)).toEqual({
      cash: 1250,
      investment: 2000,
      liability: 500,
      net: 2750,
    })
    expect(monthTotals(vm(), 3).net).toBe(3150)
  })
})

describe('closeStatus', () => {
  it('reads a month with a stored balance as closed', () => {
    expect(closeStatus(vm(), 2)).toEqual({ closed: true, text: 'Febrero cerrado' })
    expect(closeStatus(vm(), 3)).toEqual({ closed: false, text: 'Marzo sin cerrar' })
  })
})

describe('evolution', () => {
  it('keeps the monthly balances, marking months that are still open', () => {
    const points = evolution(vm())
    expect(points.map((point) => point.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(points.slice(0, 3)).toEqual([
      { month: 1, value: 2550, open: false, monthChange: null, yearChange: 0 },
      { month: 2, value: 2750, open: false, monthChange: 200, yearChange: 200 },
      { month: 3, value: 3150, open: true, monthChange: 400, yearChange: 600 },
    ])
  })

  it('keeps January as the baseline even for a chart beginning later in the year', () => {
    expect(evolution(vm()).slice(-6)[0]).toMatchObject({
      month: 7,
      monthChange: 0,
      yearChange: 600,
    })
  })
})

describe('composition', () => {
  it('splits the assets by weight, biggest first, leaving the debt out', () => {
    const mix = composition(vm(), 3)

    expect(mix.segments.map((segment) => [segment.name, segment.pct, segment.tone])).toEqual([
      ['Fondo', '55\u00a0%', 'lilac'],
      ['Banco', '44\u00a0%', 'lilac2'],
      ['Efectivo en mano', '1\u00a0%', 'lilac3'],
    ])
  })

  it('folds everything past the third biggest into one «Resto»', () => {
    const many = state()
    many.accounts.push(
      { id: 'd', kind: 'cash', name: 'Hucha', openingBalance: 30 },
      { id: 'e', kind: 'cash', name: 'Monedero', openingBalance: 20 },
    )
    const mix = composition(vm(3, many), 3)

    expect(mix.segments.map((segment) => [segment.name, segment.pct])).toEqual([
      ['Fondo', '54\u00a0%'],
      ['Banco', '43\u00a0%'],
      ['Efectivo en mano', '1\u00a0%'],
      ['Resto', '1\u00a0%'],
    ])
  })
})

describe('holdings', () => {
  it('lists each group with its total and its rows', () => {
    const groups = holdings(vm(3), 3)

    expect(groups.map((group) => [group.title, group.total])).toEqual([
      ['Efectivo', '1.650,00\u00a0€'],
      ['Inversión', '2.000,00\u00a0€'],
      ['Pasivos', '−500,00\u00a0€'],
    ])
    expect(groups[0].rows.map((row) => [row.name, row.value])).toEqual([
      ['Banco', '1.600,00\u00a0€'],
      ['Efectivo en mano', '50,00\u00a0€'],
    ])
  })

  it('tells apart only the balances that were written down', () => {
    expect(holdings(vm(2), 2)[0].rows.map((row) => row.note)).toEqual(['Apuntado en febrero', null])
  })
})

describe('accountDetail', () => {
  it('reads the balance at the picked month against the month before', () => {
    const detail = accountDetail(vm(), 'cash', 'bank', 3)!

    expect(detail).toMatchObject({ name: 'Banco', group: 'Efectivo', value: '1.600,00\u00a0€' })
    expect(detail.delta).toEqual({ text: '+400,00\u00a0€', note: 'desde febrero', tone: 'gain' })
    expect(detail.tiles).toEqual([
      { label: 'Del patrimonio', value: '44\u00a0%', tone: 'plain' },
      { label: 'De efectivo', value: '97\u00a0%', tone: 'plain' },
      { label: 'Desde enero', value: '+60,0\u00a0%', tone: 'gain' },
      { label: 'Saldo inicial', value: '1.000,00\u00a0€', tone: 'plain' },
    ])
  })

  it('draws one bar per month, the lowest short and the highest full', () => {
    const { bars } = accountDetail(vm(), 'cash', 'bank', 3)!

    expect(bars).toHaveLength(12)
    expect(bars.slice(0, 3).map((bar) => [bar.label, bar.height, bar.selected])).toEqual([
      ['Ene', 20, false],
      ['Feb', 47, false],
      ['Mar', 100, true],
    ])
    expect(bars[2].aria).toBe('Marzo: 1.600,00\u00a0€')
  })

  it('has nothing to compare the first month with', () => {
    expect(accountDetail(vm(), 'cash', 'bank', 1)!.delta).toBeNull()
  })

  it('reads a debt as negative and outside the share of the assets', () => {
    const detail = accountDetail(vm(), 'liability', 'car', 3)!

    expect(detail.value).toBe('−500,00\u00a0€')
    expect(detail.delta).toEqual({ text: 'Sin cambios', note: 'desde febrero', tone: 'muted' })
    expect(detail.tiles.slice(0, 2)).toEqual([
      { label: 'Del patrimonio', value: '—', tone: 'plain' },
      { label: 'De pasivos', value: '100\u00a0%', tone: 'plain' },
    ])
  })

  it('says where the balance of the month of the cover comes from', () => {
    const written = state()
    written.wealthSnapshots.push({ id: 'd', year: 2020, month: 12, balances: { bank: 1700 } })
    const view = vm(12, written)

    expect(accountDetail(view, 'cash', 'bank', 12)!.origin).toBe('Apuntado en diciembre')
    expect(accountDetail(view, 'cash', 'cash', 12)!.origin).toBe('Calculado con tus movimientos')
    // The view only knows how its own month was filled.
    expect(accountDetail(view, 'cash', 'bank', 3)!.origin).toBeNull()
  })

  it('is gone when the account no longer exists', () => {
    expect(accountDetail(vm(), 'cash', 'nope', 3)).toBeNull()
  })
})

describe('ledgerGroups', () => {
  it('puts the month before next to each field, with the calculated balance as its hint', () => {
    const [cash, , debt] = ledgerGroups(vm(3), 3)

    expect(cash).toMatchObject({ title: 'Efectivo' })
    expect(cash.rows[0]).toEqual({
      id: 'bank',
      kind: 'cash',
      name: 'Banco',
      prev: '1.200,00\u00a0€',
      placeholder: '1.600,00',
      aria: 'Saldo de Banco en marzo',
    })
    // A debt is typed as what is owed, so the month before reads positive too.
    expect(debt.rows[0].prev).toBe('500,00\u00a0€')
  })

  it('has no month before in January', () => {
    expect(ledgerGroups(vm(1), 1)[0].rows[0].prev).toBe('—')
  })
})

describe('closeAction', () => {
  it('closes an open month, with or without edits, once its prices have arrived', () => {
    expect(closeAction({ month: 3, closed: false, changes: 0, invalid: false })).toEqual({
      label: 'Cerrar marzo',
      text: 'Se cierra con los saldos que ves',
      locked: false,
    })
    expect(closeAction({ month: 3, closed: false, changes: 2, invalid: false }).text).toBe(
      '2 saldos editados, sin cerrar',
    )
    expect(
      closeAction({ month: 3, closed: false, changes: 0, invalid: false, loading: true }).locked,
    ).toBe(true)
  })

  it('saves the edits of a closed month and has no button once nothing changed', () => {
    expect(closeAction({ month: 3, closed: true, changes: 1, invalid: false })).toEqual({
      label: 'Guardar cambios',
      text: '1 saldo editado, sin guardar',
      locked: false,
    })
    expect(closeAction({ month: 3, closed: true, changes: 0, invalid: false })).toEqual({
      label: null,
      text: 'Cerrado con los saldos guardados',
      locked: false,
    })
  })

  it('asks to fix an invalid balance first', () => {
    expect(closeAction({ month: 3, closed: false, changes: 1, invalid: true }).text).toBe(
      'Corrige los saldos no válidos para cerrar el mes.',
    )
  })
})

describe('closingEdits', () => {
  const field = (text: string, parsed: number | null, effective: number): SnapshotField => ({
    text,
    parsed,
    invalid: parsed !== null && Number.isNaN(parsed),
    edited: text !== '',
    typed: text !== '',
    effective,
  })

  it('stores what was typed and, marked as filled in, the calculated balance of every field left empty', () => {
    const fields: Record<string, SnapshotField> = {
      'cash:bank': field('1500', 1500, 1500),
      'cash:cash': field('', null, 50),
      'investment:fund': field('', null, 2000),
      'liability:car': field('', null, 500),
    }
    const edits = closingEdits(vm(3).groups, (kind, id) => fields[`${kind}:${id}`])

    expect(edits).toEqual([
      { id: 'bank', value: 1500 },
      { id: 'cash', value: 50, filled: true },
      { id: 'fund', value: 2000, filled: true },
      { id: 'car', value: 500, filled: true },
    ])
  })

  it('refuses while a field is not a number', () => {
    const edits = closingEdits(vm(3).groups, (kind, id) =>
      kind === 'cash' && id === 'bank' ? field('12x', Number.NaN, 1600) : field('', null, 0),
    )
    expect(edits).toBeNull()
  })
})

describe('monthTable', () => {
  it('marks each month closed or not and rounds the cells to euros', () => {
    const table = monthTable(vm())

    expect(
      table.months.slice(0, 3).map((month) => [month.short, month.closed, month.aria]),
    ).toEqual([
      ['Ene', true, 'Enero, cerrado'],
      ['Feb', true, 'Febrero, cerrado'],
      ['Mar', false, 'Marzo, sin cerrar'],
    ])
    const net = table.rows[table.rows.length - 1]
    expect(net.label).toBe('Patrimonio neto')
    expect(net.cells.slice(0, 3).map((cell) => cell.text)).toEqual(['2.550', '2.750', '3.150'])
  })

  it('colors only a closed month that moves more than 10 % and 300 € from a closed one', () => {
    const big = state()
    big.wealthSnapshots[1].balances.bank = 1600
    const bank = monthTable(vm(3, big)).rows.find((row) => row.label === 'Banco')!

    // Jan → Feb: +600 € and +60 %, both closed. Mar is still open.
    expect(bank.cells.slice(0, 3).map((cell) => cell.tone)).toEqual(['plain', 'gain', 'muted'])
  })

  it('names the groups and keeps the debt negative', () => {
    const rows = monthTable(vm()).rows.filter((row) => row.kind === 'group')
    expect(rows.map((row) => row.label)).toEqual(['Efectivo', 'Inversión', 'Pasivos'])
    expect(rows[2].cells[0].text).toBe('−500')
  })
})

describe('cover texts', () => {
  it('talks about the last month of the year reached so far', () => {
    expect(coverMonth(vm())).toBe(12)
  })

  it('invites to close an open month and to look back at a closed one', () => {
    expect(closeCard(vm(), 3)).toEqual({
      title: 'Marzo está sin cerrar',
      note: 'Apunta el saldo real de cada cuenta a fin de mes para que el balance cuadre.',
      action: 'Cerrar marzo',
    })
    expect(closeCard(vm(), 2)).toEqual({
      title: 'Febrero está cerrado',
      note: 'Los saldos de febrero ya están apuntados. Puedes corregirlos o ver los meses anteriores.',
      action: 'Ver balance por meses',
    })
  })
})

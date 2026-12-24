import { describe, expect, it } from 'vitest'
import { computed, nextTick, ref, shallowRef } from 'vue'

import {
  useSnapshotEdit,
  type SnapshotCommitEdit,
  type SnapshotDraft,
} from '../../src/composables/useSnapshotEdit'
import { buildWealthViewModel } from '../../src/domain/wealth/view-model'
import type { Month } from '../../src/lib/month'
import type { State } from '../../src/scripts/types'

/** Banco opens at 1.000 and has 1.200 saved for February. */
function initialState(): State {
  return {
    year: 2020,
    instruments: [],
    accounts: [
      { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 1000 },
      { kind: 'cash', id: 'cash', name: 'Efectivo', openingBalance: 50 },
      { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 2000 },
      { kind: 'liability', id: 'car', name: 'Coche', openingBalance: 500 },
    ],
    transactions: [],
    wealthSnapshots: [{ id: 'snap-2020-02', year: 2020, month: 2, balances: { bank: 1200 } }],
  } as unknown as State
}

function setup() {
  const state = ref(initialState())
  const month = ref<Month>(2)
  const commits: SnapshotCommitEdit[][] = []
  const groups = computed(() => buildWealthViewModel(state.value, month.value).groups)
  const edit = useSnapshotEdit({
    groups,
    context: computed(() => `${state.value.year}:${month.value}`),
    commit: (edits) => commits.push(edits),
  })
  return { state, month, commits, edit }
}

describe('useSnapshotEdit', () => {
  it('starts from what the month has stored', () => {
    const { edit } = setup()

    expect(edit.field('cash', 'bank')).toMatchObject({ text: '1200', effective: 1200 })
    expect(edit.field('cash', 'cash')).toMatchObject({ text: '', effective: 50 })
    expect(edit.totals.value).toEqual({
      cash: 1250,
      investment: 2000,
      liability: 500,
      net: 1250 + 2000 - 500,
    })
    expect(edit.changes.value).toBe(0)
  })

  it('previews an emptied field with the calculated balance, without the correction it removes', () => {
    const { edit, commits } = setup()

    edit.set('cash', 'bank', '')

    expect(edit.field('cash', 'bank')?.effective).toBe(1000)
    expect(edit.totals.value.cash).toBe(1050)
    expect(edit.save()).toBe(true)
    expect(commits[0]).toContainEqual({ id: 'bank', value: null })
  })

  it('keeps an invalid field as typed, keeps the stored balance and refuses to save', () => {
    const { edit, commits } = setup()

    edit.set('cash', 'cash', '70')
    edit.set('cash', 'bank', '12x')

    expect(edit.field('cash', 'bank')).toMatchObject({
      text: '12x',
      invalid: true,
      effective: 1200,
    })
    expect(edit.valid.value).toBe(false)
    expect(edit.totals.value.cash).toBe(1200 + 70)
    expect(edit.save()).toBe(false)
    expect(commits).toHaveLength(0)

    edit.set('cash', 'bank', '1.300,5')
    expect(edit.save()).toBe(true)
    expect(commits[0]).toEqual([
      { id: 'bank', value: 1300.5 },
      { id: 'cash', value: 70 },
      { id: 'fund', value: null },
      { id: 'car', value: null },
    ])
  })

  it('reads zero as an explicit balance and debt as a subtraction', () => {
    const { edit } = setup()

    edit.set('cash', 'bank', '0')
    edit.set('liability', 'car', '800,25')

    expect(edit.field('cash', 'bank')).toMatchObject({ parsed: 0, effective: 0 })
    expect(edit.totals.value).toMatchObject({ cash: 50, liability: 800.25 })
    expect(edit.totals.value.net).toBe(50 + 2000 - 800.25)
  })

  it('counts the changes, and a field typed back to its stored value is no change', () => {
    const { edit } = setup()

    edit.set('cash', 'cash', '70')
    edit.set('cash', 'bank', '1300')
    expect(edit.changes.value).toBe(2)

    edit.set('cash', 'bank', '1200')
    expect(edit.changes.value).toBe(1)

    edit.discard()
    expect(edit.changes.value).toBe(0)
    expect(edit.field('cash', 'cash')?.text).toBe('')
  })

  it('keeps what the user is typing through a refresh of the same month', async () => {
    const { state, edit } = setup()
    edit.set('cash', 'bank', '1500')

    const next = initialState()
    next.wealthSnapshots[0].balances = { bank: 1250, cash: 60 }
    state.value = next
    await nextTick()

    expect(edit.field('cash', 'bank')).toMatchObject({ text: '1500', edited: true })
    expect(edit.field('cash', 'cash')).toMatchObject({ text: '60', edited: false })
    expect(edit.changes.value).toBe(1)

    edit.discard()
    expect(edit.field('cash', 'bank')?.text).toBe('1250')
  })

  it('starts a fresh edit when the month or the year changes', async () => {
    const { state, month, edit } = setup()
    edit.set('cash', 'bank', '1500')

    month.value = 3
    await nextTick()
    expect(edit.field('cash', 'bank')?.text).toBe('')
    expect(edit.changes.value).toBe(0)

    month.value = 2
    await nextTick()
    edit.set('cash', 'bank', '1500')
    state.value = { ...state.value, year: 2021 }
    await nextTick()
    expect(edit.changes.value).toBe(0)
  })

  describe('with a proposed balance', () => {
    function withProposal(first?: number) {
      const map = (value?: number) => new Map(value === undefined ? [] : [['fund', value]])
      const proposals = ref<ReadonlyMap<string, number>>(map(first))
      const state = ref(initialState())
      const edit = useSnapshotEdit({
        groups: computed(() => buildWealthViewModel(state.value, 2).groups),
        context: ref('2020:2'),
        proposals,
        commit: () => undefined,
      })
      const arrive = async (value: number) => {
        proposals.value = map(value)
        await nextTick()
      }
      const fund = () => edit.field('investment', 'fund')
      return { edit, arrive, fund }
    }

    it('shows it in the field as what will be saved, and is no change of the user', async () => {
      const { edit, arrive, fund } = withProposal()
      await arrive(2100.5)

      expect(fund()).toMatchObject({ text: '2100,5', effective: 2100.5, edited: false })
      expect(edit.changes.value).toBe(0)
    })

    it.each(['2100', ''])(
      'keeps «%s» as the user left it when another price arrives',
      async (text) => {
        const { edit, arrive, fund } = withProposal(2100)
        edit.set('investment', 'fund', text)
        await arrive(2300)

        expect(fund()?.text).toBe(text)
      },
    )
  })

  it('picks up what was written when the screen is left and opened again in the same month (#703)', () => {
    const state = initialState()
    const groups = computed(() => buildWealthViewModel(state, 2).groups)
    const draft = shallowRef<SnapshotDraft | null>(null)
    const proposals = ref(new Map([['fund', 2300]]))
    const open = (context: string) =>
      useSnapshotEdit({ groups, context: ref(context), proposals, draft, commit: () => undefined })

    open('2020:2').set('investment', 'fund', '2100')

    const again = open('2020:2')
    expect(again.field('investment', 'fund')).toMatchObject({ text: '2100', typed: true })
    again.discard()
    expect(open('2020:2').field('investment', 'fund')).toMatchObject({ text: '2300', typed: false })

    open('2020:2').set('investment', 'fund', '')
    expect(open('2020:2').field('investment', 'fund')).toMatchObject({ text: '', typed: true })
    expect(open('2020:3').field('investment', 'fund')).toMatchObject({ text: '2300', typed: false })
  })

  it('a balance saved elsewhere since it was written wins over what was left unsaved (#703)', async () => {
    const state = ref(initialState())
    const groups = computed(() => buildWealthViewModel(state.value, 2).groups)
    const draft = shallowRef<SnapshotDraft | null>(null)
    const open = () =>
      useSnapshotEdit({ groups, context: ref('2020:2'), draft, commit: () => undefined })
    const saveElsewhere = (balances: Record<string, number>) => {
      Object.assign(state.value.wealthSnapshots[0].balances, balances)
    }
    const first = open()
    first.set('investment', 'fund', '1111')
    first.set('cash', 'cash', '60')

    saveElsewhere({ fund: 1300 })
    const again = open()
    expect(again.field('investment', 'fund')).toMatchObject({ text: '1300', typed: false })
    expect(again.field('cash', 'cash')).toMatchObject({ text: '60', typed: true })

    // The same when it arrives with the screen already open again.
    saveElsewhere({ cash: 75 })
    await nextTick()
    expect(again.field('cash', 'cash')).toMatchObject({ text: '75', typed: false })
  })
})

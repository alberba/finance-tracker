import { computed, reactive, ref, watch, type Ref } from 'vue'

import {
  formatSnapshotInput,
  parseSnapshotInput,
  snapshotKey,
  type SnapshotGroupViewModel,
  type SnapshotRowViewModel,
  type SnapshotTotals,
} from '../domain/wealth/view-model'
import { round2 } from '../lib/number'
import type { CloseParts } from '../domain/wealth/snapshots'
import type { AccountKind } from '../domain/model'

/** One field of the snapshot as edited. */
export interface SnapshotField {
  /** The text in the field, as typed. */
  text: string
  /** A number, null for "use the calculated balance", NaN when it is not a number. */
  parsed: number | null
  invalid: boolean
  /** Differs from what the month has stored or, before that, from its proposal. */
  edited: boolean
  /** The user has written in it, even the same amount it had. */
  typed: boolean
  /**
   * The balance the field stands for: what saving would store, or the
   * calculated one when it is empty. An invalid field keeps the stored balance,
   * since nothing of the edit is saved until it is fixed.
   */
  effective: number
}

export interface SnapshotCommitEdit {
  id: string
  /** null removes the stored balance, back to the calculated one. */
  value: number | null
  /** Nobody wrote it: the calculated or proposed balance. It never replaces a stored one. */
  filled?: true
  /** What the account holds, when closing; without it, what was kept stays. */
  parts?: CloseParts
}

/** What has been written in a month and not saved, to pick it up again after leaving the screen. */
export interface SnapshotDraft {
  /** The `context` it was written in. */
  context: string
  /** By `snapshotKey`: the text, and the balance that was saved when it was written. */
  fields: Readonly<Record<string, { text: string; saved: number | null }>>
}

interface Options {
  groups: Ref<SnapshotGroupViewModel[]>
  /** The year and month being edited; changing it starts a fresh edit. */
  context: Ref<string>
  /** What an account without a stored balance starts with, by account id. */
  proposals?: Ref<ReadonlyMap<string, number>>
  /** Where what is written stays while the edit is not on screen. */
  draft?: Ref<SnapshotDraft | null>
  commit: (edits: SnapshotCommitEdit[]) => void
}

/**
 * The edit of a month's wealth snapshot: what each field means, the totals it
 * adds up to, the pending changes, and saving or discarding them. The ledger,
 * the band total and the calculator all read from here, so the preview is what
 * saving stores.
 */
export function useSnapshotEdit({ groups, context, proposals, draft, commit }: Options) {
  const texts = reactive<Record<string, string>>({})
  const stored = ref<Record<string, string>>({})
  // What the user wrote stays theirs even while it matches a proposal: the next
  // price must not move it.
  const typed = reactive(new Set<string>())
  /** What each typed field had saved when it was written. */
  const savedWhen = new Map<string, number | null>()
  /** Typed fields that come from the draft: a balance saved elsewhere since then wins over them. */
  const restored = new Set<string>()

  function savedBalances(): Map<string, number | null> {
    return new Map(
      groups.value.flatMap(({ kind, rows }) =>
        rows.map((row) => [snapshotKey(kind, row.id), row.snapshot] as const),
      ),
    )
  }

  function keepDraft(): void {
    if (!draft) return
    const fields = Object.fromEntries(
      [...typed].map((key) => [key, { text: texts[key], saved: savedWhen.get(key) ?? null }]),
    )
    draft.value = typed.size ? { context: context.value, fields } : null
  }

  function storedTexts(): Record<string, string> {
    const next: Record<string, string> = {}
    for (const group of groups.value) {
      for (const row of group.rows) {
        next[snapshotKey(group.kind, row.id)] = formatSnapshotInput(
          row.snapshot ?? proposals?.value.get(row.id) ?? null,
        )
      }
    }
    return next
  }

  function discard(): void {
    const next = storedTexts()
    stored.value = next
    typed.clear()
    savedWhen.clear()
    restored.clear()
    for (const key of Object.keys(texts)) delete texts[key]
    Object.assign(texts, next)
    if (draft) draft.value = null
  }

  function restore(kept: SnapshotDraft | null | undefined): void {
    if (!draft || kept?.context !== context.value) return
    const balances = savedBalances()
    for (const [key, { text, saved }] of Object.entries(kept.fields)) {
      if (balances.get(key) !== saved) continue
      texts[key] = text
      typed.add(key)
      savedWhen.set(key, saved)
      restored.add(key)
    }
    keepDraft()
  }

  // A refresh of the same month keeps what the user is typing and takes the
  // new values of the untouched fields.
  function refresh(): void {
    const previous = stored.value
    const next = storedTexts()
    const balances = savedBalances()
    for (const key of restored) {
      if (balances.get(key) === savedWhen.get(key)) continue
      restored.delete(key)
      typed.delete(key)
      texts[key] = previous[key] ?? ''
    }
    for (const key of Object.keys(texts)) {
      if (key in next) continue
      delete texts[key]
      typed.delete(key)
    }
    for (const [key, value] of Object.entries(next)) {
      const edited = typed.has(key) || (key in texts && texts[key] !== previous[key])
      if (!edited) texts[key] = value
    }
    stored.value = next
    keepDraft()
  }

  watch(context, discard)
  watch([groups, () => proposals?.value], refresh)
  const kept = draft?.value
  discard()
  restore(kept)

  function fieldOf(kind: AccountKind, row: SnapshotRowViewModel): SnapshotField {
    const key = snapshotKey(kind, row.id)
    const text = texts[key] ?? ''
    const parsed = parseSnapshotInput(text)
    const invalid = parsed !== null && Number.isNaN(parsed)
    let effective = parsed ?? row.calculated
    if (invalid) effective = row.snapshot ?? row.calculated
    // The same amount written another way («1200», «1.200,00») is no change.
    const edited = invalid || parsed !== parseSnapshotInput(stored.value[key] ?? '')
    return { text, parsed, invalid, edited, typed: typed.has(key), effective }
  }

  const fields = computed(() => {
    const result: Record<string, SnapshotField> = {}
    for (const group of groups.value) {
      for (const row of group.rows)
        result[snapshotKey(group.kind, row.id)] = fieldOf(group.kind, row)
    }
    return result
  })

  const totals = computed<SnapshotTotals>(() => {
    const sums: SnapshotTotals = { cash: 0, investment: 0, liability: 0, net: 0 }
    for (const group of groups.value) {
      for (const row of group.rows)
        sums[group.kind] += fields.value[snapshotKey(group.kind, row.id)].effective
      sums[group.kind] = round2(sums[group.kind])
    }
    sums.net = round2(sums.cash + sums.investment - sums.liability)
    return sums
  })

  const changes = computed(() => Object.values(fields.value).filter((field) => field.edited).length)
  const valid = computed(() => Object.values(fields.value).every((field) => !field.invalid))

  function field(kind: AccountKind, id: string): SnapshotField | undefined {
    return fields.value[snapshotKey(kind, id)]
  }

  function set(kind: AccountKind, id: string, text: string): void {
    const key = snapshotKey(kind, id)
    texts[key] = text
    if (text || stored.value[key]) typed.add(key)
    else typed.delete(key)
    savedWhen.set(key, savedBalances().get(key) ?? null)
    restored.delete(key)
    keepDraft()
  }

  /** Takes back what was written in a field: it follows what is stored or proposed again. */
  function reset(kind: AccountKind, id: string): void {
    const key = snapshotKey(kind, id)
    texts[key] = stored.value[key] ?? ''
    typed.delete(key)
    savedWhen.delete(key)
    restored.delete(key)
    keepDraft()
  }

  /** Saves the edit; refuses while a field is invalid. */
  function save(): boolean {
    if (!valid.value) return false
    const edits: SnapshotCommitEdit[] = []
    for (const group of groups.value) {
      for (const row of group.rows) {
        const { parsed } = fields.value[snapshotKey(group.kind, row.id)]
        edits.push({ id: row.id, value: parsed })
      }
    }
    commit(edits)
    return true
  }

  return { field, set, reset, totals, changes, valid, save, discard }
}

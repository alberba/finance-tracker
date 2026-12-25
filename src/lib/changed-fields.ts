type JsonRecord = Record<string, unknown>

/** What an edit changes: its patch and what those fields held before it. */
export interface FieldChanges {
  patch: JsonRecord
  seen: JsonRecord
}

/**
 * The fields of `data` that differ from `known`, the same row as the person had it: only those
 * travel, so whatever another device changed in the others stays. The fields of a group that are
 * checked against each other all go when one of them changes.
 */
export function changedFields(
  data: JsonRecord,
  known: JsonRecord,
  groups: readonly (readonly string[])[] = [],
): FieldChanges {
  const changed = new Set(
    Object.keys(data).filter(
      (field) => JSON.stringify(data[field] ?? null) !== JSON.stringify(known[field] ?? null),
    ),
  )
  for (const group of groups) {
    if (group.some((field) => changed.has(field))) group.forEach((field) => changed.add(field))
  }
  const pick = (row: JsonRecord) =>
    Object.fromEntries(
      [...changed].filter((field) => field in data).map((field) => [field, row[field] ?? null]),
    )
  return { patch: pick(data), seen: pick(known) }
}

/**
 * A form filled when it was opened, over the row as it is now: what the person changed since
 * `opened`, and the rest as `current` has it, with whatever another device changed meanwhile.
 * The three are the same fields; those of a group are kept together as typed.
 */
export function keepUntouched<T extends object>(
  typed: T,
  opened: T,
  current: T,
  groups: readonly (readonly (keyof T & string)[])[] = [],
): T {
  return { ...current, ...changedFields(typed as JsonRecord, opened as JsonRecord, groups).patch }
}

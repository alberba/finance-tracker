import { nextTick, shallowRef, toValue, useId, watch, type MaybeRefOrGetter } from 'vue'

/**
 * The error of a form (DESIGN.md, Campo): one at a time, tied to the field that
 * was refused and shown under it with `NeonFieldError`. It goes away as soon as
 * that field's value changes. `values` names the fields and what each holds.
 */
export function useFieldError<Field extends string>(
  values: Record<Field, MaybeRefOrGetter<unknown>>,
) {
  const id = useId()
  const error = shallowRef<{ field: Field; message: string } | null>(null)

  function clear(): void {
    error.value = null
  }

  for (const field of Object.keys(values) as Field[]) {
    watch(
      () => toValue(values[field]),
      () => {
        if (error.value?.field === field) clear()
      },
      { flush: 'sync' },
    )
  }

  /** Marks the field, leaving the focus where it is. */
  function mark(field: Field, message: string): void {
    error.value = { field, message }
  }

  /** Marks the field and takes the focus to it. */
  function refuse(field: Field, message: string): void {
    mark(field, message)
    void nextTick(() => document.querySelector<HTMLElement>(`[aria-describedby~="${id}"]`)?.focus())
  }

  /** The attributes of the field's control; `describedBy` is the note it already had. */
  function attrs(field: Field, describedBy?: string) {
    if (error.value?.field !== field) return { 'aria-describedby': describedBy }
    return {
      'aria-invalid': true,
      'aria-describedby': describedBy ? `${id} ${describedBy}` : id,
    }
  }

  /** What `NeonFieldError` shows for the field: nothing while it is fine. */
  function shown(field: Field): { id: string; message: string } {
    return { id, message: error.value?.field === field ? error.value.message : '' }
  }

  return { error, mark, refuse, clear, attrs, shown }
}

import { Context } from 'effect'

/**
 * Whether the write runs by itself (a sync cycle, the occurrences of the day) and not because
 * someone just asked for it: each cycle tries it again, and its failure is not told every time.
 */
export const Unattended = Context.Reference<boolean>('finance/Unattended', {
  defaultValue: () => false,
})
